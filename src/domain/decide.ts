// The state machine (tech-spec §5.3): one pure function owning every flow
// decision and every reply in the system — one visibly ordered branch per
// rule R1–R10. Reply copy lives at the bottom of this file, never in adapters.
// R9 (session expiry) is NOT here: freshIfExpired runs in the engine (step 2)
// before decide() ever sees the conversation.

import type {
  Competency,
  Conversation,
  Draft,
  Interpretation,
  MissingSlot,
  Outcome,
  ValidatedSlots,
} from "./types.js";
import { freshConversation } from "./types.js";
import { applySlots, missingSlots, untargetedIsAmbiguous } from "./validate.js";

export function decide(
  convo: Conversation,
  interp: Interpretation,
  slots: ValidatedSlots,
  competencies: Competency[],
  now: number,
): Outcome {
  const { intent } = interp;

  // R1: cancel/restart from anywhere wipes the draft and starts over. After a
  // submission the copy must not imply anything was cancelled — the write
  // already happened and stands.
  if (intent === "cancel" || intent === "restart") {
    const reply = convo.status === "submitted" ? NOTHING_TO_CANCEL : CANCELLED;
    return { next: freshConversation(convo.apprenticeId, now), reply };
  }

  // R2: help never changes state — contextual guidance for wherever the user is.
  if (intent === "help") {
    return { next: convo, reply: helpFor(convo.status, competencies) };
  }

  // R8: any message after submitted starts fresh — including a double-texted
  // YES, which lands here instead of R5 and produces no side effect.
  if (convo.status === "submitted") {
    return { next: freshConversation(convo.apprenticeId, now), reply: ALREADY_SUBMITTED };
  }

  // R10: an untargeted correction that applySlots will skip is ambiguous —
  // merge everything else that arrived with it (a workDate, targeted items),
  // then ask which item was meant. This predicate is the inverse of applySlots'
  // own second-pass guard — they must be changed together or a correction
  // vanishes with no question asked.
  if (untargetedIsAmbiguous(convo.draft, slots)) {
    const draft = applySlots(convo.draft, slots);
    // In confirming, any content merge invalidates the shown confirmation —
    // bump the revision so a later YES submits under a fresh idempotency key.
    const draftRevision = convo.draftRevision + (convo.status === "confirming" ? 1 : 0);
    return {
      next: engage({ ...convo, draft, draftRevision }),
      reply: askWhich(draft, competencies),
    };
  }

  if (convo.status === "confirming") {
    // R5: only an explicit confirm in confirming triggers the write —
    // the compliance guarantee (invariant 5). Slots arriving alongside the
    // confirm are deliberately ignored: what is written is byte-for-byte what
    // the last confirmation displayed and the user affirmed, never data that
    // rode in with the YES.
    if (intent === "confirm") {
      // Defensive guard, unreachable via the R4 gate: never submit an
      // incomplete draft — fall back to gathering and ask instead.
      const missing = missingSlots(convo.draft);
      if (missing.length > 0) {
        return {
          next: { ...convo, status: "gathering" },
          reply: askFor(missing[0], convo.draft, competencies),
        };
      }
      return { next: { ...convo, status: "submitted" }, reply: SUBMITTED, sideEffect: "submit" };
    }
    // R6: a correction merges and bumps the revision (fresh idempotency key);
    // if it left a slot missing, return to gathering and ask for it. When the
    // validator dropped everything the user proposed (e.g. "make it 20 hours"),
    // this re-renders an unchanged confirmation — acceptable because YES always
    // attaches to what is displayed, so the user can never affirm data they
    // didn't see (invariant 4's drop-and-re-ask, degraded to drop-and-re-show).
    if (intent === "correct_info") {
      const draft = applySlots(convo.draft, slots);
      const next = { ...convo, draft, draftRevision: convo.draftRevision + 1 };
      const missing = missingSlots(draft);
      if (missing.length > 0) {
        return { next: { ...next, status: "gathering" as const }, reply: askFor(missing[0], draft, competencies) };
      }
      return { next, reply: renderConfirmation(draft, competencies) };
    }
    // R7: anything else — the pending confirmation stands.
    return { next: convo, reply: REPROMPT };
  }

  // gathering — corrections merge here too; people amend mid-gathering.
  if (intent === "provide_info" || intent === "correct_info") {
    const draft = applySlots(convo.draft, slots);
    const next = engage({ ...convo, draft });
    const missing = missingSlots(draft);
    // R3: slots still missing → ask the highest-priority one.
    if (missing.length > 0) {
      return { next, reply: askFor(missing[0], draft, competencies) };
    }
    // R4: nothing missing → confirm. (Greeting personalization — "Hi Marcus…"
    // — is layered on by the engine/interpreter, not the state machine.)
    return { next: { ...next, status: "confirming" }, reply: renderConfirmation(draft, competencies) };
  }

  // Default: confirm/unknown in gathering — merge nothing, re-ask what's
  // missing. A premature YES lands here and never submits.
  const missing = missingSlots(convo.draft);
  if (missing.length > 0) {
    return { next: engage(convo), reply: askFor(missing[0], convo.draft, competencies) };
  }
  // A complete draft in gathering shouldn't happen — recover via the R4 path.
  return { next: { ...engage(convo), status: "confirming" }, reply: renderConfirmation(convo.draft, competencies) };
}

