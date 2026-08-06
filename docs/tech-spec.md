# Tech Spec: Conversational SMS Assistant for OJT Hours

**Status:** v1.1 · **Scope:** Submit OJT Hours handler only · **Build:** local-first — the pure core, engine, LLM interpreter, and CLI demo (§10 M0–M4 and M6, plus the interpreter pulled forward from M5); cloud transport (gateway, Cloud Tasks, Firestore, Twilio) is specified here but deliberately deferred. **Built today: M0–M4 and M6, plus the interpreter pulled forward from M5 — the local build is complete.** · **Stack:** Node.js + TypeScript, GCP (Cloud Run, Cloud Tasks, Firestore), Twilio, hosted LLM API

This spec is written to be implementable incrementally. Components are ordered so the pure core (types → state machine → validator) can be built and tested with zero infrastructure, then wrapped outward with the interpreter, session store, and transport. See §10 for the recommended build order.

---

## 1. Overview

Apprentices submit On-the-Job Training (OJT) hours by texting a phone number. An LLM interprets each free-text message into structured data; a deterministic state machine owns the conversation flow, gathers required fields, confirms with the user, and writes to the existing submissions path (which triggers supervisor approval).

**Core architectural stance:** the LLM is a stateless interpreter (text → JSON), called exactly once per inbound message. All control flow, validation, and writes live in deterministic, unit-testable code. Conversation state persists in Firestore; the engine itself is stateless.

### Goals (v1)
- Receive SMS via Twilio webhook; resolve sender phone → known apprentice.
- Route interpreted intent to the Submit OJT Hours handler (registry designed for N handlers).
- Slot-fill: line items `[{competencyId, hours}]` + `workDate`; support multi-competency splits and one-shot messages.
- Explicit confirmation before any write; idempotent submission to the existing write path.
- p95 ≤ 5s inbound-to-reply; safe under bursts, retries, double-texts, and out-of-order arrival.

