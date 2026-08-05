// What a handler is: a name plus a decide(). Nothing else — a handler that
// needed I/O or its own state would put conversation logic outside the pure
// core, which is the one thing this architecture is arranged to prevent.

import type {
  Competency,
  Conversation,
  HandlerName,
  Interpretation,
  Outcome,
  ValidatedSlots,
} from "../domain/types.js";

export interface HandlerDefinition {
  name: HandlerName;
  decide(
    convo: Conversation,
    interp: Interpretation,
    slots: ValidatedSlots,
    competencies: Competency[],
    now: number,
  ): Outcome;
}
