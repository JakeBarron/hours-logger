// The type vocabulary for the whole system (tech-spec §3–§4).
// Every seam between components is defined here; build order starts here (M1).
// Domain rule: no I/O and no Date.now() — time always enters as a `now` parameter.

// ── Reference data (mirrors the read-only Firestore collections, §3) ──

export interface Competency {
  id: string;
  name: string;
  aliases: string[];
  requiredHours: number;
}

export interface Apprentice {
  id: string;
  phoneE164: string;
  name: string;
  programId: string;
  programName: string; // denormalized: reply copy needs "Electrical Level 2", not an id
  timezone: string; // IANA, e.g. "America/Chicago"
  status: "active" | "inactive"; // inactive apprentices are refused at the gateway
}

// ── The draft under construction (embedded in Conversation) ──

// hours is null while the competency is known but the hours aren't yet —
// the state machine sees null and asks for them.
export interface LineItem {
  competencyId: string;
  hours: number | null;
}

// Merging is replace-by-competencyId only; removing a line item is deliberately
// inexpressible in v1 (cancel and restart instead).
export interface Draft {
  lineItems: LineItem[];
  workDate?: string; // ISO yyyy-mm-dd
}

// What the LLM may propose: competencyId is null when the user didn't name a
// target ("actually make it 6") — the state machine asks which item they meant.
export interface ProposedLineItem {
  competencyId: string | null;
  hours: number | null;
}

// ── The durable session: conversations/{apprenticeId}, one active per apprentice (§3) ──

export type HandlerName = "submit_ojt_hours";

export interface Conversation {
  apprenticeId: string;
  status: "gathering" | "confirming" | "submitted";
  activeHandler: HandlerName | null; // the engaged handler sets its own name;
  // interp.handler is consumed by the engine's registry dispatch, not decide()
  draft: Draft;
  draftRevision: number; // bumped on corrections; feeds the idempotency key
  // Epoch ms stamped at fresh-conversation creation; distinguishes submissions
  // across conversations (feeds the idempotency key). One clock feeds this:
  // the engine's, passed down through acquire().
  conversationEpoch: number;
  lastInboundAt: number; // epoch ms
  expiresAt: number; // lastInboundAt + 24h; Firestore TTL field
}
// Note: the per-conversation lease (§6) is deliberately NOT on this type.
// It is the session store's private concern — domain code must never see it,
// and freshConversation() must never be able to drop it.

// ── LLM output contract (enforced via tool-call schema, never parsed from prose) ──

export type Intent =
  | "provide_info" // user supplied data (possibly partial, possibly everything)
  | "correct_info" // user is amending the draft
  | "confirm" // YES / affirmative to a pending confirmation
  | "cancel"
  | "restart"
  | "help"
  | "unknown";

export interface Interpretation {
  intent: Intent;
  handler: HandlerName | null;
  slots: {
    lineItems?: ProposedLineItem[];
    workDate?: string; // model resolves "yesterday" → ISO using injected today+tz
  };
}

// ── Validator output: the LLM's proposal with anything unreal dropped ──

// Dropping is silent by design (invariant 4): the state machine re-asks for
// whatever is still missing rather than surfacing "that date was invalid".
export interface ValidatedSlots {
  lineItems: ProposedLineItem[]; // invalid entries dropped
  workDate?: string; // dropped if invalid
}

// ── State machine output ──

export interface Outcome {
  next: Conversation;
  reply: string;
  sideEffect?: "submit"; // the only side effect in the system
}

// ── Audit log + dedupe + eval mining: conversations/{apprenticeId}/messages/{messageSid} (§3) ──

export interface MessageRecord {
  messageSid: string; // document id; outbound replies use `${inboundSid}:reply`
  direction: "inbound" | "outbound";
  body: string;
  receivedAt: number;
  interpretation?: Interpretation; // inbound only; the LLM's raw JSON
  source?: "llm" | "menu"; // inbound only; menu-mode rows are excluded from eval mining
  llmLatencyMs?: number;
}

// ── The submission payload (§3 existing write path) ──

// Hours are non-null here by construction: only a complete, confirmed draft
// may become a Submission.
export interface Submission {
  apprenticeId: string;
  workDate: string;
  lineItems: Array<{ competencyId: string; hours: number }>;
  source: "sms";
  idempotencyKey: string;
}