### Non-goals (v1)
- Supervisor approval UI, RTI hours, other submission types.
- Building/fine-tuning models; multi-language templating (design for it, don't build it).
- Debounce/coalescing of rapid message bursts (documented as a v2 refinement, §11).

---

## 2. System components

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
```

| Component | Responsibility | Explicitly NOT responsible for |
|---|---|---|
| SMS Gateway | Verify Twilio signature; dedupe by `MessageSid`; resolve phone → apprentice; enqueue task; ack 200 immediately | Interpreting messages, replying, any conversation logic |
| Cloud Tasks queue | Deliver one task per inbound message to the engine with retry/backoff | Ordering, conversation awareness |
| Conversation Engine | Full per-message lifecycle: lease → load → interpret → validate → decide → **write** → persist → reply → release | Holding state in memory between messages |
| Session Store (module) | Load/save/lock the conversation document | Business logic |
| Interpreter (module) | The single LLM call; prompt assembly; schema-enforced output; timeout + fallback signal | Deciding what happens next |
| Validator (module) | Check LLM proposals against real program data | Talking to the user |
| State Machine (`decide`) | Pure `(state, interp, slots, competencies, now) → outcome`; owns all flow decisions and reply selection | I/O of any kind |
| Handler registry (`src/handlers/`) | Map handler name → `decide` implementation; the engine dispatches through it and the LLM tool schema derives its handler enum from it | Conversation logic |
| Submissions client | Idempotent write to existing submissions path | Approval workflow |
| Demo config (`src/config/`) | Seed apprentice + competency data for local runs and tests | Anything at runtime in production |

---

## 3. Data model (Firestore)

### `conversations/{apprenticeId}` — the durable session (one active per apprentice)

```typescript
interface ConversationDoc {            // the STORED shape; the exported domain
                                       // Conversation is this minus `lock`
  apprenticeId: string;
  status: "gathering" | "confirming" | "submitted";
  activeHandler: HandlerName | null;   // "submit_ojt_hours" | null
  draft: {
    lineItems: Array<{ competencyId: string; hours: number | null }>; // null = pending
    workDate?: string;                 // ISO yyyy-mm-dd
  };
  draftRevision: number;               // bumped on corrections; feeds idempotency key
  conversationEpoch: number;           // epoch ms stamped when this conversation was created fresh;
                                       // distinguishes submissions across conversations (feeds idempotency key)
  lastInboundAt: number;               // epoch ms
  expiresAt: number;                   // lastInboundAt + 24h; Firestore TTL field
  lock?: { leaseUntil: number };       // per-conversation lease — STORAGE-LEVEL ONLY
}
```

The exported `Conversation` (declared in §4, implemented in `src/domain/types.ts`) is this document **without** `lock`. The lease is attached and stripped inside the session store, so pure domain code can neither read it nor accidentally drop it — `freshConversation()` returning a lock-free object is then harmless.

### `conversations/{apprenticeId}/messages/{messageSid}` — audit log + dedupe + eval mining

```typescript
interface MessageRecord {
  messageSid: string;                  // document id; outbound replies use `${inboundSid}:reply`
  direction: "inbound" | "outbound";
  body: string;
  receivedAt: number;
  interpretation?: Interpretation;     // inbound only; the LLM's raw JSON
  source?: "llm" | "menu";             // inbound only; menu-mode rows excluded from eval mining
  llmLatencyMs?: number;
}
```
Creation of this doc (create-if-absent, keyed by Twilio `MessageSid`) IS the inbound dedupe mechanism. Each processed turn writes two records: the inbound message (with its interpretation) and the outbound reply.

### Existing collections (read-only to us)
- `apprentices/{id}`: `phoneE164` (unique, indexed), `name`, `programId`, `programName` (denormalized for reply copy), `timezone`, `status`. Phone → apprentice lookup is the auth mechanism; inactive apprentices are refused.
- `programs/{id}/competencies/{id}`: `name`, `aliases[]`, `requiredHours`.

### Existing write path
- `submissions`: accepts `{ apprenticeId, workDate, lineItems, source: "sms", idempotencyKey }`. Key = `` `${apprenticeId}:${conversationEpoch}:${draftRevision}` ``. Duplicate key = no-op.

---

## 4. Contracts (TypeScript)

These types are the seams between every component. Build them first.

```typescript
// ── Reference data (mirrors the read-only Firestore collections in §3) ──
interface Apprentice {
  id: string;
  phoneE164: string;
  name: string;
  programId: string;
  programName: string;                 // denormalized: reply copy needs the name, not an id
  timezone: string;                    // IANA, e.g. "America/Chicago"
  status: "active" | "inactive";
}
interface Competency {
  id: string;
  name: string;
  aliases: string[];
  requiredHours: number;
}

// ── The draft under construction (embedded in Conversation, §3) ──
interface LineItem { competencyId: string; hours: number | null }  // null = pending
interface Draft {
  lineItems: LineItem[];
  workDate?: string;                   // ISO yyyy-mm-dd
}
// What the LLM may propose: competencyId is null when the user didn't name a
// target ("actually make it 6") — the state machine asks which item they meant.
interface ProposedLineItem { competencyId: string | null; hours: number | null }

type HandlerName = "submit_ojt_hours";  // the registry in src/handlers/ is keyed by this

// ── LLM output contract (enforced via tool-call schema, never parsed from prose) ──
type Intent =
  | "provide_info"   // user supplied data (possibly partial, possibly everything)
  | "correct_info"   // user is amending the draft
  | "confirm"        // YES / affirmative to a pending confirmation
  | "cancel" | "restart"
  | "help" | "unknown";

interface Interpretation {
  intent: Intent;
  handler: HandlerName | null;
  slots: {
    lineItems?: ProposedLineItem[];
    workDate?: string;                 // model resolves "yesterday" → ISO using injected today+tz
  };
}

// ── Validator output ──
interface ValidatedSlots {
  lineItems: ProposedLineItem[];       // invalid entries dropped
  workDate?: string;                   // dropped if invalid
}

// ── The durable session, as domain code sees it (§3's document minus the lease) ──
type Conversation = Omit<ConversationDoc, "lock">;

// ── State machine output ──
interface Outcome {
  next: Conversation;
  reply: string;
  sideEffect?: "submit";
}

// ── The pure domain functions ──
// Time enters as a parameter — domain code never calls Date.now().
// Competencies are passed in because reply copy needs names, not just ids.
declare function decide(
  convo: Conversation, interp: Interpretation, slots: ValidatedSlots,
  competencies: Competency[], now: number,
): Outcome;
declare function validateSlots(
  slots: Interpretation["slots"], competencies: Competency[],
  timezone: string, now: number,
): ValidatedSlots;
declare function applySlots(draft: Draft, slots: ValidatedSlots): Draft;      // replace-by-competencyId merge
declare function missingSlots(draft: Draft): MissingSlot[];                  // priority order, §5.3
// R10's trigger: true iff an untargeted item exists AND >1 line item remains after
// this batch's targeted merges. decide() consults this; applySlots' second-pass
// guard is its inverse by construction — change one and you must change the other.
declare function untargetedIsAmbiguous(draft: Draft, slots: ValidatedSlots): boolean;

// ── The engine's own contract (§5.2) ──
interface EngineDeps {                 // the five ports, and nothing else
  session: SessionStore; interpreter: Interpreter; responder: Responder;
  submissions: SubmissionsClient; apprentices: ApprenticeRepo;
}
interface InboundTask {
  apprenticeId: string;                // resolved from phone at the gateway (§5.1)
  messageSid: string; body: string;
  receivedAt: number;                  // the engine's clock; passed down as `now`
}
// Re-enqueueing a bounced message is the caller's concern (Cloud Tasks 5xx retry;
// the REPL waits ~750ms).
type EngineResult = { kind: "handled" } | { kind: "lease_busy" };
declare function handleMessage(deps: EngineDeps, task: InboundTask): Promise<EngineResult>;

// ── Session helpers (pure; time enters as `now`) ──
type MissingSlot = "hours" | "competency" | "workDate";
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
declare function idempotencyKey(convo: Conversation): string;   // `${id}:${epoch}:${revision}`
declare function freshConversation(apprenticeId: string, now: number): Conversation;
declare function touch(convo: Conversation, now: number): Conversation;          // engine step 2
declare function freshIfExpired(convo: Conversation, now: number): Conversation; // R9, engine step 2
declare class InterpreterUnavailable extends Error {}

// ── The submission payload (the §3 write path, typed) ──
// Hours are non-null by construction: only a complete, confirmed draft becomes a Submission.
interface Submission {
  apprenticeId: string;
  workDate: string;
  lineItems: Array<{ competencyId: string; hours: number }>;
  source: "sms";
  idempotencyKey: string;
}
// The narrowing itself (engine step 6). Throws if the draft is incomplete — that
// can only happen if R4/R5 have been broken, so it fails loudly rather than
// writing a malformed submission.
declare function toSubmission(apprenticeId: string, convo: Conversation): Submission;

// ── The five module interfaces (stub-friendly by design) ──
interface SessionStore {
  // Returns the conversation, creating a fresh one if none exists (`now` feeds
  // conversationEpoch). Returns null only when another worker holds the lease.
  acquire(apprenticeId: string, now: number): Promise<Conversation | null>;
  // Persists the conversation plus this turn's records (inbound + outbound).
  save(convo: Conversation, messages: MessageRecord[]): Promise<void>;
  release(apprenticeId: string): Promise<void>;
  // Most recent `limit` records, oldest first. The engine reads these and hands
  // them to the interpreter (§5.5) — the interpreter does no reads of its own.
  recentMessages(apprenticeId: string, limit: number): Promise<MessageRecord[]>;
}
// Assembled by the engine and handed over whole: the interpreter does no reads
// of its own and reads no clock of its own (§5.5), so one `now` feeds both the
// model's date resolution and the validator that checks its answer.
interface InterpretContext {
  state: Conversation; apprentice: Apprentice;
  competencies: Competency[];          // the closed set the model may name
  turns: MessageRecord[];              // last few records, oldest first
  now: number;                         // epoch ms; the engine's clock
}
interface Interpreter {
  interpret(body: string, context: InterpretContext): Promise<Interpretation>;
  // throws InterpreterUnavailable on timeout/outage → caller falls back to menu mode
}
interface Responder { send(phoneE164: string, body: string): Promise<void>; }
interface SubmissionsClient { write(submission: Submission): Promise<void>; }  // duplicate key = no-op
interface ApprenticeRepo {
  byPhone(phoneE164: string): Promise<Apprentice | null>;
  byId(id: string): Promise<Apprentice>;
  // Mirrors programs/{id}/competencies. MUST return a stable, deterministic order
  // across calls — menu numbering and menu-mode digit parsing map positions to
  // competencies on different turns, from different fetches.
  competencies(programId: string): Promise<Competency[]>;
}
```

---

## 5. Component specs

### 5.1 SMS Gateway (`POST /twilio/inbound`)
1. Verify `X-Twilio-Signature`; reject 403 on mismatch.
2. `apprenticeRepo.byPhone(From)` → if null: reply (via REST, still async) with generic no-PII message; log; stop. Honor STOP/HELP keywords.
3. Dedupe: transactional create of `messages/{MessageSid}` stub; if exists → return 200, stop.
4. Enqueue `{ apprenticeId, body, messageSid }` to Cloud Tasks.
5. Return `200` with empty TwiML. Target: < 300ms total.

### 5.2 Conversation Engine (`POST /tasks/process`)
The nine-step lifecycle (numbered comments must appear in code):
```
1 acquire lease  → null? signal lease_busy and return (re-enqueueing is the
                   caller's concern: Cloud Tasks retries on 5xx; the local
                   harness waits ~750ms and retries)
2 load/refresh   → freshIfExpired(convo)
3 interpret      → ONE LLM call, given session.recentMessages(id, 6) as context.
                   On InterpreterUnavailable after 1 retry: synthesize menu-mode
                   Interpretation (numeric parsing only)
4 validate       → validateSlots(interp.slots, competencies, timezone, now)
5 decide         → pure state machine
6 side effect    → if "submit": submissions.write(toSubmission(apprenticeId, next))
                   — a narrowing step, not a spread: Draft permits hours: null and
                   an absent workDate, Submission permits neither. R4/R5 guarantee
                   completeness; the narrowing is where that guarantee is enforced.
7 persist        → session.save(next, [inboundRecord, outboundRecord])
8 reply          → responder.send(...). On the first reply of a fresh conversation
                   the engine prefixes the greeting ("Hi {name} — you're enrolled
                   in {programName}."); decide() never emits it, so the state
                   machine stays free of personalization.
9 release        → finally-block, always
```
Ordering note: 6 before 7 is deliberate — if the submission write fails, state is NOT advanced to `submitted`, and the task retry re-runs safely under the idempotency key.

### 5.3 State machine (`decide`) — behavioral requirements
Slot-driven rule: *ask for the highest-priority missing slot; if none missing, confirm; only an explicit `confirm` intent in `confirming` state triggers the side effect.*

Priority of missing slots: incomplete line item hours → competency (no line items at all) → workDate.

Rows overlap (R1/R2 say "any"; R10 is intent-independent), so **the table is evaluated top-down with one refinement: the first matching rule wins in the order R1 → R2 → R8 → R10 → R5/R6/R7 → R3/R4.** Consequences that order encodes: cancel-in-`submitted` takes R1 (with copy clarifying nothing was un-submitted); help never changes state even in `submitted`; an ambiguous untargeted correction pre-empts both R5 and R6 — a YES that arrives carrying one produces no side effect.

| # | Given state | On | Then |
|---|---|---|---|
| R1 | any | `cancel`/`restart` | fresh conversation; acknowledge |
| R2 | any | `help` | contextual help for current state; state unchanged |
| R3 | `gathering`, slots missing | `provide_info`/`correct_info` | merge slots; ask next missing slot |
| R4 | `gathering`, all slots filled | `provide_info`/`correct_info` | → `confirming`; render full confirmation |
| R5 | `confirming` | `confirm` | → `submitted`; sideEffect `submit`; success reply. Slots riding along with the YES are ignored — the write is byte-for-byte the draft the last confirmation displayed (invariant 5). Defensive: an incomplete draft here returns to `gathering` and asks instead of submitting |
| R6 | `confirming` | `correct_info` | merge slots; `draftRevision++`; re-render confirmation (a correction that leaves a slot missing returns to `gathering` and asks) |
| R7 | `confirming` | anything else | re-prompt: "Reply YES to submit, or tell me what to change" |
| R8 | `submitted` | any new message | fresh conversation; "already submitted ✓" acknowledgment |
| R9 | expired (`expiresAt` past) | any | treated as fresh before decide() runs (step 2) |
| R10 | draft holds >1 line item after this message's targeted items merge | untargeted correction (line item with no competency named) | that item is not applied — everything else in the message merges (in `confirming`, bumping `draftRevision`); ask which competency was meant |

### 5.4 Validator — rules
- `competencyId` ∈ apprentice's program competency set, or `null` (untargeted correction — passes through for `decide()` to disambiguate, R10); unknown ids drop the line item.
- `hours` ∈ (0, 16]; `null` allowed (pending). Quarter-hour rounding happens **before** the bounds check (16.1 → 16 is kept; 16.2 → 16.25 is dropped). Non-finite values are dropped.
- `workDate`: not future (apprentice tz — "today" follows the apprentice's clock, not UTC), within 14-day lookback; else drop → machine re-asks. Malformed strings (not `yyyy-mm-dd`) and impossible calendar dates (Feb 30) are dropped the same way.
- Merging (`applySlots`) is **two passes, targeted first**: a proposal naming a competencyId replaces that line item (that's how corrections work) or appends it if new — except a null-hours proposal never erases hours the user already gave. Untargeted proposals are applied only in the second pass, and only when exactly one line item remains, so the result never depends on the order items arrived in within a message.
- An untargeted proposal that the second pass would skip is R10's trigger. `untargetedIsAmbiguous(draft, slots)` is what `decide()` consults, and it is the exact inverse of the second pass's own guard — they are two expressions of one rule, so a change to either must change both or corrections start vanishing unquestioned.

### 5.5 Interpreter — the LLM call
- Provider: **OpenRouter** (`https://openrouter.ai/api/v1`), which speaks the OpenAI chat-completions API — reached with the OpenAI SDK pointed at that base URL. Model: small/fast tier, `openai/gpt-4o-mini`; `temperature: 0`, `max_tokens: 400`, forced tool choice on an `interpret` tool whose parameter schema = `Interpretation`.
- The provider lives entirely behind the `Interpreter` port: swapping it changes `src/adapters/llm/` and nothing else. Tool arguments arrive as a JSON **string** the model wrote, so a malformed one is a real failure mode — it narrows to `intent: "unknown"` like any other unusable output.
- Prompt context (assembled fresh per message): apprentice name + program; competency list as closed `{id, name, aliases}` set; `today` + timezone; `conversationState`; current `draft`; last ~6 message turns (passed in by the engine — the interpreter does no reads of its own).
- **Classification requirement:** a data-bearing message while `status: "confirming"` must be classified `correct_info`, not `provide_info` — R7 drops `provide_info` data in that state by design. The prompt's `conversationState` + `draft` context exists to make this reliable, and the golden fixtures must cover it.
- Timeout 2.5s; 1 retry; then throw `InterpreterUnavailable` → engine synthesizes a menu-mode interpretation (bare numeric parsing: digits map to menu positions / hours, "YES"/"NO" keywords). A digit answering R10's "which competency?" question resolves through the same main-menu numbering, becoming a targeted correction.
- Every `(body, interpretation)` pair is persisted (§3) → golden-dataset source for CI evals.

---

## 6. Concurrency & idempotency (the safety table)

| Threat | Mechanism | Layer |
|---|---|---|
| Twilio webhook retries (same MessageSid) | create-if-absent on `messages/{MessageSid}` | Gateway |
| Two messages processed simultaneously | per-conversation lease (txn on `lock.leaseUntil`, 30s) + re-enqueue w/ backoff | Engine step 1 |
| Double-texted YES (two distinct sids) | R5/R8: second YES arrives in `submitted` state | State machine |
| Duplicate submission write (task retry) | `idempotencyKey` on submissions write | Submissions client |
| Stale draft submitted after silence | `expiresAt` TTL + freshIfExpired | Engine step 2 |
| Worker crash while holding lease | lease expires after 30s; task retry re-acquires | Lease design |

Known gaps (accepted for v1):
- The lease gives mutual exclusion, not FIFO. Upgrade path: Pub/Sub ordering keys on `apprenticeId`.
- The idempotency key does not cover a correction interleaving between a failed submit-persist and its task retry: YES at rev 0 → write `…:0` succeeds but persist fails → a correction processes first (no FIFO), bumping to rev 1 → the retried YES submits `…:1`. Two submissions land. Consequence of the no-FIFO gap above; same upgrade path closes both.

---

## 7. Latency budget (p95 target ≤ 5s)

Typical case: gateway ≤ 300ms → queue hop 100–300ms → lease+load ~50ms → LLM 800–2000ms → decide+persist ~100ms → Twilio send 200–500ms ⇒ **~1.5–3.2s**.

The p95 ≤ 5s target leaves headroom above the typical case for one interpreter retry, a lease bounce, or a cold model. Min instances ≥ 1 on both services (predictable Monday bursts) keeps cold starts out of the tail.

---

## 8. Error handling summary

| Failure | Behavior |
|---|---|
| LLM timeout/outage | menu-mode fallback (numeric-only parsing); feature degrades, never dies |
| Firestore txn contention | task retry via queue; lease serializes |
| Twilio send failure | retry send ×2; state already persisted, so a task-level retry must NOT re-run the LLM. Check: an outbound `MessageRecord` written under this inbound `MessageSid`'s processing (§3) already exists → skip steps 3–7, resend only. (The message lookup this needs lands with the cloud transport, M5.) |
| Submission write failure | state not advanced (step 6 before 7); task retry re-runs idempotently |
| Unknown phone | generic no-PII reply, log, honor STOP/HELP |
| Invalid LLM output vs schema | API-level schema enforcement retries once; then treat as `unknown` intent |

---

## 9. Testing strategy

1. **Pure core (no mocks needed):** `decide()` — table-driven tests covering R1–R10 and every edge scenario (one-shot, split hours, correction, double YES, expiry). `validateSlots` + `applySlots` — property-ish tests on bounds and merge semantics.
2. **Golden interpreter set:** `fixtures/*.json` of `(context, body) → expected Interpretation`; run against the real model in CI (non-blocking initially), against a `FakeInterpreter` in unit tests.
3. **Engine lifecycle:** `handleMessage` with in-memory fakes for all five interfaces; assert ordering (6-before-7), lease bounce path, fallback path.
4. **Thin E2E:** one happy-path test against emulators (Firestore emulator + stubbed Twilio/LLM).

---

## 10. Build order (designed for incremental delivery)

Each milestone compiles, runs, and is demonstrable on its own. No credentials or GCP access needed until M5.

- **M0 — Skeleton:** repo init, `tsconfig`, vitest, folder layout: `src/domain` (types, decide, validate), `src/engine`, `src/adapters`, `test/`.
- **M1 — Types + contracts:** everything in §4. This is the whole design expressed as code.
- **M2 — State machine TDD:** `decide()`, driven by the R-table. Happy path R3→R4→R5 first, then the one-shot and double-YES tests. (The merge helpers it calls — `applySlots`/`missingSlots` — ship with M3 and may land first.) *This is the highest-value milestone — it proves the control-flow thesis in runnable code.*
- **M3 — Validator:** `validateSlots` + tests for bounds and drop-don't-error semantics.
- **M4 — Engine loop with fakes:** `handleMessage` against `InMemorySessionStore`, `FakeInterpreter` (canned Interpretations keyed by input text), `CapturingResponder`. The 5-turn Marcus conversation runs through it in a test asserting the replies.
- **M5 — Real adapters:** the LLM interpreter (OpenRouter, via the OpenAI SDK, with a forced tool schema) is **pulled forward and built** — it is the demo. Deliberately deferred: Firestore session store w/ lease txn, Twilio responder, gateway with signature verify, Cloud Tasks queue. Their behavior is fully specified in §5.1, §3, and §6; every one implements an existing §4 port, so adding them touches no code above the adapter layer.
- **M6 — Local CLI demo:** `src/local/index.ts` (`npm run dev`) drives the whole flow interactively over the in-memory adapters and the real interpreter. This is the demo artifact; nothing above the adapter layer changes to get here.

Stub-first rule: every adapter implements a §4 interface, so fakes and real implementations are interchangeable — the session never blocks on infrastructure.

---

## 11. Deferred (v2) — name them, don't build them

Debounce/coalesce rapid bursts (1–2s buffer, one LLM call per burst) · Pub/Sub ordering keys · per-apprentice language preference + templated i18n replies · provisioned LLM throughput / second provider behind the `Interpreter` interface · supervisor notification preferences.

---

## 12. Open questions (good to raise while pairing)

1. Max lookback window for `workDate` — program-configurable or global 14 days?
2. Should a submission for a date that already has pending hours warn ("you already logged 8h for Jul 26")?
3. Shared phone numbers (two apprentices, one device) — block, or disambiguate by name?
4. Menu-mode copy: how much do we invest in the degraded path's UX for v1?
