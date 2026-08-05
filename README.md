# hours-logger

A conversational SMS assistant that lets apprentices log On-the-Job Training (OJT) hours by text message. An LLM interprets free-text messages into structured data; a deterministic state machine owns the conversation flow, confirms with the user, and writes the submission for supervisor approval.

> **Status:** scaffold only — structure and docs are in place, no implementation yet. See [Roadmap](#roadmap).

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
System:      Confirm: 8 hours, Panel wiring, Sunday July 26. Reply YES to submit.
Apprentice:  YES
System:      ✓ Submitted for approval. Your supervisor will be notified.
```

Real messages don't stay on that path. `"log 8 hrs panel wiring yesterday"` in one shot. `"4 on conduit and 4 on panel wiring."` `"Actually make it 6."` A three-day silence mid-conversation. A double-texted `YES`. The design handles each of these without special-casing them.

---

## Architectural stance

**The LLM is a stateless interpreter, not a decision-maker.**

Every inbound message triggers exactly one LLM call whose only job is turning free text into structured JSON (`{ intent, handler, slots }`). A pure state machine reads that JSON and decides what happens next. The model never picks the next question, never composes a state-changing reply, and never touches the write path.

This matters because OJT hours are a compliance write path. Every transition needs to be reproducible and auditable — *"the model decided to submit"* is not an acceptable audit entry. It also keeps the core unit-testable with zero LLM calls, bounds latency to one model call per message, and allows graceful degradation: if the LLM is unavailable, the same state machine runs a numbered-menu mode.

**Flow of a single message:**

```
SMS → Twilio → gateway (auth, dedupe) → queue → engine:
      acquire lease → load session → interpret (LLM) → validate → decide →
      [write submission if confirmed] → persist → reply → release lease
```

Conversation state lives in Firestore, keyed by apprentice. The engine holds nothing in memory between messages — continuity comes entirely from loading and saving that document around each message.

Full detail, including the data model and per-component contracts, is in [`docs/tech-spec.md`](docs/tech-spec.md).

---

## One repository, real service boundaries

Every part of the system lives here — the webhook, the queue, the conversation engine, the Firestore code, and the LLM interpreter — as a single TypeScript package. One `tsconfig.json`, one `node_modules`, one test command, and jump-to-definition that works across the whole flow. You can follow a message from the webhook to the database without leaving the project.

The service boundaries from the spec are preserved as modules, each with its own entry point:

| Entry point | Deploys as | Responsibility |
|---|---|---|
| `src/gateway/index.ts` | Cloud Run HTTP service | Twilio webhook: verify, authenticate, dedupe, enqueue |
| `src/engine/index.ts` | Cloud Run task handler | The per-message lifecycle |
| `src/local/index.ts` | Nothing — local only | Runs both in one process with an in-memory queue |

Locally, `src/local/` wires the two together so the entire conversation flow runs in a single process with no GCP resources — useful for demos and for driving the system from a test harness. In production the same code deploys as two Cloud Run services with Cloud Tasks between them. **Only the entry point and the queue adapter change; nothing in `domain/`, `engine/`, or `gateway/` knows the difference.**

That is the point of the adapter layer: `adapters/queue/` has an in-memory implementation and a Cloud Tasks implementation behind one interface, exactly as `adapters/firestore/` and `adapters/memory/` do for storage.

---

## Structure

```
src/
  domain/       Pure logic — types, decide(), validateSlots(), applySlots().
                No I/O, no network, no database. Fully unit-testable.
  engine/       The per-message lifecycle that orchestrates everything.
  gateway/      Inbound webhook: signature verification, dedupe, phone → apprentice.
  handlers/     Handler registry. Currently just submit_ojt_hours; routing is
                generated from this config so adding handlers doesn't touch the router.
  adapters/     Implementations of the interfaces the engine depends on:
    firestore/    session store (with lease), apprentice repo, submissions client
    llm/          the interpreter — the only non-deterministic component
    twilio/       outbound responder
    queue/        Cloud Tasks + in-memory implementations of the same interface
    memory/       in-memory fakes for local runs, demos, and tests
  local/        Dev harness — runs gateway and engine together in one process.
  config/       Environment and runtime configuration.

test/
  domain/       Table-driven tests for the state machine and validator.
  engine/       Lifecycle tests using the in-memory adapters.
  fixtures/     Golden dataset: (context, message) → expected interpretation.

docs/
  tech-spec.md        Contracts, data model, component specs, behavior rules, build order.
  pairing-gameplan.md Session plan used to drive the initial implementation.
```

Every adapter implements an interface defined in `domain/`, so the in-memory fakes and the real implementations are interchangeable. Nothing above the adapter layer knows which is in use.

## Code tour

The fastest path to understanding the system, inside-out — the same order it was built:

1. **`src/domain/types.ts`** — the vocabulary. `Conversation` is the durable session; `Interpretation` is the contract the LLM must satisfy. Understand these two and the data flow follows.
2. **`src/domain/decide.ts`** — the brain. A pure function `(state, interpretation, slots) → outcome` that owns every flow decision in the system. The whole behavior fits on one screen.
3. **`src/engine/handleMessage.ts`** — the nine-step lifecycle for one message: acquire lease → load → interpret → validate → decide → write → persist → reply → release. The three middle steps show the LLM quarantined between deterministic gates.
4. **`src/gateway/webhook.ts`** — the front door. Phone-number authentication and `MessageSid` deduplication, then hand off to the queue.
5. **`src/adapters/firestore/sessionStore.ts`** — how conversation state persists, and the lease transaction that serializes a single apprentice's messages.
6. **`src/adapters/llm/interpreter.ts`** — the only non-deterministic component in the system: prompt assembly, schema-enforced output, and the fallback path when the model is unavailable.

---

## Roadmap

Ordered so that each step is independently runnable and testable. Steps 1–4 require no credentials or cloud access.

1. **Scaffold** — `package.json`, `tsconfig.json`, test runner, lint.
2. **Domain types** — the contracts in tech-spec §4.
3. **State machine** — `decide()` under TDD against the R1–R9 behavior table.
4. **Engine loop** — `handleMessage` wired to in-memory adapters; a test that runs a full multi-turn conversation end to end.
5. **Gateway and local harness** — webhook with signature verification and dedupe, the in-memory queue, and `src/local/` running both services in one process. At this point the whole system is demonstrable end to end with no cloud resources.
6. **Real adapters** — Firestore session store with the lease transaction, LLM interpreter with a tool schema, Twilio responder, Cloud Tasks queue.

---

## Docs

- [`docs/tech-spec.md`](docs/tech-spec.md) — the implementation spec: data model, contracts, component responsibilities, concurrency and idempotency guarantees, error handling, testing strategy.
- [`docs/pairing-gameplan.md`](docs/pairing-gameplan.md) — the build plan for the first implementation session.
- [`AGENTS.md`](AGENTS.md) — conventions and invariants for AI coding agents working in this repo.
