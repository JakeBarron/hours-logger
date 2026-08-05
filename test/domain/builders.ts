// Test builders for the state machine suite — each returns fresh objects so
// tests can't contaminate each other, and each test stays ~3 lines.
// The COMPETENCIES fixture IS the README's demo program (Electrical Level 2),
// so the suite's assertions and the README transcript tell one story.

import type {
  Competency,
  Conversation,
  Draft,
  Intent,
  Interpretation,
  ValidatedSlots,
} from "../../src/domain/types.js";
import { freshConversation } from "../../src/domain/types.js";

// Monday 2026-07-27, 15:00Z — so the README conversation's "yesterday"
// resolves to Sunday, July 26.
export const NOW = Date.UTC(2026, 6, 27, 15, 0, 0);

export const COMPETENCIES: Competency[] = [
  { id: "conduit-bending", name: "Conduit bending", aliases: ["conduit"], requiredHours: 200 },
  { id: "panel-wiring", name: "Panel wiring", aliases: ["panel"], requiredHours: 300 },
  { id: "lockout-tagout", name: "Lockout/tagout", aliases: ["loto"], requiredHours: 100 },
];

// ── Conversations ──

export const base = (): Conversation => freshConversation("marcus", NOW);

// No draft → a brand-new conversation (activeHandler still null).
// With a draft → mid-conversation, so the handler is already engaged.
export const gathering = (draft?: Draft): Conversation =>
  draft === undefined ? base() : { ...base(), draft, activeHandler: "submit_ojt_hours" };

export const confirming = (draft: Draft): Conversation => ({
  ...base(),
  status: "confirming",
  draft,
  activeHandler: "submit_ojt_hours",
});

export const submitted = (): Conversation => ({
  ...base(),
  status: "submitted",
  activeHandler: "submit_ojt_hours",
  draft: { lineItems: [{ competencyId: "panel-wiring", hours: 8 }], workDate: "2026-07-26" },
});

// ── Interpretations ──

export const intent = (name: Intent, slots: Interpretation["slots"] = {}): Interpretation => ({
  intent: name,
  handler: "submit_ojt_hours",
  slots,
});

export const provideInfo = (slots: Interpretation["slots"]): Interpretation =>
  intent("provide_info", slots);

export const correctInfo = (slots: Interpretation["slots"]): Interpretation =>
  intent("correct_info", slots);

export const confirm = (): Interpretation => intent("confirm");

// Tests build already-valid proposals, so "validation" here is just widening
// interp.slots to the ValidatedSlots shape (lineItems always present).
export const validated = (slots: Interpretation["slots"]): ValidatedSlots =>
  slots.workDate === undefined
    ? { lineItems: slots.lineItems ?? [] }
    : { lineItems: slots.lineItems ?? [], workDate: slots.workDate };
