# hours-logger

A conversational SMS assistant that lets apprentices log On-the-Job Training (OJT) hours by text message. An LLM interprets free-text messages into structured data; a deterministic state machine owns the conversation flow, confirms with the user, and writes the submission for supervisor approval.

> **Status:** the pure domain core (`src/domain/` — types, state machine, validator) is merged and green at 77 tests. The in-memory adapters, engine, LLM interpreter, and CLI demo are next, landing as reviewed PRs. Cloud transport (Twilio/GCP) is fully specified in the [tech spec](docs/tech-spec.md) and deliberately not deployed; the demo target is the local runner. See [Roadmap](#roadmap).

---

## The problem

Apprentices in registered apprenticeship programs work in the field — job sites, plants, trucks — not at desks. The lowest-friction way for them to log training hours is the phone already in their pocket, over plain SMS. Those records feed state and federal compliance reporting, so the submissions must be accurate, auditable, and confirmed by a human before they're written.

**Example conversation:**

```
Apprentice:  I need to log my hours
System:      Hi Marcus — you're enrolled in Electrical Level 2.
             Which competency? 1) Conduit bending 2) Panel wiring 3) Lockout/tagout
Apprentice:  2
System:      Panel wiring — how many hours?
Apprentice:  8
System:      What date is this for?
Apprentice:  yesterday
System:      Confirm: 8 hours, Panel wiring, Sunday, July 26. Reply YES to submit.
Apprentice:  YES
System:      ✓ Submitted for approval. Your supervisor will be notified.
```

Real messages don't stay on that path. `"log 8 hrs panel wiring yesterday"` in one shot. `"4 on conduit and 4 on panel wiring."` `"Actually make it 6."` A three-day silence mid-conversation. A double-texted `YES`. The design handles each of these without special-casing them.

---

## Architectural stance

**The LLM is a stateless interpreter, not a decision-maker.**

Every inbound message triggers exactly one LLM call whose only job is turning free text into structured JSON (`{ intent, handler, slots }`). A pure state machine reads that JSON and decides what happens next. The model never picks the next question, never composes a state-changing reply, and never touches the write path.

This matters because OJT hours are a compliance write path. Every transition needs to be reproducible and auditable — *"the model decided to submit"* is not an acceptable audit entry. It also keeps the core unit-testable with zero LLM calls, bounds latency to one model call per message, and allows graceful degradation: if the LLM is unavailable, the same state machine runs a numbered-menu mode.

**The system:**

```mermaid
flowchart LR
    A["Apprentice's phone"] -->|SMS| T["Twilio"]
    T -->|"webhook POST"| G["SMS Gateway<br/>(Cloud Run)"]
    G -->|enqueue| Q["Cloud Tasks"]
    Q -->|"invoke per message"| E["Conversation Engine<br/>(Cloud Run)"]
    E <-->|"session state + lease"| F[("Firestore")]
    E -->|"1 structured call/msg"| L["LLM API"]
    E -->|reply| TW["Twilio REST API"]
    E -->|"on confirm"| S["Submissions service (existing)"]

    style E stroke-width:3px
    style L stroke-width:3px
```

The local build covers the **engine** and the **LLM interpreter**; the transport edge (Twilio, gateway, Cloud Tasks) and Firestore are specified in the tech spec but deliberately deferred — in-memory adapters stand in behind the same interfaces.

**Flow of a single message:**

```
SMS → Twilio → gateway (auth, dedupe) → queue → engine:
      acquire lease → load session → interpret (LLM) → validate → decide →
      [write submission if confirmed] → persist → reply → release lease
```

Conversation state lives in a session store (Firestore in production, in-memory locally), keyed by apprentice. The engine holds nothing in memory between messages — continuity comes entirely from loading and saving that document around each message.

Full detail, including the data model and per-component contracts, is in [`docs/tech-spec.md`](docs/tech-spec.md).

---

## One repository, real service boundaries

The whole system is a single TypeScript package. One `tsconfig.json`, one `node_modules`, one test command, and jump-to-definition that works across the whole flow — you can follow a message from arrival to the submission write without leaving the project.

The boundaries the spec draws between services are preserved as **five interfaces** defined in `src/domain/types.ts` — `SessionStore`, `Interpreter`, `Responder`, `SubmissionsClient`, `ApprenticeRepo`. The engine is callable with nothing but those five ports. Locally they're satisfied by `adapters/memory/` plus the real LLM interpreter; in production the same engine would run on Cloud Run with Firestore, Twilio, and Cloud Tasks adapters behind the identical interfaces. **Nothing above the adapter layer knows the difference** — that is the point of the adapter layer, and it's why the deferred cloud adapters are mechanical to add rather than a rewrite.

---

## Structure

```
src/
  domain/       Pure logic — types, decide(), validateSlots(), applySlots().
                No I/O, no network, no database. Fully unit-testable.
  engine/       The per-message lifecycle, plus the menu-mode fallback.
  handlers/     Handler registry — routing and the LLM tool schema both
                derive from it, so adding handlers won't touch the router.
  adapters/     Implementations of the five interfaces the engine depends on:
    llm/          the interpreter — the only non-deterministic component
    memory/       in-memory implementations for local runs, demos, tests
  local/        The interactive CLI demo — the whole flow in one process.
  config/       Seed data for local runs: demo apprentice + competencies.

test/
  domain/       Table-driven tests for the state machine and validator.
  adapters/     Contract tests the Firestore/Twilio versions must also pass.
  handlers/     Registry routing and the derived handler-name list.
  engine/       Lifecycle tests and the README conversation, run end-to-end.
  fixtures/     Golden dataset: (context, message) → expected interpretation.
  llm/          The same pairs, asserted against the real model (needs a key).

docs/
  tech-spec.md  Contracts, data model, component specs, behavior rules, build order.
```

Only `src/domain/` and `test/domain/` contain code today; every other directory above is a placeholder for the milestone that fills it (see [Roadmap](#roadmap)).

Deferred by design (fully specified in the tech spec, never scaffolded): `adapters/firestore/`, `adapters/twilio/`, `adapters/queue/`, and the `gateway/` webhook service. Each implements one of the existing five interfaces, so adding them touches nothing above the adapter layer.

## Code tour

The fastest path to understanding the system, inside-out — the same order it's being built. Steps 1–3 are merged and green; steps 4–6 are specified but not yet written.

1. **`src/domain/types.ts`** — the vocabulary. `Conversation` is the durable session; `Interpretation` is the contract the LLM must satisfy; the five port interfaces are the system's seams. Understand these and the data flow follows.
2. **`src/domain/decide.ts`** — the brain. A pure function `(state, interpretation, slots, competencies, now) → outcome` that owns every flow decision in the system, one visibly ordered branch per behavior rule R1–R10.
3. **`src/domain/validate.ts`** — the gate. LLM output is a proposal, never a fact: invalid slots are dropped so the machine re-asks.
4. **`src/engine/handleMessage.ts`** — the nine-step lifecycle for one message: acquire lease → load → interpret → validate → decide → write → persist → reply → release. The middle steps show the LLM quarantined between deterministic gates.
5. **`src/handlers/registry.ts`** — how the system stays open to new conversation types: the engine's dispatch and the LLM tool schema both derive from this one registry.
6. **`src/adapters/llm/interpreter.ts`** — the only non-deterministic component in the system: prompt assembly, schema-enforced output, and the fallback path when the model is unavailable.

---

## Roadmap

Every step is merged. Each was independently runnable and testable; no credentials were needed until the interpreter.

1. ~~**Scaffold** — `package.json`, `tsconfig.json`, vitest.~~ ✅
2. ~~**Domain core** — the tech-spec §4 contracts, then `decide()` and `validateSlots()` under TDD against the R1–R10 behavior table.~~ ✅
3. ~~**In-memory adapters** — session store with real lease semantics, idempotent submissions client, seeded apprentice repo.~~ ✅
4. ~~**Engine loop** — `handleMessage` wired to the in-memory adapters; a test runs a full multi-turn conversation end to end.~~ ✅
5. ~~**LLM interpreter** — the OpenRouter tool-schema interpreter with menu-mode fallback.~~ ✅
6. ~~**Local CLI demo** — drive the whole flow interactively from a terminal.~~ ✅

**Deferred by design** (specified in [tech-spec §5.1, §3, §6](docs/tech-spec.md); each slots behind an existing interface): Firestore session store with the lease transaction, Twilio gateway + responder, Cloud Tasks queue, and the v2 list in tech-spec §11.

---

## Running it

```bash
npm install
npm test          # 199 tests, no credentials or network needed
                  # (with a key present, 6 live evals run too)
npm run typecheck # tsc --noEmit, strict
npm run dev       # the interactive demo
```

### Without an API key

The interpreter is unavailable, so the system degrades to **menu mode** — the fallback path doing its job, not a reduced demo:

```
you> I need to log my hours
bot> Hi Marcus — you're enrolled in Electrical Level 2.
     Which competency? 1) Conduit bending 2) Panel wiring 3) Lockout/tagout

you> 2
bot> Panel wiring — how many hours?

you> 8
bot> What date is this for?

you> 2026-07-26
bot> Confirm: 8 hours, Panel wiring, Sunday, July 26. Reply YES to submit.

you> YES
bot> ✓ Submitted for approval. Your supervisor will be notified.
```

### With an API key

Copy `.env.example` to `.env` (or `.env.local` — both git-ignored, both loaded) and add an [OpenRouter](https://openrouter.ai/keys) key. Free text now works — `"log 8 hrs panel wiring yesterday"` fills every slot in one message and goes straight to the confirmation, with no special case in the state machine.

Three meta-commands make the internals visible while you drive it:

| Command | Shows |
|---|---|
| `/state` | the conversation doc the engine is working from |
| `/log` | every message stored, with the interpretation it produced |
| `/submissions` | what has actually been written — empty until you reply YES |
| `/help` | the list |
| `/quit` | exit, writing a full trace of the run to `logs/` |

Those three are the three things the session store holds, and the three collections Firestore would hold in production (tech-spec §3): the conversation, its message log, and the submissions write path. `/log` is the interesting one — each inbound row carries the `Interpretation` the model returned, which is both the compliance audit trail and the source of the golden eval dataset (§9).

State lives in memory for the life of the process: quitting clears it, which is the point of the in-memory adapter. The Firestore store that would persist it is specified in §3 and deliberately unbuilt.

### Seeing the whole path

`/quit` writes a timestamped trace to `logs/` (git-ignored). Each turn records seven sections end to end: what was typed, **the entire prompt exactly as the model saw it**, the raw response before any narrowing, the reply sent, and all three things the store now holds. It is the fastest way to answer "why did it do that" — and, because the response includes OpenRouter's usage block, what the turn cost.

Worth trying: reply `YES` twice (the second is acknowledged, not double-submitted), or `"4 on conduit and 4 on panel wiring"` then `"actually make it 6"` — the system asks which one you meant rather than guessing.

---

## Docs

- [`docs/tech-spec.md`](docs/tech-spec.md) — the implementation spec: data model, contracts, component responsibilities, concurrency and idempotency guarantees, error handling, testing strategy.
- [`AGENTS.md`](AGENTS.md) — what this repo optimizes for, plus conventions and invariants for AI coding agents working in it.
