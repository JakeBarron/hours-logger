// The submissions client owns the compliance guarantee: a duplicate
// idempotencyKey is a silent no-op, so a task retry can never double-submit
// (AGENTS.md invariant 6, tech-spec §6).

import { describe, expect, test } from "vitest";
import type { Submission } from "../../../src/domain/types.js";
import { InMemorySubmissions } from "../../../src/adapters/memory/submissions.js";

const submission = (overrides: Partial<Submission> = {}): Submission => ({
  apprenticeId: "marcus",
  workDate: "2026-07-26",
  lineItems: [{ competencyId: "panel-wiring", hours: 8 }],
  source: "sms",
  idempotencyKey: "marcus:1000:0",
  ...overrides,
});

test("writes a submission", async () => {
  const client = new InMemorySubmissions();

  await client.write(submission());

  expect(client.all()).toHaveLength(1);
  expect(client.all()[0].lineItems).toEqual([{ competencyId: "panel-wiring", hours: 8 }]);
});

test("a duplicate idempotency key is a silent no-op, not an error", async () => {
  const client = new InMemorySubmissions();
  await client.write(submission());

  await client.write(submission({ lineItems: [{ competencyId: "conduit-bending", hours: 4 }] }));

  expect(client.all()).toHaveLength(1);
  // First write wins — the retry must not overwrite the compliance record.
  expect(client.all()[0].lineItems).toEqual([{ competencyId: "panel-wiring", hours: 8 }]);
});

test("a different key from the same apprentice is a distinct submission", async () => {
  const client = new InMemorySubmissions();
  await client.write(submission({ idempotencyKey: "marcus:1000:0" }));

  await client.write(submission({ idempotencyKey: "marcus:1000:1" }));

  expect(client.all()).toHaveLength(2);
});

describe("failNext", () => {
  test("makes the next write throw, and only the next one", async () => {
    const client = new InMemorySubmissions();
    client.failNext();

    await expect(client.write(submission())).rejects.toThrow();
    await expect(client.write(submission())).resolves.toBeUndefined();
  });

  test("a failed write stores nothing, so the retry submits under the same key", async () => {
    const client = new InMemorySubmissions();
    client.failNext();

    await client.write(submission()).catch(() => {});
    await client.write(submission());

    // This is how the engine proves step 6 runs before step 7: the write fails,
    // state never advances, and the retry lands exactly one submission.
    expect(client.all()).toHaveLength(1);
  });
});
