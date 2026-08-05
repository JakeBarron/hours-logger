// The fallback when the interpreter is unavailable (§5.2 step 3). Pure keyword
// and numeric parsing: it never guesses. Its output is an ordinary
// Interpretation, because decide() is downstream of both this and the model and
// must not be able to tell them apart.
//
// What menu mode deliberately cannot express: an untargeted correction
// ("actually make it 6", competencyId: null). Every line item it proposes names
// a competency, so rule R10 is unreachable from menu input.

import type {
  Competency,
  Conversation,
  Intent,
  Interpretation,
  ProposedLineItem,
} from "../domain/types.js";
import { DEFAULT_HANDLER } from "../handlers/registry.js";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function menuModeInterpret(
  body: string,
  convo: Conversation,
  competencies: Competency[],
): Interpretation {
  const text = body.trim();
  const keyword = text.toUpperCase();
  const say = (intent: Intent, slots: Interpretation["slots"] = {}): Interpretation => ({
    intent,
    handler: convo.activeHandler ?? DEFAULT_HANDLER,
    slots,
  });
  // R7 drops provide_info data while confirming, so data arriving in that state
  // has to be a correction or the user's message is silently discarded.
  const data = (slots: Interpretation["slots"]): Interpretation =>
    say(convo.status === "confirming" ? "correct_info" : "provide_info", slots);

  if (keyword === "YES" || keyword === "Y") return say("confirm");
  if (keyword === "NO" || keyword === "CANCEL" || keyword === "STOP") return say("cancel");
  if (keyword === "HELP") return say("help");

  // Relative dates ("yesterday") are the model's job — menu mode takes ISO only.
  if (ISO_DATE.test(text)) return data({ workDate: text });

  const item = numericSlot(text, convo, competencies);
  return item ? data({ lineItems: [item] }) : say("unknown");
}

// The same digit means different things on different turns: hours if the draft
// is waiting for hours, otherwise a position in the menu decide() rendered.
function numericSlot(
  text: string,
  convo: Conversation,
  competencies: Competency[],
): ProposedLineItem | null {
  const value = Number(text);
  // Number("") is 0 — an empty body must not read as a menu position.
  if (text === "" || !Number.isFinite(value)) return null;

  const pending = convo.draft.lineItems.find((item) => item.hours === null);
  if (pending) return { competencyId: pending.competencyId, hours: value };

  // Menu positions are 1-based and whole; out of range is not understood rather
  // than clamped, so a typo never logs the wrong competency.
  if (!Number.isInteger(value)) return null;
  const competency = competencies[value - 1];
  return competency ? { competencyId: competency.id, hours: null } : null;
}
