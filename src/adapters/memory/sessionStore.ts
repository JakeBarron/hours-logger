// The in-memory session store — the mock database, and the only place the
// per-conversation lease exists (tech-spec §6). The Firestore version does the
// same thing inside a transaction; this one is single-threaded, so a plain
// check is equivalent.

import type { Conversation, MessageRecord, SessionStore } from "../../domain/types.js";
import { freshConversation } from "../../domain/types.js";

export const LEASE_MS = 30_000;

// The STORED shape (§3): the domain Conversation plus the lease. `lock` is
// deliberately declared here and not in domain/types.ts — domain code can then
// neither read it nor accidentally drop it.
interface ConversationDoc {
  convo: Conversation;
  // `| undefined` is required by exactOptionalPropertyTypes: save() carries the
  // lock forward whether or not one is held, rather than branching.
  lock?: { leaseUntil: number } | undefined;
}

export class InMemorySessionStore implements SessionStore {
  private readonly docs = new Map<string, ConversationDoc>();
  private readonly messages = new Map<string, MessageRecord[]>();

  async acquire(apprenticeId: string, now: number): Promise<Conversation | null> {
    const doc = this.docs.get(apprenticeId);

    // The one case that returns null. An absent session is not contention —
    // it is a first-time texter, and conflating the two locks them out forever.
    if (doc?.lock && now < doc.lock.leaseUntil) return null;

    const convo = doc?.convo ?? freshConversation(apprenticeId, now);
    this.docs.set(apprenticeId, { convo, lock: { leaseUntil: now + LEASE_MS } });
    return structuredClone(convo);
  }

  async save(convo: Conversation, messages: MessageRecord[]): Promise<void> {
    // The lock is carried over: save runs inside the lease, and release ends it.
    const lock = this.docs.get(convo.apprenticeId)?.lock;
    this.docs.set(convo.apprenticeId, { convo: structuredClone(convo), lock });

    const log = this.messages.get(convo.apprenticeId) ?? [];
    this.messages.set(convo.apprenticeId, [...log, ...structuredClone(messages)]);
  }

  async release(apprenticeId: string): Promise<void> {
    const doc = this.docs.get(apprenticeId);
    // Absent is fine: release runs in a finally block, so it is reached on
    // paths where acquire never stored anything.
    if (doc) this.docs.set(apprenticeId, { convo: doc.convo });
  }

  async recentMessages(apprenticeId: string, limit: number): Promise<MessageRecord[]> {
    // Oldest first, so the model reads the conversation in the order it happened.
    return structuredClone((this.messages.get(apprenticeId) ?? []).slice(-limit));
  }

  // ── Test/demo accessors ──

  /** The stored conversation, lease stripped. */
  peek(apprenticeId: string): Conversation | undefined {
    const convo = this.docs.get(apprenticeId)?.convo;
    return convo === undefined ? undefined : structuredClone(convo);
  }

  /** The audit log for this apprentice, oldest first. */
  log(apprenticeId: string): MessageRecord[] {
    return structuredClone(this.messages.get(apprenticeId) ?? []);
  }
}
