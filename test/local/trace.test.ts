// The trace is a demo affordance: it makes one turn's whole path visible —
// what was typed, what went to the model, what came back, and what the store
// ended up holding. It lives in src/local/ because nothing in production
// should grow a tap like this.

import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { createTracer, writeTrace } from "../../src/local/trace.js";
import type { ChatClient } from "../../src/adapters/llm/interpreter.js";
import { freshConversation } from "../../src/domain/types.js";

const NOW = Date.UTC(2026, 7, 6, 12, 0, 0);
const clock = () => NOW;

const turn = (input: string) => ({
  input,
  reply: [`reply to ${input}`],
  conversation: freshConversation("marcus", NOW),
  submissions: [],
  log: [],
});

describe("recording", () => {
  test("keeps one entry per turn, in order", () => {
    const tracer = createTracer({ clock });

    tracer.recordTurn(turn("first"));
    tracer.recordTurn(turn("second"));

    const rendered = tracer.render();
    expect(rendered).toContain("turn 1");
    expect(rendered).toContain("turn 2");
    expect(rendered.indexOf("first")).toBeLessThan(rendered.indexOf("second"));
  });

  test("shows what the user typed, the reply, and what the store holds", () => {
    const tracer = createTracer({ clock });

    tracer.recordTurn(turn("8 hours panel wiring"));

    const rendered = tracer.render();
    expect(rendered).toContain("8 hours panel wiring");
    expect(rendered).toContain("reply to 8 hours panel wiring");
    expect(rendered).toContain("marcus"); // the stored conversation
  });
});

describe("capturing the model call", () => {
  test("records the request sent and the response received", async () => {
    const tracer = createTracer({ clock });
    const inner: ChatClient = {
      chat: {
        completions: async () => ({}) as never,
      },
    } as unknown as ChatClient;
    const wrapped = tracer.wrap({
      chat: {
        completions: {
          async create() {
            return { id: "chatcmpl-xyz", choices: [] } as never;
          },
        },
      },
    });
    void inner;

    await wrapped.chat.completions.create({
      model: "openai/gpt-4o-mini",
      messages: [{ role: "system", content: "SYSTEM PROMPT HERE" }],
    } as never);
    tracer.recordTurn(turn("anything"));

    const rendered = tracer.render();
    // The prompt is the interesting half: it is what the model actually saw.
    expect(rendered).toContain("SYSTEM PROMPT HERE");
    expect(rendered).toContain("chatcmpl-xyz");
  });

  test("says so plainly when no model call happened", () => {
    // Menu mode makes no call at all; a blank section would read like a bug.
    const tracer = createTracer({ clock });

    tracer.recordTurn(turn("2"));

    expect(tracer.render()).toMatch(/no model call|menu/i);
  });

  test("a turn shows its own call, not the previous turn's", async () => {
    const tracer = createTracer({ clock });
    const client = tracer.wrap({
      chat: {
        completions: {
          async create() {
            return { id: "chatcmpl-first", choices: [] } as never;
          },
        },
      },
    });

    await client.chat.completions.create({ messages: [] } as never);
    tracer.recordTurn(turn("with a call"));
    tracer.recordTurn(turn("without one"));

    const second = tracer.render().split("turn 2")[1] ?? "";
    expect(second).not.toContain("chatcmpl-first");
  });
});

describe("writing it out", () => {
  test("writes a timestamped file and returns where it went", async () => {
    const dir = await mkdtemp(join(tmpdir(), "hours-logger-trace-"));
    const tracer = createTracer({ clock });
    tracer.recordTurn(turn("hello"));

    const path = await writeTrace(tracer, dir);

    // Timestamped so consecutive runs don't overwrite each other.
    expect(path).toMatch(/2026-08-06/);
    expect(await readFile(path, "utf8")).toContain("hello");
    expect(await readdir(dir)).toHaveLength(1);
  });

  test("creates the directory if it isn't there yet", async () => {
    const dir = join(await mkdtemp(join(tmpdir(), "hours-logger-trace-")), "logs");
    const tracer = createTracer({ clock });
    tracer.recordTurn(turn("hello"));

    await expect(writeTrace(tracer, dir)).resolves.toContain("logs");
  });
});
