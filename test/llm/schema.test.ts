// The tool schema IS the Interpretation contract expressed as a tool
// definition. Forced tool choice plus this schema is what keeps the model
// producing data instead of prose — the model never gets to write a reply.

import { describe, expect, test } from "vitest";
import { INTENTS, buildInterpretTool } from "../../src/adapters/llm/schema.js";
import { handlerNames } from "../../src/handlers/registry.js";

const tool = buildInterpretTool();
const props = tool.function.parameters.properties;

test("the tool is named for what it does, not for the model", () => {
  expect(tool.function.name).toBe("interpret");
});

test("is a function tool — OpenRouter speaks the OpenAI tool shape", () => {
  expect(tool.type).toBe("function");
});

describe("intent", () => {
  test("enumerates every intent the state machine knows", () => {
    // decide() switches on these; an intent the schema allows but decide()
    // has never heard of would fall through to R7's re-prompt.
    expect(props.intent.enum).toEqual([
      "provide_info",
      "correct_info",
      "confirm",
      "cancel",
      "restart",
      "help",
      "unknown",
    ]);
  });

  test("the runtime list is the one the schema publishes", () => {
    expect(props.intent.enum).toEqual([...INTENTS]);
  });
});

describe("handler", () => {
  test("derives its enum from the registry rather than restating it", () => {
    // A hardcoded list that drifted would let the model name a handler the
    // engine cannot dispatch.
    expect(props.handler.enum).toEqual([...handlerNames, null]);
  });

  test("permits null — the model may decline to attribute a message", () => {
    expect(props.handler.enum).toContain(null);
  });
});

describe("slots", () => {
  test("a line item may name no competency — that is R10's whole trigger", () => {
    const item = props.slots.properties.lineItems.items;

    // "actually make it 6" must arrive as competencyId: null, never as a
    // guessed id, or the wrong line of a compliance draft is rewritten.
    expect(item.properties.competencyId.type).toContain("null");
  });

  test("a line item may name a competency with no hours yet", () => {
    const item = props.slots.properties.lineItems.items;

    expect(item.properties.hours.type).toContain("null");
  });

  test("both line-item fields are required, so absence is expressed as null", () => {
    const item = props.slots.properties.lineItems.items;

    expect(item.required).toEqual(["competencyId", "hours"]);
  });
});

describe("descriptions carry the prompt-engineering weight", () => {
  test("workDate says which format, and who resolves relative dates", () => {
    const description = props.slots.properties.workDate.description ?? "";

    expect(description).toMatch(/yyyy-mm-dd/);
    expect(description).toMatch(/yesterday/i);
  });

  test("competencyId spells out the null-not-a-guess rule", () => {
    const item = props.slots.properties.lineItems.items;

    expect(item.properties.competencyId.description ?? "").toMatch(/null/i);
  });

  test("correct_info records the rule R7 depends on", () => {
    // A data-bearing message while confirming must not be provide_info —
    // R7 drops that data by design (.claude/agents/llm.md).
    expect(props.intent.description ?? "").toMatch(/confirming/i);
  });
});
