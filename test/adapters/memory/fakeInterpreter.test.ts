// The fake interpreter replaces the LLM in engine tests. It is deliberately
// strict: an unscripted body throws rather than returning a default, so a test
// can never pass on input nobody meant to exercise.

import { expect, test } from "vitest";
import type { Conversation, InterpretContext } from "../../../src/domain/types.js";
import { InterpreterUnavailable } from "../../../src/domain/types.js";
import {
  FakeInterpreter,
  UnavailableInterpreter,
} from "../../../src/adapters/memory/fakeInterpreter.js";
import { ELECTRICAL_L2, MARCUS } from "../../../src/config/demo.js";
import { freshConversation } from "../../../src/domain/types.js";

const NOW = Date.UTC(2026, 6, 27, 15, 0, 0);
const convo = () => freshConversation("marcus", NOW);

const ctx = (state: Conversation): InterpretContext => ({
  state,
  apprentice: MARCUS,
  competencies: ELECTRICAL_L2,
  turns: [],
  now: NOW,
});

const PANEL_WIRING = {
  intent: "provide_info" as const,
  handler: "submit_ojt_hours" as const,
  slots: { lineItems: [{ competencyId: "panel-wiring", hours: 8 }] },
};

test("returns the canned interpretation for a scripted body", async () => {
  const interpreter = new FakeInterpreter({ "8 hours panel wiring": PANEL_WIRING });

  expect(await interpreter.interpret("8 hours panel wiring", ctx(convo()))).toEqual(
    PANEL_WIRING,
  );
});

test("records each call so tests can assert what context the engine handed over", async () => {
  const interpreter = new FakeInterpreter({ "8 hours panel wiring": PANEL_WIRING });
  const state = convo();

  await interpreter.interpret("8 hours panel wiring", ctx(state));

  expect(interpreter.calls).toEqual([{ body: "8 hours panel wiring", context: ctx(state) }]);
});

test("throws on an unscripted body instead of guessing", async () => {
  const interpreter = new FakeInterpreter({});

  await expect(interpreter.interpret("something nobody scripted", ctx(convo()))).rejects
    .toThrow(/something nobody scripted/);
});

test("UnavailableInterpreter throws InterpreterUnavailable — the menu-mode fallback trigger", async () => {
  const interpreter = new UnavailableInterpreter();

  await expect(interpreter.interpret("anything", ctx(convo()))).rejects.toBeInstanceOf(
    InterpreterUnavailable,
  );
});
