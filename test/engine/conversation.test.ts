// The README's example conversation, run verbatim through the engine. This is
// the executable version of the transcript at the top of README.md — if this
// test and that block ever disagree, one of them is lying to a reader.

import { expect, test } from "vitest";
import { handleMessage } from "../../src/engine/handleMessage.js";
import { MARCUS } from "../../src/config/demo.js";
import { NOW, harness, task } from "./harness.js";

const MINUTE = 60_000;

test("the five-turn Marcus conversation", async () => {
  const h = harness();
  const say = async (body: string, turn: number) =>
    handleMessage(h.deps, task(body, NOW + turn * MINUTE));

  await say("I need to log my hours", 0);
  await say("2", 1);
  await say("8", 2);
  await say("yesterday", 3);
  await say("YES", 4);

  expect(h.responder.sent.map((m) => m.body)).toEqual([
    "Hi Marcus — you're enrolled in Electrical Level 2.\nWhich competency? 1) Conduit bending 2) Panel wiring 3) Lockout/tagout",
    "Panel wiring — how many hours?",
    "What date is this for?",
    "Confirm: 8 hours, Panel wiring, Sunday, July 26. Reply YES to submit.",
    "✓ Submitted for approval. Your supervisor will be notified.",
  ]);
});

test("the conversation writes exactly one submission, and only at the end", async () => {
  const h = harness();
  const say = async (body: string, turn: number) =>
    handleMessage(h.deps, task(body, NOW + turn * MINUTE));

  await say("I need to log my hours", 0);
  await say("2", 1);
  await say("8", 2);
  await say("yesterday", 3);
  // Invariant 5: nothing is written until an explicit confirm in `confirming`.
  expect(h.submissions.all()).toHaveLength(0);

  await say("YES", 4);

  expect(h.submissions.all()).toEqual([
    {
      apprenticeId: MARCUS.id,
      workDate: "2026-07-26",
      lineItems: [{ competencyId: "panel-wiring", hours: 8 }],
      source: "sms",
      idempotencyKey: `${MARCUS.id}:${NOW}:0`,
    },
  ]);
});

test("every turn is logged with its interpretation", async () => {
  const h = harness();

  await handleMessage(h.deps, task("I need to log my hours", NOW));
  await handleMessage(h.deps, task("2", NOW + MINUTE));

  // Two records per turn: the inbound message and the reply it produced.
  const log = h.session.log(MARCUS.id);
  expect(log.map((m) => m.direction)).toEqual(["inbound", "outbound", "inbound", "outbound"]);
  expect(log.filter((m) => m.direction === "inbound").every((m) => m.interpretation)).toBe(true);
});

test("one-shot: everything in a single message skips straight to confirmation", async () => {
  const h = harness();

  await handleMessage(h.deps, task("log 8 hrs panel wiring yesterday", NOW));

  // No special case makes this work — the slot-driven rule finds nothing
  // missing and R4 confirms.
  expect(h.responder.sent[0].body).toContain(
    "Confirm: 8 hours, Panel wiring, Sunday, July 26. Reply YES to submit.",
  );
});

test("an untargeted correction against a two-item draft asks which one (R10)", async () => {
  const h = harness();
  await handleMessage(h.deps, task("4 on conduit and 4 on panel wiring", NOW));

  await handleMessage(h.deps, task("actually make it 6", NOW + MINUTE));

  expect(h.responder.sent[1].body).toBe(
    "Which competency do you mean — Conduit bending or Panel wiring?",
  );
  // The ambiguous item was not applied to either line.
  expect(h.session.peek(MARCUS.id)!.draft.lineItems).toEqual([
    { competencyId: "conduit-bending", hours: 4 },
    { competencyId: "panel-wiring", hours: 4 },
  ]);
});

test("a correction while confirming re-renders and bumps the revision", async () => {
  const h = harness();
  await handleMessage(h.deps, task("log 8 hrs panel wiring yesterday", NOW));

  await handleMessage(h.deps, task("make it 6 on panel wiring", NOW + MINUTE));
  await handleMessage(h.deps, task("YES", NOW + 2 * MINUTE));

  expect(h.responder.sent[1].body).toContain("Confirm: 6 hours, Panel wiring");
  // The revision bump means the corrected draft submits under a fresh key —
  // a retry of the pre-correction YES can never overwrite it.
  expect(h.submissions.all()[0].idempotencyKey).toBe(`${MARCUS.id}:${NOW}:1`);
  expect(h.submissions.all()[0].lineItems).toEqual([{ competencyId: "panel-wiring", hours: 6 }]);
});
