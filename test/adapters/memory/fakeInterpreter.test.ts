// The fake interpreter replaces the LLM in engine tests. It is deliberately
// strict: an unscripted body throws rather than returning a default, so a test
// can never pass on input nobody meant to exercise.

import { expect, test } from "vitest";
import { InterpreterUnavailable } from "../../../src/domain/types.js";
import {
  FakeInterpreter,
  UnavailableInterpreter,
} from "../../../src/adapters/memory/fakeInterpreter.js";
import { MARCUS } from "../../../src/config/demo.js";
import { freshConversation } from "../../../src/domain/types.js";

const NOW = Date.UTC(2026, 6, 27, 15, 0, 0);
const convo = () => freshConversation("marcus", NOW);

const PANEL_WIRING = {
  intent: "provide_info" as const,
  handler: "submit_ojt_hours" as const,
  slots: { lineItems: [{ competencyId: "panel-wiring", hours: 8 }] },
};

test("returns the canned interpretation for a scripted body", async () => {
  const interpreter = new FakeInterpreter({ "8 hours panel wiring": PANEL_WIRING });

  expect(await interpreter.interpret("8 hours panel wiring", convo(), MARCUS, [])).toEqual(
    PANEL_WIRING,
  );
});

test("records each call so tests can assert what context the engine handed over", async () => {
  const interpreter = new FakeInterpreter({ "8 hours panel wiring": PANEL_WIRING });
  const state = convo();

  await interpreter.interpret("8 hours panel wiring", state, MARCUS, []);

  expect(interpreter.calls).toEqual([{ body: "8 hours panel wiring", state, turns: [] }]);
});

test("throws on an unscripted body instead of guessing", async () => {
  const interpreter = new FakeInterpreter({});

  await expect(interpreter.interpret("something nobody scripted", convo(), MARCUS, [])).rejects
    .toThrow(/something nobody scripted/);
});

test("UnavailableInterpreter throws InterpreterUnavailable — the menu-mode fallback trigger", async () => {
  const interpreter = new UnavailableInterpreter();

  await expect(interpreter.interpret("anything", convo(), MARCUS, [])).rejects.toBeInstanceOf(
    InterpreterUnavailable,
  );
});
