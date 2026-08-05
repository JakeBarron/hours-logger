// Tests for the slot validators (tech-spec §5.4) — written before the implementation.
// Domain purity means no mocks and no clock reads: `now` is a fixed constant.
import { describe, expect, it } from "vitest";
import type { Competency, Draft, Interpretation, MissingSlot } from "../../src/domain/types.js";
import { applySlots, missingSlots, validateSlots } from "../../src/domain/validate.js";

// A fixed instant, 2026-08-04T15:00:00Z — so "today" by UTC-day comparison is 2026-08-04.
const NOW = Date.UTC(2026, 7, 4, 15, 0, 0);
const TZ = "America/Chicago";

const COMPETENCIES: Competency[] = [
  { id: "wiring", name: "Wiring & Conduit", aliases: ["conduit"], requiredHours: 200 },
  { id: "safety", name: "Jobsite Safety", aliases: [], requiredHours: 100 },
];

const validate = (slots: Interpretation["slots"]) =>
  validateSlots(slots, COMPETENCIES, TZ, NOW);

describe("validateSlots", () => {
  it("keeps known competency ids and drops unknown ones", () => {
    const out = validate({
      lineItems: [
        { competencyId: "wiring", hours: 8 },
        { competencyId: "welding", hours: 8 },
      ],
    });
    expect(out.lineItems).toEqual([{ competencyId: "wiring", hours: 8 }]);
  });

  it("passes a null competencyId through — untargeted correction, decide() disambiguates", () => {
    const out = validate({ lineItems: [{ competencyId: null, hours: 6 }] });
    expect(out.lineItems).toEqual([{ competencyId: null, hours: 6 }]);
  });

  it.each([
    { hours: 0, kept: null },
    { hours: -2, kept: null },
    { hours: 16.5, kept: null },
    { hours: 0.1, kept: null }, // rounds to 0 — the sharpest edge of round-then-bound
    { hours: NaN, kept: null }, // menu-mode parsing could produce this in-process
    { hours: Infinity, kept: null },
    { hours: 16, kept: 16 },
    { hours: null, kept: null as number | null, keptItem: true }, // pending — machine asks
  ])("hours $hours → kept: $kept", ({ hours, kept, keptItem }) => {
    const out = validate({ lineItems: [{ competencyId: "wiring", hours }] });
    if (kept !== null || keptItem) {
      expect(out.lineItems).toEqual([{ competencyId: "wiring", hours: kept }]);
    } else {
      expect(out.lineItems).toEqual([]);
    }
  });

  it("does not mutate its input slots", () => {
    const slots = { lineItems: [{ competencyId: "wiring", hours: 7.13 }] };
    validate(slots);
    expect(slots).toEqual({ lineItems: [{ competencyId: "wiring", hours: 7.13 }] });
  });

  // Rounding happens BEFORE the bounds check: 16.1 rounds down into range and
  // survives, while 16.2 rounds up to 16.25 and is dropped (tested below).
  it.each([
    { hours: 7.13, rounded: 7.25 },
    { hours: 15.9, rounded: 16 },
    { hours: 16.1, rounded: 16 },
  ])("rounds $hours to quarter-hour $rounded, then bounds-checks", ({ hours, rounded }) => {
    const out = validate({ lineItems: [{ competencyId: "wiring", hours }] });
    expect(out.lineItems).toEqual([{ competencyId: "wiring", hours: rounded }]);
  });

  it("drops hours that round past the 16-hour cap", () => {
    const out = validate({ lineItems: [{ competencyId: "wiring", hours: 16.2 }] }); // → 16.25
    expect(out.lineItems).toEqual([]);
  });

  it.each([
    { workDate: "2026-08-04", kept: true, label: "today" },
    { workDate: "2026-07-21", kept: true, label: "14 days ago, lookback edge" },
    { workDate: "2026-07-20", kept: false, label: "15 days ago" },
    { workDate: "2026-08-05", kept: false, label: "tomorrow" },
    { workDate: "last tuesday", kept: false, label: "not ISO" },
    { workDate: "2026-02-30", kept: false, label: "impossible calendar date" },
  ])("workDate $workDate ($label) → kept: $kept", ({ workDate, kept }) => {
    const out = validate({ workDate });
    if (kept) expect(out.workDate).toBe(workDate);
    else expect("workDate" in out).toBe(false);
  });

  it("returns empty slots — with no workDate key — when the model proposed nothing", () => {
    const out = validate({});
    expect(out.lineItems).toEqual([]);
    expect("workDate" in out).toBe(false);
  });

  // 2026-08-05T01:00Z is still 8:00pm on Aug 4 in Chicago: "today" must follow
  // the apprentice's clock, not UTC — otherwise hours become loggable for a
  // date that hasn't happened locally, and the oldest legal local date gets
  // silently dropped into a re-ask loop.
  describe("timezone boundary (8pm Chicago = 1am next day UTC)", () => {
    const eveningUtcRollover = Date.UTC(2026, 7, 5, 1, 0, 0);
    const tzValidate = (workDate: string) =>
      validateSlots({ workDate }, COMPETENCIES, TZ, eveningUtcRollover);

    it.each([
      { workDate: "2026-08-05", kept: false, label: "UTC's today, but locally tomorrow" },
      { workDate: "2026-08-04", kept: true, label: "local today" },
      { workDate: "2026-07-21", kept: true, label: "14 days before local today" },
    ])("workDate $workDate ($label) → kept: $kept", ({ workDate, kept }) => {
      const out = tzValidate(workDate);
      if (kept) expect(out.workDate).toBe(workDate);
      else expect("workDate" in out).toBe(false);
    });
  });
});