// ── The five ports (stub-friendly by design; adapters implement, engine consumes) ──

export interface SessionStore {
  // Returns the conversation, creating a fresh one if none exists (`now` feeds
  // conversationEpoch). Returns null only when another worker holds the lease.
  acquire(apprenticeId: string, now: number): Promise<Conversation | null>;
  // Persists the conversation plus this turn's records (inbound + outbound).
  save(convo: Conversation, messages: MessageRecord[]): Promise<void>;
  release(apprenticeId: string): Promise<void>;
  // The most recent `limit` records, oldest first — the interpreter's
  // short-term memory (§5.5). The engine reads these and hands them over: the
  // interpreter does no reads of its own, which is what keeps it stateless.
  recentMessages(apprenticeId: string, limit: number): Promise<MessageRecord[]>;
}

// Everything the prompt needs, assembled by the engine and handed over whole:
// the interpreter does no reads of its own and reads no clock of its own (§5.5).
// That is what keeps it stateless, and what keeps one clock feeding the whole
// turn — the model resolves "yesterday" against the same `now` validateSlots
// later checks the answer against.
export interface InterpretContext {
  state: Conversation;
  apprentice: Apprentice;
  competencies: Competency[]; // the closed set the model may name
  turns: MessageRecord[]; // the last few records, oldest first: short-term memory
  now: number; // epoch ms; the engine's clock
}

export interface Interpreter {
  interpret(body: string, context: InterpretContext): Promise<Interpretation>;
  // throws InterpreterUnavailable on timeout/outage → caller falls back to menu mode
}

export interface Responder {
  send(phoneE164: string, body: string): Promise<void>;
}

export interface SubmissionsClient {
  write(submission: Submission): Promise<void>; // duplicate idempotencyKey = no-op
}

export interface ApprenticeRepo {
  byPhone(phoneE164: string): Promise<Apprentice | null>;
  byId(id: string): Promise<Apprentice>;
  // Mirrors programs/{id}/competencies. MUST return a stable, deterministic
  // order across calls: menu numbering and menu-mode digit parsing both map
  // positions to competencies, on different turns from different fetches.
  competencies(programId: string): Promise<Competency[]>;
}

export class InterpreterUnavailable extends Error {
  override name = "InterpreterUnavailable";
  constructor(message = "interpreter unavailable") {
    super(message);
  }
}

// ── Helpers ──

export const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

export type MissingSlot = "hours" | "competency" | "workDate";

// Invariant 6: every submission write carries this key, so retries never double-submit.
export function idempotencyKey(convo: Conversation): string {
  return `${convo.apprenticeId}:${convo.conversationEpoch}:${convo.draftRevision}`;
}

// Engine step 6: Draft → Submission. A narrowing, not a spread — Draft permits
// hours: null and an absent workDate, Submission permits neither. R4/R5
// guarantee the draft is complete before a submit ever fires; this is where
// that guarantee stops being a convention and starts being enforced.
export function toSubmission(apprenticeId: string, convo: Conversation): Submission {
  const { lineItems, workDate } = convo.draft;
  if (workDate === undefined || lineItems.length === 0) {
    throw new Error(`incomplete draft cannot be submitted: ${idempotencyKey(convo)}`);
  }
  return {
    apprenticeId,
    workDate,
    lineItems: lineItems.map((item) => {
      if (item.hours === null) {
        throw new Error(`line item without hours cannot be submitted: ${item.competencyId}`);
      }
      return { competencyId: item.competencyId, hours: item.hours };
    }),
    source: "sms",
    idempotencyKey: idempotencyKey(convo),
  };
}

export function freshConversation(apprenticeId: string, now: number): Conversation {
  return {
    apprenticeId,
    status: "gathering",
    activeHandler: null,
    draft: { lineItems: [] },
    draftRevision: 0,
    conversationEpoch: now,
    lastInboundAt: now,
    expiresAt: now + SESSION_TTL_MS,
  };
}

// Every inbound message extends the session's life (engine step 2).
export function touch(convo: Conversation, now: number): Conversation {
  return { ...convo, lastInboundAt: now, expiresAt: now + SESSION_TTL_MS };
}

// R9: an expired conversation is treated as fresh before decide() ever sees it.
export function freshIfExpired(convo: Conversation, now: number): Conversation {
  return now >= convo.expiresAt ? freshConversation(convo.apprenticeId, now) : convo;
}
