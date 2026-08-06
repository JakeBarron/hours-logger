// The nine-step lifecycle (tech-spec §5.2). These tests exist to pin the
// ordering and failure behavior, not the reply copy — the copy is decide()'s
// and is covered by the R-table suite.

import { describe, expect, test } from "vitest";
import { handleMessage } from "../../src/engine/handleMessage.js";
import { FakeInterpreter, UnavailableInterpreter } from "../../src/adapters/memory/fakeInterpreter.js";
import { CapturingResponder } from "../../src/adapters/memory/responder.js";
import { MARCUS } from "../../src/config/demo.js";
import { INTERPRETATIONS } from "../fixtures/interpretations.js";
import { NOW, harness, lastReply, task } from "./harness.js";

// Drives the conversation to `confirming` with a complete draft, the way a real
// apprentice would — through the engine, not by seeding the store.
async function toConfirming() {
  const h = harness();
  await handleMessage(h.deps, task("log 8 hrs panel wiring yesterday", NOW));
  return h;
}

describe("step 1 — lease", () => {
  test("signals lease_busy when another worker holds the lease", async () => {
    const h = harness();
    await h.session.acquire(MARCUS.id, NOW); // another worker, mid-turn

    expect(await handleMessage(h.deps, task("2", NOW))).toEqual({ kind: "lease_busy" });
  });

  test("does not interpret a message it could not lease", async () => {
    // The FakeInterpreter throws on any unscripted body, so reaching step 3
    // with an empty script would surface as an error rather than a clean bounce.
    const h = harness(new FakeInterpreter({}));
    await h.session.acquire(MARCUS.id, NOW);

    // An LLM call per bounced retry is the expensive kind of wrong.
    expect(await handleMessage(h.deps, task("anything", NOW))).toEqual({ kind: "lease_busy" });
    expect(h.responder.sent).toEqual([]);
  });

  test("releases the lease so the next message can be processed", async () => {
    const h = harness();

    await handleMessage(h.deps, task("I need to log my hours", NOW));

    expect(await handleMessage(h.deps, task("2", NOW + 1_000))).toEqual({ kind: "handled" });
  });

  test("releases the lease even when a later step throws", async () => {
    // Step 9 is a finally block: a crash mid-turn must not wedge the
    // conversation for the 30 seconds the lease would otherwise stand.
    const exploding = new CapturingResponder(() => {
      throw new Error("twilio is down");
    });
    const h = harness();
    h.deps.responder = exploding;

    await expect(handleMessage(h.deps, task("I need to log my hours", NOW))).rejects.toThrow(
      "twilio is down",
    );

    expect(await h.session.acquire(MARCUS.id, NOW + 1_000)).not.toBeNull();
  });
});

describe("step 3 — interpretation and the menu-mode fallback", () => {
  test("falls back to menu mode when the interpreter is unavailable", async () => {
    const h = harness(new UnavailableInterpreter());

    const result = await handleMessage(h.deps, task("2", NOW));

    // The feature degrades; it never dies.
    expect(result).toEqual({ kind: "handled" });
    expect(lastReply(h.responder)).toContain("Panel wiring — how many hours?");
  });

  test("marks menu-mode turns in the audit log so eval mining can exclude them", async () => {
    const h = harness(new UnavailableInterpreter());

    await handleMessage(h.deps, task("2", NOW));

    expect(h.session.log(MARCUS.id)[0].source).toBe("menu");
  });

  test("hands the interpreter the conversation's earlier turns", async () => {
    const interpreter = new FakeInterpreter(INTERPRETATIONS);
    const h = harness(interpreter);

    await handleMessage(h.deps, task("I need to log my hours", NOW));
    await handleMessage(h.deps, task("2", NOW + 1_000));

    // §5.5: the interpreter does no reads of its own — the engine hands it the
    // short-term memory. First turn has none; the second sees the first pair.
    expect(interpreter.calls.map((c) => c.context.turns.length)).toEqual([0, 2]);
    expect(interpreter.calls[1].context.turns.map((t) => t.body)).toEqual([
      "I need to log my hours",
      expect.stringContaining("Which competency?"),
    ]);
  });
});

