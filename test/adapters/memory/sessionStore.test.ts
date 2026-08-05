// The session store IS the mock database, and the lease is the only piece of
// concurrency control in the system (tech-spec §6). These are contract tests:
// every assertion here must hold for the Firestore store too, or the engine
// tests built on this fake prove nothing about production.

import { describe, expect, test } from "vitest";
import type { Conversation, MessageRecord } from "../../../src/domain/types.js";
import { InMemorySessionStore, LEASE_MS } from "../../../src/adapters/memory/sessionStore.js";

const NOW = Date.UTC(2026, 6, 27, 15, 0, 0);

const inbound = (body: string): MessageRecord => ({
  messageSid: `SM-${body}`,
  direction: "inbound",
  body,
  receivedAt: NOW,
});

describe("acquire", () => {
  test("creates a fresh conversation for an apprentice with no session", async () => {
    const store = new InMemorySessionStore();

    const convo = await store.acquire("marcus", NOW);

    expect(convo).not.toBeNull();
    expect(convo!.apprenticeId).toBe("marcus");
    expect(convo!.status).toBe("gathering");
    expect(convo!.draft.lineItems).toEqual([]);
    // `now` feeds conversationEpoch — it is half of the idempotency key.
    expect(convo!.conversationEpoch).toBe(NOW);
  });

  test("returns the stored conversation on a later turn, not a new one", async () => {
    const store = new InMemorySessionStore();
    const first = await store.acquire("marcus", NOW);
    await store.save({ ...first!, draftRevision: 3 }, []);
    await store.release("marcus");

    const second = await store.acquire("marcus", NOW + 60_000);

    expect(second!.draftRevision).toBe(3);
    // A second conversation would mean a second epoch — and a colliding
    // idempotency key that no longer distinguishes the two.
    expect(second!.conversationEpoch).toBe(NOW);
  });

  test("returns null while another worker holds an unexpired lease", async () => {
    const store = new InMemorySessionStore();
    await store.acquire("marcus", NOW);

    expect(await store.acquire("marcus", NOW + 1_000)).toBeNull();
  });

  test("succeeds once the lease has expired — a crashed worker must not wedge the conversation", async () => {
    const store = new InMemorySessionStore();
    await store.acquire("marcus", NOW);

    expect(await store.acquire("marcus", NOW + LEASE_MS)).not.toBeNull();
  });

  test("never hands the storage-level lock to domain code", async () => {
    const store = new InMemorySessionStore();

    const convo = await store.acquire("marcus", NOW);

    // §3: the lease lives on ConversationDoc, never on the exported Conversation.
    expect(convo).not.toHaveProperty("lock");
  });

  test("returns a copy — mutating it cannot corrupt the store", async () => {
    const store = new InMemorySessionStore();

    const convo = await store.acquire("marcus", NOW);
    convo!.draft.lineItems.push({ competencyId: "panel-wiring", hours: 8 });

    expect(store.peek("marcus")!.draft.lineItems).toEqual([]);
  });
});

describe("save", () => {
  test("persists the conversation for the next turn", async () => {
    const store = new InMemorySessionStore();
    const convo = await store.acquire("marcus", NOW);

    await store.save({ ...convo!, status: "confirming", draftRevision: 1 }, []);

    expect(store.peek("marcus")!.status).toBe("confirming");
    expect(store.peek("marcus")!.draftRevision).toBe(1);
  });

  test("keeps the lease held — save happens inside the lease, release ends it", async () => {
    const store = new InMemorySessionStore();
    const convo = await store.acquire("marcus", NOW);

    await store.save(convo!, []);

    // If save dropped the lock, a concurrent worker could slip in between
    // steps 7 and 9 of the engine lifecycle.
    expect(await store.acquire("marcus", NOW + 1_000)).toBeNull();
  });

  test("appends this turn's message records to the audit log", async () => {
    const store = new InMemorySessionStore();
    const convo = await store.acquire("marcus", NOW);

    await store.save(convo!, [inbound("8 hours"), inbound("YES")]);
    await store.save(convo!, [inbound("done")]);

    expect(store.log("marcus").map((m) => m.body)).toEqual(["8 hours", "YES", "done"]);
  });

  test("stores a copy — mutating the caller's object cannot change stored state", async () => {
    const store = new InMemorySessionStore();
    const convo = await store.acquire("marcus", NOW);
    const saved: Conversation = { ...convo!, draft: { lineItems: [] } };

    await store.save(saved, []);
    saved.draft.lineItems.push({ competencyId: "panel-wiring", hours: 8 });

    // Firestore serializes on write; a by-reference fake would not, and every
    // engine test built on it would be testing shared mutable state.
    expect(store.peek("marcus")!.draft.lineItems).toEqual([]);
  });
});

describe("recentMessages", () => {
  test("returns the most recent records, oldest first", async () => {
    const store = new InMemorySessionStore();
    const convo = await store.acquire("marcus", NOW);
    await store.save(convo!, [inbound("one"), inbound("two"), inbound("three")]);

    // Oldest first, so the model reads the conversation in the order it happened.
    expect((await store.recentMessages("marcus", 2)).map((m) => m.body)).toEqual([
      "two",
      "three",
    ]);
  });

  test("returns everything when fewer records exist than the limit", async () => {
    const store = new InMemorySessionStore();
    const convo = await store.acquire("marcus", NOW);
    await store.save(convo!, [inbound("one")]);

    expect(await store.recentMessages("marcus", 6)).toHaveLength(1);
  });

  test("returns nothing for an apprentice with no history", async () => {
    const store = new InMemorySessionStore();

    expect(await store.recentMessages("nobody", 6)).toEqual([]);
  });
});

describe("release", () => {
  test("frees the lease for the next message", async () => {
    const store = new InMemorySessionStore();
    await store.acquire("marcus", NOW);

    await store.release("marcus");

    expect(await store.acquire("marcus", NOW + 1_000)).not.toBeNull();
  });

  test("is safe to call for an apprentice with no session — it runs in a finally block", async () => {
    const store = new InMemorySessionStore();

    await expect(store.release("nobody")).resolves.toBeUndefined();
  });
});

describe("test helpers", () => {
  test("peek and log report nothing for an unknown apprentice", () => {
    const store = new InMemorySessionStore();

    expect(store.peek("nobody")).toBeUndefined();
    expect(store.log("nobody")).toEqual([]);
  });
});
