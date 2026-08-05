# AGENTS.md

Guidance for AI coding agents working in this repository. Read [`README.md`](README.md) for what the project is and [`docs/tech-spec.md`](docs/tech-spec.md) for the full design before making changes.

## Commands

The project is not scaffolded yet — there is no `package.json`. Once it exists, this section should list the real commands. Expected shape:

```
npm test              # full suite
npm test -- --watch   # watch mode (use this while developing)
npm run typecheck
npm run lint
```

Update this section as soon as those exist. Never claim tests pass without running them.

## Repository shape

One repository, one TypeScript package, three entry points: `src/gateway/index.ts` and `src/engine/index.ts` deploy as separate Cloud Run services, and `src/local/index.ts` runs both in a single process against in-memory adapters for local development and demos. The gateway and engine communicate only through a queue interface — `adapters/queue/` has both a Cloud Tasks and an in-memory implementation — so the same code runs in either arrangement. Never let the gateway import from `engine/` directly; that coupling is what the queue interface exists to prevent.

## Architecture in one paragraph

One LLM call per inbound message turns free text into a structured `Interpretation` (`{ intent, handler, slots }`). Deterministic code validates that interpretation against real program data, then a pure state machine (`decide()`) uses it to compute the next conversation state and the reply to send. Conversation state persists in Firestore keyed by apprentice; the engine holds nothing in memory between messages. The gateway authenticates the sender by phone number and dedupes provider retries before any of this runs.

## Invariants

These are load-bearing. Violating one is a design regression, not a style issue — if a change appears to require it, stop and raise the conflict rather than working around it.

1. **`src/domain/` stays pure.** No I/O, no network, no SDK imports, no `Date.now()`, no randomness. Time enters through an injected clock. This is what makes the core testable without mocks.
2. **Dependency direction points inward.** `domain/` defines interfaces; `adapters/` implement them. Domain code never imports from `adapters/`, `engine/`, or `gateway/`.
3. **The LLM never decides control flow.** The interpreter returns data. Only `decide()` chooses the next state and the reply text. Never let model output become a reply verbatim, and never let it trigger a side effect directly.
4. **Every LLM output passes through `validateSlots()` before reaching `decide()`.** Model output is a proposal, never a fact. Invalid slots are dropped so the state machine re-asks — they are not surfaced as errors to the user.
5. **No submission write without an explicit `confirm` intent while in `confirming` state.** This is the compliance guarantee. The write is the only side effect in the system.
6. **Every submission write carries an idempotency key** (`apprenticeId:draftRevision`). Retries must never double-submit.
7. **The engine is stateless.** No module-level mutable state that survives a request. Any two invocations must be interchangeable.
8. **In the engine lifecycle, the submission write happens before persisting state.** If the write fails, the conversation must not advance to `submitted`, so a retry re-runs safely under the idempotency key.
9. **The lease is always released in a `finally` block.**
10. **Every inbound message is logged with its interpretation.** This is both the compliance audit trail and the source of the golden eval dataset.

## Testing

- **Domain tests need no mocks or fakes.** If a test for `decide()` or `validateSlots()` requires either, the purity invariant has been broken.
- **Engine tests use `src/adapters/memory/`,** not hand-written mocks. Keep the in-memory adapters faithful to the real ones' contracts.
- **Do not mock Firestore transactions.** A mocked `runTransaction` will let concurrent callers both succeed and proves nothing about the lease. Test adapters against the Firestore emulator instead.
- **Prefer table-driven tests** for the state machine — behavior is specified as rules R1–R9 in tech-spec §5.3, and each row maps to a case.
- Write the test before the implementation for domain logic.

## Conventions

- TypeScript strict mode. No `any` in `domain/`.
- Pure functions return new objects; don't mutate inputs (especially `Conversation` and `Draft`).
- Reply copy lives with the state machine, not scattered through adapters.
- Name things as the spec names them — `Conversation`, `Interpretation`, `Draft`, `Outcome`, `decide`, `applySlots`, `validateSlots`, `acquire`/`release`. Consistency with the spec matters more than personal preference.
- Comments explain constraints the code can't show. Don't narrate what the next line does.

## Keep in sync

- Changing the `Interpretation` shape means updating: the LLM tool schema in `adapters/llm/`, the fixtures in `test/fixtures/`, and tech-spec §4.
- Adding a handler means adding config to `src/handlers/` only. If it requires editing the router, the registry abstraction has failed — fix that instead.
- Changing state machine behavior means updating the R-table in tech-spec §5.3.

## Deferred by design

Do not build these without being asked; they are deliberate v2 scope (tech-spec §11): message debounce/coalescing, Pub/Sub ordering keys, multi-language replies, a second LLM provider, supervisor notification preferences.
