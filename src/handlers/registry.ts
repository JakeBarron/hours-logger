// The handler registry. Load-bearing twice: the engine dispatches through
// resolveHandler, and the LLM tool schema derives its handler enum from
// handlerNames. Adding a handler means adding one entry here and one name to
// HandlerName — the engine never changes.

import type { Conversation, HandlerName, Interpretation } from "../domain/types.js";
import type { HandlerDefinition } from "./types.js";
import { submitOjtHours } from "./submitOjtHours.js";

export const handlers: Record<HandlerName, HandlerDefinition> = {
  submit_ojt_hours: submitOjtHours,
};

// Derived, never hand-maintained: the tool schema's enum reads from this, and a
// list that drifted from the registry would let the model name a handler that
// cannot be dispatched.
export const handlerNames = Object.keys(handlers) as HandlerName[];

// With one handler this is nearly degenerate — but it is the only place routing
// lives, which is what keeps the engine free of dispatch logic. Exported so
// menu mode names the same handler rather than hardcoding a second copy.
export const DEFAULT_HANDLER: HandlerName = "submit_ojt_hours";

export function resolveHandler(
  convo: Conversation,
  interp: Interpretation,
): HandlerDefinition {
  // An engaged conversation wins: a mid-flow message the model couldn't
  // attribute (handler: null) must not switch handlers and strand the draft.
  return handlers[convo.activeHandler ?? interp.handler ?? DEFAULT_HANDLER];
}
