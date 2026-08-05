// Menu mode is what the system degrades to when the LLM is unavailable
// (tech-spec §5.2 step 3). It is pure numeric/keyword parsing — no model, no
// guessing — and it must produce the same Interpretation shape the model would,
// because decide() is downstream of both and cannot tell them apart.

import { describe, expect, test } from "vitest";
import { menuModeInterpret } from "../../src/engine/menuMode.js";
import { COMPETENCIES, base, confirming, gathering } from "../domain/builders.js";

const read = (body: string, convo = base()) => menuModeInterpret(body, convo, COMPETENCIES);

describe("keywords", () => {
  test("YES confirms", () => {
    expect(read("YES").intent).toBe("confirm");
  });

  test("accepts lowercase, stray whitespace, and a bare Y", () => {
    expect(read("  yes ").intent).toBe("confirm");
    expect(read("y").intent).toBe("confirm");
  });

  test("NO, CANCEL and STOP all cancel", () => {
    expect(read("NO").intent).toBe("cancel");
    expect(read("cancel").intent).toBe("cancel");
    expect(read("STOP").intent).toBe("cancel");
  });

  test("HELP asks for help", () => {
    expect(read("help").intent).toBe("help");
  });
});

describe("digits", () => {
  test("a digit picks a competency by its menu position", () => {
    // decide()'s menu renders "1) Conduit bending 2) Panel wiring ...", so 2
    // must mean the second competency in the same order the repo returned.
    expect(read("2").slots.lineItems).toEqual([{ competencyId: "panel-wiring", hours: null }]);
  });

  test("a digit outside the menu is not understood rather than clamped", () => {
    expect(read("9").intent).toBe("unknown");
    expect(read("0").intent).toBe("unknown");
  });

  test("a number answers the hours question when a line item is waiting for hours", () => {
    const convo = gathering({ lineItems: [{ competencyId: "panel-wiring", hours: null }] });

    // The same "8" means a menu position on one turn and hours on the next;
    // what is missing from the draft decides which.
    expect(read("8", convo).slots.lineItems).toEqual([
      { competencyId: "panel-wiring", hours: 8 },
    ]);
  });

  test("accepts a fractional number of hours", () => {
    const convo = gathering({ lineItems: [{ competencyId: "panel-wiring", hours: null }] });

    expect(read("7.5", convo).slots.lineItems).toEqual([
      { competencyId: "panel-wiring", hours: 7.5 },
    ]);
  });

  test("never proposes an untargeted line item", () => {
    // A null competencyId is how the model expresses "actually make it 6".
    // Menu input cannot express that, so R10 is unreachable from menu mode.
    const convo = gathering({ lineItems: [{ competencyId: "panel-wiring", hours: 8 }] });

    for (const body of ["1", "6", "7.5"]) {
      const items = menuModeInterpret(body, convo, COMPETENCIES).slots.lineItems ?? [];
      expect(items.every((i) => i.competencyId !== null)).toBe(true);
    }
  });
});

describe("dates", () => {
  test("accepts an ISO date", () => {
    expect(read("2026-07-26").slots.workDate).toBe("2026-07-26");
  });

  test("does not try to parse relative dates — that is the model's job", () => {
    expect(read("yesterday").intent).toBe("unknown");
  });
});

describe("state sensitivity", () => {
  test("data arriving while confirming is a correction, not new info", () => {
    // R7 deliberately drops provide_info data in `confirming`. Classifying this
    // as provide_info would silently discard what the user just said — the same
    // trap the golden fixtures pin for the real interpreter.
    const convo = confirming({
      lineItems: [{ competencyId: "panel-wiring", hours: 8 }],
      workDate: "2026-07-26",
    });

    expect(menuModeInterpret("2026-07-25", convo, COMPETENCIES).intent).toBe("correct_info");
  });

  test("data arriving while gathering is new info", () => {
    expect(read("2").intent).toBe("provide_info");
  });

  test("YES stays a confirm regardless of state", () => {
    const convo = confirming({ lineItems: [{ competencyId: "panel-wiring", hours: 8 }] });

    expect(menuModeInterpret("YES", convo, COMPETENCIES).intent).toBe("confirm");
  });
});

describe("anything else", () => {
  test("free text is unknown — menu mode never guesses", () => {
    expect(read("log 8 hrs panel wiring yesterday").intent).toBe("unknown");
    expect(read("").intent).toBe("unknown");
  });

  test("names the handler so the registry can still dispatch", () => {
    // Menu-mode output goes through the same registry as model output.
    expect(read("2").handler).toBe("submit_ojt_hours");
    expect(read("garbage").handler).toBe("submit_ojt_hours");
  });
});
