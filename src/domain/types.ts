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
  timezone: string; // IANA, e.g. "America/Chicago"
}

// ── The draft under construction (embedded in Conversation) ──

// hours is null while the competency is known but the hours aren't yet —
// the state machine sees null and asks for them.
export interface LineItem {
  competencyId: string;
  hours: number | null;
}

export interface Draft {
  lineItems: LineItem[];
  workDate?: string; // ISO yyyy-mm-dd
}

// ── The durable session: conversations/{apprenticeId}, one active per apprentice (§3) ──

export interface Conversation {
  apprenticeId: string;
  status: "gathering" | "confirming" | "submitted";
  activeHandler: string | null; // "submit_ojt_hours" | null
  draft: Draft;
  draftRevision: number; // bumped on corrections; feeds the idempotency key
  // Epoch ms stamped at fresh-conversation creation; distinguishes submissions
  // across conversations (feeds the idempotency key).
  conversationEpoch: number;
  lastInboundAt: number; // epoch ms
  expiresAt: number; // lastInboundAt + 24h; Firestore TTL field
  lock?: { leaseUntil: number }; // per-conversation lease
}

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
  handler: "submit_ojt_hours" | null;
  slots: {
    lineItems?: LineItem[];
    workDate?: string; // model resolves "yesterday" → ISO using injected today+tz
  };
}

// ── Validator output: the LLM's proposal with anything unreal dropped ──

export interface ValidatedSlots {
  lineItems: LineItem[]; // invalid entries dropped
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
  direction: "inbound" | "outbound";
  body: string;
  receivedAt: number;
  interpretation?: Interpretation; // inbound only; the LLM's raw JSON
  llmLatencyMs?: number;
}

// ── The five ports (stub-friendly by design; adapters implement, engine consumes) ──

export interface SessionStore {
  acquire(apprenticeId: string): Promise<Conversation | null>; // null = lease held
  save(convo: Conversation, msg: MessageRecord): Promise<void>;
  release(apprenticeId: string): Promise<void>;
}

export interface Interpreter {
  interpret(body: string, state: Conversation, appr: Apprentice): Promise<Interpretation>;
  // throws InterpreterUnavailable on timeout/outage → caller falls back to menu mode
}

export interface Responder {
  send(phoneE164: string, body: string): Promise<void>;
}

export interface SubmissionsClient {
  write(c: Conversation, key: string): Promise<void>;
}

export interface ApprenticeRepo {
  byPhone(phoneE164: string): Promise<Apprentice | null>;
  byId(id: string): Promise<Apprentice>;
  competencies(programId: string): Promise<Competency[]>; // mirrors programs/{id}/competencies
}

export class InterpreterUnavailable extends Error {
  override name = "InterpreterUnavailable";
}

// ── Helpers ──

export const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

// Invariant 6: every submission write carries this key, so retries never double-submit.
export function idempotencyKey(convo: Conversation): string {
  return `${convo.apprenticeId}:${convo.conversationEpoch}:${convo.draftRevision}`;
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
