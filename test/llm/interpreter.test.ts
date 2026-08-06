// The interpreter is the only non-deterministic component, so these tests pin
// the deterministic parts around it: what we send, how we narrow what comes
// back, and which failures degrade to menu mode versus surfacing loudly.
//
// No network. The live model is exercised by interpreter.live.test.ts, which
// runs only when OPENROUTER_API_KEY is set.

import OpenAI from "openai";
import { describe, expect, test } from "vitest";
import {
  OpenRouterInterpreter,
  type ChatClient,
  toInterpretation,
} from "../../src/adapters/llm/interpreter.js";
import type { InterpretContext } from "../../src/domain/types.js";
import { InterpreterUnavailable, freshConversation } from "../../src/domain/types.js";
import { ELECTRICAL_L2, MARCUS } from "../../src/config/demo.js";

const NOW = Date.UTC(2026, 6, 27, 15, 0, 0);
const convo = () => freshConversation("marcus", NOW);

// The context the engine assembles; tests vary only what they care about.
const ctx = (over: Partial<InterpretContext> = {}): InterpretContext => ({
  state: convo(),
  apprentice: MARCUS,
  competencies: ELECTRICAL_L2,
  turns: [],
  now: NOW,
  ...over,
});

// ── toInterpretation: the defensive narrowing (llm.md invariant 3) ──

describe("toInterpretation", () => {
  test("passes a well-formed tool input through", () => {
    expect(
      toInterpretation({
        intent: "provide_info",
        handler: "submit_ojt_hours",
        slots: { lineItems: [{ competencyId: "panel-wiring", hours: 8 }], workDate: "2026-07-26" },
      }),
    ).toEqual({
      intent: "provide_info",
      handler: "submit_ojt_hours",
      slots: { lineItems: [{ competencyId: "panel-wiring", hours: 8 }], workDate: "2026-07-26" },
    });
  });

  test("an unrecognized intent becomes unknown rather than an exception", () => {
    // Malformed model output must never surface to the apprentice as an error.
    expect(toInterpretation({ intent: "have_a_nice_day" }).intent).toBe("unknown");
  });

  test("a handler the registry doesn't know becomes null", () => {
    expect(toInterpretation({ intent: "provide_info", handler: "order_pizza" }).handler).toBeNull();
  });

  test("drops line items that aren't shaped like line items", () => {
    const result = toInterpretation({
      intent: "provide_info",
      slots: { lineItems: [{ competencyId: "panel-wiring", hours: 8 }, "nonsense", null, {}] },
    });

    expect(result.slots.lineItems).toEqual([{ competencyId: "panel-wiring", hours: 8 }]);
  });

  test("keeps null hours and null competencyId — both are meaningful", () => {
    const result = toInterpretation({
      intent: "correct_info",
      slots: { lineItems: [{ competencyId: null, hours: 6 }, { competencyId: "x", hours: null }] },
    });

    expect(result.slots.lineItems).toEqual([
      { competencyId: null, hours: 6 },
      { competencyId: "x", hours: null },
    ]);
  });

  test("a null workDate is absence, not a value", () => {
    // The schema requires every field, so "no date" arrives as null; the
    // domain expresses the same thing by omitting the key.
    expect(toInterpretation({ intent: "provide_info", slots: { workDate: null } }).slots).not.toHaveProperty(
      "workDate",
    );
  });

  test("survives input that is not an object at all", () => {
    for (const junk of [null, undefined, "text", 42, []]) {
      expect(toInterpretation(junk).intent).toBe("unknown");
    }
  });
});

// ── The request: what the model is actually asked ──

/** Captures the request and returns a canned tool call. */
function capturingClient(input: unknown = { intent: "unknown", slots: {} }) {
  const calls: OpenAI.ChatCompletionCreateParamsNonStreaming[] = [];
  const client: ChatClient = {
    chat: {
      completions: {
        async create(params) {
          calls.push(params);
          return toolCallResponse(JSON.stringify(input));
        },
      },
    },
  };
  return { client, calls };
}

/** An OpenAI-shaped response carrying one call to `interpret`. */
function toolCallResponse(args: string): OpenAI.ChatCompletion {
  return {
    choices: [
      {
        message: {
          role: "assistant",
          content: null,
          tool_calls: [
            { id: "call_1", type: "function", function: { name: "interpret", arguments: args } },
          ],
        },
      },
    ],
  } as OpenAI.ChatCompletion;
}

