// Canned interpretations keyed by message body — what the model is expected to
// return for each input. FakeInterpreter replays these so engine tests are
// deterministic.
//
// This map is also the seed of the §9 golden dataset: the same (context,
// message) → Interpretation pairs are what test/llm/interpreter.live.test.ts
// will assert the real model produces.

import type { Interpretation } from "../../src/domain/types.js";

const provideInfo = (slots: Interpretation["slots"]): Interpretation => ({
  intent: "provide_info",
  handler: "submit_ojt_hours",
  slots,
});

export const INTERPRETATIONS: Record<string, Interpretation> = {
  // ── The README's five-turn conversation ──
  "I need to log my hours": provideInfo({}),
  "2": provideInfo({ lineItems: [{ competencyId: "panel-wiring", hours: null }] }),
  "8": provideInfo({ lineItems: [{ competencyId: "panel-wiring", hours: 8 }] }),
  // The model resolves relative dates against the injected today + timezone;
  // NOW in the test builders is Monday 2026-07-27, so "yesterday" is the 26th.
  yesterday: provideInfo({ workDate: "2026-07-26" }),
  YES: { intent: "confirm", handler: "submit_ojt_hours", slots: {} },

  // ── The paths the README says don't stay on the happy path ──
  "log 8 hrs panel wiring yesterday": provideInfo({
    lineItems: [{ competencyId: "panel-wiring", hours: 8 }],
    workDate: "2026-07-26",
  }),
  "4 on conduit and 4 on panel wiring": provideInfo({
    lineItems: [
      { competencyId: "conduit-bending", hours: 4 },
      { competencyId: "panel-wiring", hours: 4 },
    ],
  }),
  // Untargeted by design: the model must not guess which line item was meant
  // (.claude/agents/llm.md), which is what lets R10 ask.
  "actually make it 6": {
    intent: "correct_info",
    handler: "submit_ojt_hours",
    slots: { lineItems: [{ competencyId: null, hours: 6 }] },
  },
  // Data arriving while confirming is a correction, not new info — R7 would
  // otherwise drop it silently.
  "make it 6 on panel wiring": {
    intent: "correct_info",
    handler: "submit_ojt_hours",
    slots: { lineItems: [{ competencyId: "panel-wiring", hours: 6 }] },
  },
};