describe("steps 6 and 7 — the write happens before state advances", () => {
  test("a failed submission leaves the conversation in confirming", async () => {
    const h = await toConfirming();
    h.submissions.failNext();

    await expect(handleMessage(h.deps, task("YES", NOW + 1_000))).rejects.toThrow();

    // If state had advanced to `submitted` first, the retry would hit R8 and
    // the hours would never be written at all.
    expect(h.session.peek(MARCUS.id)!.status).toBe("confirming");
    expect(h.submissions.all()).toHaveLength(0);
  });

  test("the retry of a failed submission writes exactly once", async () => {
    const h = await toConfirming();
    h.submissions.failNext();
    await handleMessage(h.deps, task("YES", NOW + 1_000)).catch(() => {});

    await handleMessage(h.deps, task("YES", NOW + 2_000));

    expect(h.submissions.all()).toHaveLength(1);
    expect(h.session.peek(MARCUS.id)!.status).toBe("submitted");
  });

  test("the submission carries the idempotency key and the confirmed draft", async () => {
    const h = await toConfirming();

    await handleMessage(h.deps, task("YES", NOW + 1_000));

    const [submission] = h.submissions.all();
    expect(submission.idempotencyKey).toBe(`${MARCUS.id}:${NOW}:0`);
    expect(submission.workDate).toBe("2026-07-26");
    expect(submission.lineItems).toEqual([{ competencyId: "panel-wiring", hours: 8 }]);
    expect(submission.source).toBe("sms");
  });

  test("a double-texted YES does not submit twice", async () => {
    const h = await toConfirming();
    await handleMessage(h.deps, task("YES", NOW + 1_000));

    await handleMessage(h.deps, task("YES", NOW + 2_000));

    // The second YES lands in `submitted` and takes R8, so no side effect fires.
    expect(h.submissions.all()).toHaveLength(1);
    expect(lastReply(h.responder)).toContain("already submitted");
  });
});

describe("step 7 — the audit log", () => {
  test("records the inbound message with the interpretation that drove it", async () => {
    const h = harness();

    await handleMessage(h.deps, task("2", NOW));

    const [inbound] = h.session.log(MARCUS.id);
    expect(inbound.direction).toBe("inbound");
    expect(inbound.body).toBe("2");
    // Invariant 10: this pairing is both the compliance trail and the source of
    // the golden eval dataset.
    expect(inbound.interpretation).toEqual(INTERPRETATIONS["2"]);
    expect(inbound.source).toBe("llm");
  });

  test("records the outbound reply against the inbound message's id", async () => {
    const h = harness();
    const inbound = task("2", NOW);

    await handleMessage(h.deps, inbound);

    const outbound = h.session.log(MARCUS.id)[1];
    expect(outbound.direction).toBe("outbound");
    expect(outbound.messageSid).toBe(`${inbound.messageSid}:reply`);
    expect(outbound.body).toBe(lastReply(h.responder));
  });
});

describe("step 8 — the reply", () => {
  test("greets the apprentice on the first reply of a fresh conversation", async () => {
    const h = harness();

    await handleMessage(h.deps, task("I need to log my hours", NOW));

    // decide() never emits this — personalization stays out of the state machine.
    expect(lastReply(h.responder)).toBe(
      "Hi Marcus — you're enrolled in Electrical Level 2.\nWhich competency? 1) Conduit bending 2) Panel wiring 3) Lockout/tagout",
    );
  });

  test("does not greet again on later turns of the same conversation", async () => {
    const h = harness();
    await handleMessage(h.deps, task("I need to log my hours", NOW));

    await handleMessage(h.deps, task("2", NOW + 1_000));

    expect(lastReply(h.responder)).not.toContain("you're enrolled");
  });

  test("does not greet again when two messages land in the same millisecond", async () => {
    // The local demo runs fast enough to do exactly this, and an earlier
    // implementation (conversationEpoch === now) greeted on every turn that
    // shared the creation instant.
    const h = harness();
    await handleMessage(h.deps, task("I need to log my hours", NOW));

    await handleMessage(h.deps, task("2", NOW));

    expect(lastReply(h.responder)).not.toContain("you're enrolled");
  });

  test("sends to the apprentice's own number", async () => {
    const h = harness();

    await handleMessage(h.deps, task("2", NOW));

    expect(h.responder.sent[0].phoneE164).toBe(MARCUS.phoneE164);
  });
});

describe("statelessness", () => {
  test("two engines sharing only the store behave as one", async () => {
    // Invariant 7: no module-level state survives a call, so any two
    // invocations are interchangeable — this is what makes horizontal scaling
    // and Cloud Tasks retries safe.
    const h = harness();

    await handleMessage(h.deps, task("log 8 hrs panel wiring yesterday", NOW));
    const second = harness();
    second.deps.session = h.deps.session;

    await handleMessage(second.deps, task("YES", NOW + 1_000));

    expect(second.submissions.all()).toHaveLength(1);
  });
});
