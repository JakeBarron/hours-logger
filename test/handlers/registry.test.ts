// The registry is load-bearing twice: the engine dispatches through it, and the
// LLM tool schema derives its handler enum from it. Adding a handler must touch
// nothing but src/handlers/ (AGENTS.md "Keep in sync").

import { describe, expect, test } from "vitest";
import { handlerNames, handlers, resolveHandler } from "../../src/handlers/registry.js";
import { COMPETENCIES, NOW, base, confirming, gathering, intent } from "../domain/builders.js";
import { decide } from "../../src/domain/decide.js";

describe("handlerNames", () => {
  test("lists every registered handler — the tool schema's enum derives from this", () => {
    expect(handlerNames).toEqual(["submit_ojt_hours"]);
  });

  test("is derived from the registry, not hand-maintained alongside it", () => {
    expect(handlerNames).toEqual(Object.keys(handlers));
  });
});

describe("resolveHandler", () => {
  test("routes on the interpretation's handler for a fresh conversation", () => {
    expect(resolveHandler(base(), intent("provide_info")).name).toBe("submit_ojt_hours");
  });

  test("keeps an engaged conversation with its own handler", () => {
    // A mid-flow message the model couldn't attribute (handler: null) must not
    // silently switch handlers and strand the draft.
    const unattributed = { ...intent("provide_info"), handler: null };

    const resolved = resolveHandler(confirming({ lineItems: [] }), unattributed);

    expect(resolved.name).toBe("submit_ojt_hours");
  });

  test("still resolves when neither the conversation nor the model names one", () => {
    // "help" on a brand-new conversation names no handler, but still needs a
    // decide() to produce contextual copy.
    const resolved = resolveHandler(base(), { intent: "help", handler: null, slots: {} });

    expect(resolved.name).toBe("submit_ojt_hours");
  });

  test("the resolved handler decides exactly as the domain state machine does", () => {
    const convo = gathering();
    const interp = intent("help");

    const viaRegistry = resolveHandler(convo, interp).decide(
      convo,
      interp,
      { lineItems: [] },
      COMPETENCIES,
      NOW,
    );

    // The handler binds decide(); it must not wrap, filter, or reinterpret it.
    expect(viaRegistry).toEqual(decide(convo, interp, { lineItems: [] }, COMPETENCIES, NOW));
  });
});
