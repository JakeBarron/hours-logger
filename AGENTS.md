# AGENTS.md

Guidance for AI coding agents working in this repository. Read [`README.md`](README.md) for what the project is and [`docs/tech-spec.md`](docs/tech-spec.md) for the full design before making changes. Per-domain agent definitions live in [`.claude/agents/`](.claude/agents/) — use the matching agent for work in its territory.

## What this repo is

This is a **demonstration project**: its purpose is to show the architecture — an LLM quarantined as a stateless interpreter between deterministic gates, with a pure state machine owning a compliance-critical write path. It is optimized for a first-time reader following the code tour, not for production completeness.

That changes how you write code here:

- **Every file is a teaching artifact.** Small files, no cleverness, no speculative abstraction. The decision logic in `decide()` should fit on one screen.
- **If a change makes a file harder to read aloud, it's wrong** — even if it's more general, more efficient, or more idiomatic somewhere else.
- **Name things as the spec names them** — `Conversation`, `Interpretation`, `Draft`, `Outcome`, `Submission`, `decide`, `applySlots`, `validateSlots`, `missingSlots`, `acquire`/`release`. The spec and the code are the same document in two forms; consistency matters more than personal preference.
- **Simple beats complete.** Deferred scope stays deferred (see the end of this file). Don't add configuration, options, or layers for futures the spec has already chosen not to build yet.

## Commands

```
npm test              # full suite. Reads .env / .env.local / local.env: with a
                      # key present the live interpreter evals run too (real
                      # calls, a few seconds); without one they skip.
npm test -- --watch   # watch mode (use this while developing)
npm run typecheck     # tsc --noEmit, strict
npm run dev           # the interactive CLI demo (menu mode without a key)

OPENROUTER_API_KEY=... npm test   # same, without a key file
```

There is deliberately **no linter**: strict TypeScript plus a small, read-everything codebase covers it, and a lint config is one more file that teaches nothing. Never claim tests pass without running them.

## Where the build stands

Read this first — it is the only place that says what actually exists.

| Area | State |
|---|---|
| `src/domain/types.ts` | **Built.** All contracts and the five ports. |
| `src/domain/validate.ts` | **Built.** `validateSlots`, `applySlots`, `missingSlots`, `untargetedIsAmbiguous`. |
| `src/domain/decide.ts` | **Built.** The R1–R10 state machine and all reply copy. |
| `src/adapters/memory/` | **Built.** `InMemorySessionStore` (lease), `InMemorySubmissions`, `InMemoryApprenticeRepo`, `CapturingResponder`, `FakeInterpreter` / `UnavailableInterpreter`. |
| `src/config/demo.ts` | **Built.** Marcus + the Electrical Level 2 competencies — one definition, shared by the demo and the test fixtures. |
| `src/handlers/` | **Built.** `HandlerDefinition`, the `submit_ojt_hours` handler, and the registry (`resolveHandler`, `handlerNames`, `DEFAULT_HANDLER`). |
| `src/engine/menuMode.ts` | **Built.** The keyword/numeric fallback used when the interpreter is down. |
| `src/engine/handleMessage.ts` | **Built.** The nine-step lifecycle, against the five ports and nothing else. |
| `src/adapters/llm/` | **Built and verified live.** `buildInterpretTool()` and `OpenRouterInterpreter` (`openai/gpt-4o-mini` via OpenRouter, forced tool choice). All six golden evals pass against the real model. |
| `src/local/` | **Built.** `demo.ts` holds everything that decides output (and is tested); `index.ts` is readline only; `trace.ts` records each turn end to end and writes it to `logs/` on exit. `/state`, `/log`, `/submissions` expose the three things the store holds. |
| `src/config/env.ts` | **Built.** Loads `.env` / `.env.local` / `local.env` — Node does not do this on its own. |
| `test/` | **Built.** 199 offline tests, plus 6 live golden evals that run when a key is present. |

Cloud transport (Firestore, Twilio, gateway, Cloud Tasks) is specified but deliberately never built — see **Deferred by design** below.

## How work lands here

The owner reviews and approves everything. Follow this loop exactly:

1. **One concept per PR.** A handful of files, a plain-language body, and a **"How to test"** section with exact commands. Prefer more small PRs over fewer large ones — a PR the owner can't verify quickly has failed regardless of its correctness.
2. **Test-first for domain logic.** Commit the red suite, then the implementation that turns it green, so the history shows the TDD.
3. **Run one adversarial review agent** (Opus) against every PR immediately after opening it — before telling the owner it exists. It reviews the diff against this file's invariants and the spec. Post a condensed findings table as a PR comment with `gh pr comment`.
4. **Fix gating findings on the same branch** before announcing. Surface genuine judgment calls to the owner instead of deciding silently.
5. **Only then announce the PR.** Never announce one whose review hasn't run — the owner merges fast, and a fix that lands after the merge is a fix that lands nowhere.
6. **Never merge.** The owner merges. Wait for confirmation before starting the next PR.