describe("the request", () => {
  test("forces the interpret tool, so the model cannot answer in prose", async () => {
    const { client, calls } = capturingClient();

    await new OpenRouterInterpreter(client).interpret("8 hours", ctx());

    expect(calls[0].tool_choice).toEqual({ type: "function", function: { name: "interpret" } });
    expect(calls[0].temperature).toBe(0);
    expect(calls[0].max_tokens).toBe(400);
  });

  test("gives the model the closed competency set and the apprentice's clock", async () => {
    const { client, calls } = capturingClient();

    await new OpenRouterInterpreter(client).interpret("yesterday", ctx());

    const system = JSON.stringify(calls[0].messages[0]);
    for (const competency of ELECTRICAL_L2) expect(system).toContain(competency.id);
    // "yesterday" is only resolvable against the apprentice's local date.
    expect(system).toContain(MARCUS.timezone);
    expect(system).toContain("2026-07-27");
  });

  test("tells the model the conversation status, so R7's rule is reachable", async () => {
    const { client, calls } = capturingClient();
    const confirming = { ...convo(), status: "confirming" as const };

    await new OpenRouterInterpreter(client).interpret("make it 6", ctx({ state: confirming }));

    expect(JSON.stringify(calls[0].messages[0])).toContain("confirming");
  });

  test("replays earlier turns as conversation, with this message last", async () => {
    const { client, calls } = capturingClient();
    const turns = [
      { messageSid: "a", direction: "inbound" as const, body: "hi", receivedAt: NOW },
      { messageSid: "b", direction: "outbound" as const, body: "Which competency?", receivedAt: NOW },
    ];

    await new OpenRouterInterpreter(client).interpret("2", ctx({ turns }));

    expect(calls[0].messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(calls[0].messages[3].content).toBe("2");
  });

  test("drops leading replies so the transcript still starts with the apprentice", async () => {
    const { client, calls } = capturingClient();
    // A six-record window can begin mid-turn, on an outbound record.
    const turns = [
      { messageSid: "b", direction: "outbound" as const, body: "Which competency?", receivedAt: NOW },
      { messageSid: "c", direction: "inbound" as const, body: "2", receivedAt: NOW },
    ];

    await new OpenRouterInterpreter(client).interpret("8", ctx({ turns }));

    expect(calls[0].messages.map((m) => m.role)).toEqual(["system", "user", "user"]);
  });
});

// ── Failure handling: what degrades, and what must not ──

const failing = (error: unknown): ChatClient => ({
  chat: {
    completions: {
      async create() {
        throw error;
      },
    },
  },
});

const headers = () => new Headers();

describe("failures", () => {
  test("a timeout degrades to menu mode", async () => {
    const interpreter = new OpenRouterInterpreter(failing(new OpenAI.APIConnectionTimeoutError({})));

    await expect(interpreter.interpret("x", ctx())).rejects.toBeInstanceOf(
      InterpreterUnavailable,
    );
  });

  test("rate limiting and server errors degrade to menu mode", async () => {
    for (const error of [
      new OpenAI.RateLimitError(429, {}, "slow down", headers()),
      new OpenAI.InternalServerError(503, {}, "overloaded", headers()),
    ]) {
      await expect(
        new OpenRouterInterpreter(failing(error)).interpret("x", ctx()),
      ).rejects.toBeInstanceOf(InterpreterUnavailable);
    }
  });

  test("a bad request surfaces instead of quietly becoming menu mode", async () => {
    // A malformed schema or a bad key is our bug, not an outage. Degrading
    // here would hide a permanently broken interpreter behind a working demo.
    const error = new OpenAI.BadRequestError(400, {}, "bad schema", headers());

    await expect(
      new OpenRouterInterpreter(failing(error)).interpret("x", ctx()),
    ).rejects.toBe(error);
  });

  test("a bug in our own code surfaces rather than degrading", async () => {
    // Menu mode is for the model being unreachable. Swallowing a TypeError
    // here would turn a permanently broken interpreter into a demo that still
    // appears to work — the exact failure this classification exists to avoid.
    const bug = new TypeError("client.messages.create is not a function");

    await expect(new OpenRouterInterpreter(failing(bug)).interpret("x", ctx())).rejects.toBe(bug);
  });

  test("a response with no tool call is unknown, not a crash", async () => {
    const client: ChatClient = {
      chat: {
        completions: {
          async create() {
            return {
              choices: [{ message: { role: "assistant", content: "Sure!" } }],
            } as OpenAI.ChatCompletion;
          },
        },
      },
    };

    expect((await new OpenRouterInterpreter(client).interpret("x", ctx())).intent).toBe("unknown");
  });

  test("tool arguments that aren't valid JSON are unknown, not a crash", async () => {
    // Unlike a native tool-use block, OpenAI-shaped arguments arrive as a
    // STRING the model wrote. A truncated or malformed one must degrade the
    // same way any other unusable output does.
    const client: ChatClient = {
      chat: {
        completions: {
          async create() {
            return toolCallResponse('{"intent": "provide_info", "slots": {');
          },
        },
      },
    };

    expect((await new OpenRouterInterpreter(client).interpret("x", ctx())).intent).toBe("unknown");
  });
});
