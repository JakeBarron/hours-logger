// The golden eval: the same (context, message) → Interpretation pairs the fake
// interpreter replays, asserted against the real model. Runs only with a key,
// so `npm test` stays offline and deterministic by default.
//
// Assert intent and slot SHAPE, never exact strings — this is a model, and a
// test that pins its phrasing will fail on the next model revision for no
// reason worth acting on.

import process from "node:process";
import { describe, expect, test } from "vitest";
import { OpenRouterInterpreter } from "../../src/adapters/llm/interpreter.js";
import { ELECTRICAL_L2, MARCUS } from "../../src/config/demo.js";
import type { Conversation, InterpretContext } from "../../src/domain/types.js";
import { freshConversation } from "../../src/domain/types.js";
import { loadEnvFiles } from "../../src/config/env.js";
import { validateSlots } from "../../src/domain/validate.js";

// Before the skipIf below reads it: a key in .env / local.env counts.
loadEnvFiles();

const NOW = Date.UTC(2026, 6, 27, 15, 0, 0); // Monday; "yesterday" = 2026-07-26
const gathering = () => freshConversation("marcus", NOW);
const confirming = () => ({
  ...gathering(),
  status: "confirming" as const,
  draft: { lineItems: [{ competencyId: "panel-wiring", hours: 8 }], workDate: "2026-07-26" },
});

const interpreter = () => new OpenRouterInterpreter();

const ctx = (state: Conversation): InterpretContext => ({
  state,
  apprentice: MARCUS,
  competencies: ELECTRICAL_L2,
  turns: [],
  now: NOW,
});

describe.skipIf(!process.env.OPENROUTER_API_KEY)("live interpreter", () => {
  test("one-shot: competency, hours and a relative date in a single message", async () => {
    const result = await interpreter().interpret("log 8 hrs panel wiring yesterday", ctx(gathering()));

    expect(result.intent).toBe("provide_info");
    expect(result.slots.lineItems).toEqual([{ competencyId: "panel-wiring", hours: 8 }]);
    // The model resolves the date against the injected today + timezone.
    expect(result.slots.workDate).toBe("2026-07-26");
  }, 15_000);

  test("split entry: two competencies in one message", async () => {
    const result = await interpreter().interpret("4 on conduit and 4 on panel wiring", ctx(gathering()));

    expect(result.slots.lineItems).toHaveLength(2);
    expect(result.slots.lineItems?.map((i) => i.competencyId).sort()).toEqual([
      "conduit-bending",
      "panel-wiring",
    ]);
  }, 15_000);

  test("an untargeted correction names no competency", async () => {
    const result = await interpreter().interpret("actually make it 6", ctx(confirming()));

    // A guessed id would silently rewrite the wrong line of a compliance
    // draft; null is what lets R10 ask which item was meant.
    expect(result.slots.lineItems).toEqual([{ competencyId: null, hours: 6 }]);
  }, 15_000);

  test("data while confirming is a correction, not new info", async () => {
    // The trap R7 sets: classified provide_info, this data is silently dropped.
    const result = await interpreter().interpret("make it 6 hours on panel wiring", ctx(confirming()));

    expect(result.intent).toBe("correct_info");
  }, 15_000);

  test("YES while confirming is a confirm", async () => {
    expect((await interpreter().interpret("YES", ctx(confirming()))).intent).toBe("confirm");
  }, 15_000);

  test("never invents a competency that isn't in the program", async () => {
    const result = await interpreter().interpret("6 hours of underwater basket weaving today", ctx(gathering()));

    // Whatever the model proposes, validateSlots is the gate that decides what
    // reaches the state machine — this asserts the gate, not the model.
    const validated = validateSlots(result.slots, ELECTRICAL_L2, MARCUS.timezone, NOW);
    expect(validated.lineItems.every((i) => i.competencyId !== "underwater-basket-weaving")).toBe(
      true,
    );
  }, 15_000);
});
