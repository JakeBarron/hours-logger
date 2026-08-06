// The CLI demo is the artifact someone actually watches, so its behaviour is
// tested rather than eyeballed. src/local/index.ts is readline and nothing
// else; everything that decides what appears on screen lives here.

import { describe, expect, test } from "vitest";
import { createDemo } from "../../src/local/demo.js";
import { FakeInterpreter, UnavailableInterpreter } from "../../src/adapters/memory/fakeInterpreter.js";
import { INTERPRETATIONS } from "../fixtures/interpretations.js";
import { MARCUS } from "../../src/config/demo.js";

const NOW = Date.UTC(2026, 6, 27, 15, 0, 0);

// A clock that advances a minute per turn, so each message is its own turn
// rather than several arriving at the same instant.
function steadyClock() {
  let turn = 0;
  return () => NOW + turn++ * 60_000;
}

const demo = (interpreter = new FakeInterpreter(INTERPRETATIONS)) =>
  createDemo({ interpreter, clock: steadyClock() });

describe("driving a conversation", () => {
  test("a message comes back as the reply the engine produced", async () => {
    const { handle } = demo();

    const turn = await handle("I need to log my hours");

    expect(turn.lines.join("\n")).toContain("Which competency?");
    expect(turn.quit).toBe(false);
  });

  test("the whole five-turn conversation runs end to end", async () => {
    const { handle, submissions } = demo();

    await handle("I need to log my hours");
    await handle("2");
    await handle("8");
    await handle("yesterday");
    const last = await handle("YES");

    expect(last.lines.join("\n")).toContain("✓ Submitted for approval");
    expect(submissions.all()).toHaveLength(1);
  });

  test("each turn is a distinct message, so the audit log isn't collapsed", async () => {
    // Reusing one messageSid would make the second turn look like a provider
    // retry of the first.
    const { handle, session } = demo();

    await handle("I need to log my hours");
    await handle("2");

    const sids = session.log(MARCUS.id).map((m) => m.messageSid);
    expect(new Set(sids).size).toBe(sids.length);
  });
});

describe("meta commands", () => {
  test("/state shows the conversation the engine is working from", async () => {
    const { handle } = demo();
    await handle("I need to log my hours");

    const turn = await handle("/state");

    expect(turn.lines.join("\n")).toContain("gathering");
  });

  test("/submissions is empty until the write actually happens", async () => {
    const { handle } = demo();
    await handle("log 8 hrs panel wiring yesterday");

    const before = await handle("/submissions");
    await handle("YES");
    const after = await handle("/submissions");

    expect(before.lines.join("\n")).toMatch(/none|\[\]/i);
    expect(after.lines.join("\n")).toContain("panel-wiring");
  });

  test("/log shows the audit trail, both directions", async () => {
    const { handle } = demo();
    await handle("I need to log my hours");

    const turn = await handle("/log");
    const text = turn.lines.join("\n");

    // Two records per turn: what arrived, and what we replied.
    expect(text).toContain("I need to log my hours");
    expect(text).toContain("Which competency?");
  });

  test("/log shows the interpretation each inbound message produced", async () => {
    // Invariant 10: this pairing is the compliance trail AND the golden-eval
    // dataset. It is the most load-bearing thing the store holds and was the
    // one thing the demo couldn't show.
    const { handle } = demo();
    await handle("2");

    const text = (await handle("/log")).lines.join("\n");

    expect(text).toContain("provide_info");
    expect(text).toContain("panel-wiring");
  });

  test("/log distinguishes menu-mode turns from model turns", async () => {
    // source: "menu" is what excludes a turn from eval mining.
    const { handle } = createDemo({
      interpreter: new UnavailableInterpreter(),
      clock: steadyClock(),
    });
    await handle("2");

    expect((await handle("/log")).lines.join("\n")).toContain("menu");
  });

  test("/quit asks the loop to stop", async () => {
    expect((await demo().handle("/quit")).quit).toBe(true);
  });

  test("an unknown command is not sent to the model as a message", async () => {
    // The FakeInterpreter throws on unscripted input, so reaching the engine
    // with "/nonsense" would surface as an error rather than a hint.
    const turn = await demo().handle("/nonsense");

    expect(turn.lines.join("\n")).toMatch(/unknown|commands/i);
  });

  test("/help lists what you can type", async () => {
    const turn = await demo().handle("/help");

    for (const command of ["/state", "/submissions", "/quit"]) {
      expect(turn.lines.join("\n")).toContain(command);
    }
  });
});

describe("degradation", () => {
  test("an unavailable interpreter still drives the conversation via menu mode", async () => {
    const { handle } = createDemo({
      interpreter: new UnavailableInterpreter(),
      clock: steadyClock(),
    });

    const turn = await handle("2");

    // The feature degrades; it never dies.
    expect(turn.lines.join("\n")).toContain("Panel wiring — how many hours?");
  });

  test("a busy lease is retried rather than crashing the demo", async () => {
    const { handle, session } = createDemo({
      interpreter: new FakeInterpreter(INTERPRETATIONS),
      clock: steadyClock(),
      // The other worker finishes while we wait — which is exactly what the
      // 750ms retry in the real REPL is for.
      wait: async () => {
        await session.release(MARCUS.id);
      },
    });
    await session.acquire(MARCUS.id, NOW); // someone else holds it

    const turn = await handle("I need to log my hours");

    expect(turn.lines.join("\n")).toContain("Which competency?");
  });

  test("gives up rather than retrying forever", async () => {
    const { handle, session } = createDemo({
      interpreter: new FakeInterpreter(INTERPRETATIONS),
      clock: steadyClock(),
      wait: async () => {}, // the lease is never released
    });
    await session.acquire(MARCUS.id, NOW);

    const turn = await handle("I need to log my hours");

    expect(turn.lines.join("\n")).toMatch(/busy|try again/i);
  });
});
