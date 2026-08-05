// The one handler in v1: logging OJT hours. It binds the domain state machine
// and adds nothing — wrapping or filtering decide() here would move flow
// decisions out of the pure core.

import { decide } from "../domain/decide.js";
import type { HandlerDefinition } from "./types.js";

export const submitOjtHours: HandlerDefinition = {
  name: "submit_ojt_hours",
  decide,
};