Spec changes ride along: if a review finding or an implementation decision changes behavior, the tech-spec edit belongs in the same PR (see **Keep in sync**).

## Repository shape

One TypeScript package. `src/domain/` defines all types and the five port interfaces (`SessionStore`, `Interpreter`, `Responder`, `SubmissionsClient`, `ApprenticeRepo`); `src/engine/` runs the per-message lifecycle against those ports and nothing else — **the engine must stay callable with nothing but the five ports**. `src/adapters/memory/` and `src/adapters/llm/` are where those ports get implemented; the Firestore/Twilio/queue/gateway pieces are fully specified (tech-spec §5.1, §3, §6) and deliberately not built. `src/local/` is the interactive demo harness; `src/config/` is seed data for it. (What of this exists today is in **Where the build stands**.)

## Architecture in one paragraph

One LLM call per inbound message turns free text into a structured `Interpretation` (`{ intent, handler, slots }`). Deterministic code validates that interpretation against real program data, then a pure state machine (`decide()`) uses it to compute the next conversation state and the reply to send. Conversation state persists in the session store keyed by apprentice; the engine holds nothing in memory between messages. In production a gateway authenticates the sender by phone number and dedupes provider retries before any of this runs.

## Invariants

These are load-bearing. Violating one is a design regression, not a style issue — if a change appears to require it, stop and raise the conflict rather than working around it.

1. **`src/domain/` stays pure.** No I/O, no network, no SDK imports, no `Date.now()`, no randomness. Time enters as a `now` parameter. This is what makes the core testable without mocks.
2. **Dependency direction points inward.** `domain/` defines interfaces; `adapters/` implement them. Domain code never imports from `adapters/`, `engine/`, or `handlers/`.
3. **The LLM never decides control flow.** The interpreter returns data. Only `decide()` chooses the next state and the reply text. Never let model output become a reply verbatim, and never let it trigger a side effect directly.
4. **Every LLM output passes through `validateSlots()` before reaching `decide()`.** Model output is a proposal, never a fact. Invalid slots are dropped so the state machine re-asks — they are not surfaced as errors to the user.
5. **No submission write without an explicit `confirm` intent while in `confirming` state.** This is the compliance guarantee. The write is the only side effect in the system.
6. **Every submission write carries an idempotency key** (`${apprenticeId}:${conversationEpoch}:${draftRevision}`). Retries must never double-submit.
7. **The engine is stateless.** No module-level mutable state that survives a request. Any two invocations must be interchangeable.
8. **In the engine lifecycle, the submission write happens before persisting state.** If the write fails, the conversation must not advance to `submitted`, so a retry re-runs safely under the idempotency key.
9. **The lease is always released in a `finally` block.**
10. **Every inbound message is logged with its interpretation.** This is both the compliance audit trail and the source of the golden eval dataset.

## Testing

- **Write the test before the implementation** for domain logic.
- **Domain tests need no mocks or fakes.** If a test for `decide()` or `validateSlots()` requires either, the purity invariant has been broken.
- **Engine tests use `src/adapters/memory/`,** not hand-written mocks. Keep the in-memory adapters faithful to the real ones' contracts — an unfaithful fake invalidates every test built on it.
- **Prefer table-driven tests** for the state machine — behavior is specified as rules R1–R10 in tech-spec §5.3, and each row maps to a case.
- When the Firestore adapter lands (M5): do not mock transactions — a mocked `runTransaction` lets concurrent callers both succeed and proves nothing about the lease. Test against the emulator.

## Conventions

- TypeScript strict mode. No `any` in `domain/`.
- Pure functions return new objects; don't mutate inputs (especially `Conversation` and `Draft`).
- Reply copy lives with the state machine, not scattered through adapters.
- Comments explain constraints the code can't show. Don't narrate what the next line does. Exception: the nine numbered lifecycle comments in `handleMessage` are required by the spec.

## Keep in sync

- Changing the `Interpretation` shape means updating: the LLM tool schema in `adapters/llm/schema.ts`, the fixtures in `test/fixtures/`, and tech-spec §4 — in the same PR.
- Adding a handler means adding its name to `HandlerName` in `src/domain/types.ts` and its config to `src/handlers/` — nothing else. If it requires editing the engine's dispatch, the registry abstraction has failed — fix that instead.
- Changing state machine behavior means updating the R-table in tech-spec §5.3.
- Changing anything a doc describes means updating the doc — run the checks in `.claude/agents/docs.md`.

## Deferred by design

Do not build these without being asked; they are deliberate scope decisions:

- **M5 cloud adapters** (tech-spec §10): Firestore session store, Twilio gateway/responder, Cloud Tasks queue.
- **v2 features** (tech-spec §11): message debounce/coalescing, Pub/Sub ordering keys, multi-language replies, a second LLM provider, supervisor notification preferences.