describe("applySlots", () => {
  const draft: Draft = {
    lineItems: [{ competencyId: "wiring", hours: 8 }],
    workDate: "2026-08-03",
  };

  it("replaces the line item with a matching competencyId — that's how corrections work", () => {
    const next = applySlots(draft, { lineItems: [{ competencyId: "wiring", hours: 6 }] });
    expect(next.lineItems).toEqual([{ competencyId: "wiring", hours: 6 }]);
  });

  it("appends a line item with a new competencyId", () => {
    const next = applySlots(draft, { lineItems: [{ competencyId: "safety", hours: 2 }] });
    expect(next.lineItems).toEqual([
      { competencyId: "wiring", hours: 8 },
      { competencyId: "safety", hours: 2 },
    ]);
  });

  it("sets workDate from slots", () => {
    const next = applySlots(draft, { lineItems: [], workDate: "2026-08-04" });
    expect(next.workDate).toBe("2026-08-04");
  });

  it("keeps the draft's workDate when slots carry none", () => {
    const next = applySlots(draft, { lineItems: [] });
    expect(next.workDate).toBe("2026-08-03");
  });

  it("applies untargeted hours (null competencyId) when the draft has exactly one item", () => {
    const next = applySlots(draft, { lineItems: [{ competencyId: null, hours: 6 }] });
    expect(next.lineItems).toEqual([{ competencyId: "wiring", hours: 6 }]);
  });

  it("never lets an untargeted null-hours item erase known hours", () => {
    const next = applySlots(draft, { lineItems: [{ competencyId: null, hours: null }] });
    expect(next.lineItems).toEqual([{ competencyId: "wiring", hours: 8 }]);
  });

  it("never lets a TARGETED null-hours item erase known hours either", () => {
    const next = applySlots(draft, { lineItems: [{ competencyId: "wiring", hours: null }] });
    expect(next.lineItems).toEqual([{ competencyId: "wiring", hours: 8 }]);
  });

  it("adds a targeted null-hours item as pending when the competency is new", () => {
    const next = applySlots(draft, { lineItems: [{ competencyId: "safety", hours: null }] });
    expect(next.lineItems).toEqual([
      { competencyId: "wiring", hours: 8 },
      { competencyId: "safety", hours: null },
    ]);
  });

  it("last write wins when one proposal repeats a competencyId", () => {
    const next = applySlots(draft, {
      lineItems: [
        { competencyId: "wiring", hours: 4 },
        { competencyId: "wiring", hours: 6 },
      ],
    });
    expect(next.lineItems).toEqual([{ competencyId: "wiring", hours: 6 }]);
  });

  it("skips untargeted hours on a multi-item draft — ambiguous, decide() asks which (R10)", () => {
    const multi: Draft = {
      lineItems: [
        { competencyId: "wiring", hours: 8 },
        { competencyId: "safety", hours: 2 },
      ],
    };
    const next = applySlots(multi, { lineItems: [{ competencyId: null, hours: 6 }] });
    // Literal expectation, not `toEqual(multi.lineItems)` — an in-place mutation
    // of the input would make that comparison pass vacuously.
    expect(next.lineItems).toEqual([
      { competencyId: "wiring", hours: 8 },
      { competencyId: "safety", hours: 2 },
    ]);
  });

  it("never mutates the input draft", () => {
    const original: Draft = { lineItems: [{ competencyId: "wiring", hours: 8 }] };
    applySlots(original, {
      lineItems: [
        { competencyId: "wiring", hours: 6 },
        { competencyId: null, hours: 1 },
      ],
      workDate: "2026-08-04",
    });
    expect(original).toEqual({ lineItems: [{ competencyId: "wiring", hours: 8 }] });
  });
});

describe("missingSlots", () => {
  const cases: Array<{ label: string; draft: Draft; expected: MissingSlot[] }> = [
    { label: "empty draft", draft: { lineItems: [] }, expected: ["competency", "workDate"] },
    {
      label: "item pending hours, no date",
      draft: { lineItems: [{ competencyId: "wiring", hours: null }] },
      expected: ["hours", "workDate"],
    },
    {
      label: "item pending hours, date set",
      draft: { lineItems: [{ competencyId: "wiring", hours: null }], workDate: "2026-08-04" },
      expected: ["hours"],
    },
    {
      label: "complete items, no date",
      draft: { lineItems: [{ competencyId: "wiring", hours: 8 }] },
      expected: ["workDate"],
    },
    {
      label: "complete draft",
      draft: { lineItems: [{ competencyId: "wiring", hours: 8 }], workDate: "2026-08-04" },
      expected: [],
    },
  ];

  it.each(cases)("$label → $expected", ({ draft, expected }) => {
    expect(missingSlots(draft)).toEqual(expected);
  });
});