// Any branch that merges slots or asks a question engages the handler.
// v1 has a single handler; the registry (src/handlers/) generalizes this.
function engage(convo: Conversation): Conversation {
  return convo.activeHandler === null ? { ...convo, activeHandler: "submit_ojt_hours" } : convo;
}

// ── Reply copy — kept here beside the machine, in one place ──

const CANCELLED = "Okay, starting over. Text me your hours whenever you're ready.";
const NOTHING_TO_CANCEL =
  "Nothing to cancel — your last entry was already submitted ✓. Text me new hours any time.";
const ALREADY_SUBMITTED =
  "That entry was already submitted ✓ — starting a new one. What hours would you like to log?";
const SUBMITTED = "✓ Submitted for approval. Your supervisor will be notified.";
const REPROMPT = "Reply YES to submit, or tell me what to change.";

function askFor(slot: MissingSlot, draft: Draft, competencies: Competency[]): string {
  switch (slot) {
    case "hours": {
      const pending = draft.lineItems.find((item) => item.hours === null);
      return `${pending ? nameOf(pending.competencyId, competencies) : "That competency"} — how many hours?`;
    }
    case "competency":
      return `Which competency? ${menu(competencies)}`;
    case "workDate":
      return "What date is this for?";
  }
}

function nameOf(id: string, competencies: Competency[]): string {
  return competencies.find((c) => c.id === id)?.name ?? id;
}

function menu(competencies: Competency[]): string {
  return competencies.map((c, i) => `${i + 1}) ${c.name}`).join(" ");
}

function renderConfirmation(draft: Draft, competencies: Competency[]): string {
  const items =
    draft.lineItems.length === 1
      ? `${draft.lineItems[0].hours} hours, ${nameOf(draft.lineItems[0].competencyId, competencies)}`
      : draft.lineItems
          .map((item) => `${item.hours} hours ${nameOf(item.competencyId, competencies)}`)
          .join(" + ");
  return `Confirm: ${items}, ${humanDate(draft.workDate ?? "")}. Reply YES to submit.`;
}

// R10's disambiguation question, listing the draft's items by name. In menu-mode
// fallback a digit answers this via the main menu's numbering (engine concern).
function askWhich(draft: Draft, competencies: Competency[]): string {
  const names = draft.lineItems.map((item) => nameOf(item.competencyId, competencies));
  return `Which competency do you mean — ${names.join(" or ")}?`;
}

function helpFor(status: Conversation["status"], competencies: Competency[]): string {
  switch (status) {
    case "gathering":
      return `I log your OJT hours — tell me the competency, hours, and date (e.g. "8 hours panel wiring yesterday"). ${menu(competencies)}`;
    case "confirming":
      return "You have an entry waiting. Reply YES to submit it, tell me what to change, or say cancel to start over.";
    case "submitted":
      return "Your last entry is already submitted ✓. Text me new hours any time to log more.";
  }
}

// Pure and deterministic: the ISO date is pinned to a UTC instant and rendered
// in UTC, so the output never depends on the host machine's timezone or clock.
function humanDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", {
    timeZone: "UTC",
    weekday: "long",
    month: "long",
    day: "numeric",
  });
}
