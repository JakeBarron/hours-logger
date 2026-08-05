// The in-memory submissions client. Keyed by idempotencyKey, so a duplicate
// write is a silent no-op — the compliance guarantee against double-submission
// (tech-spec §6, AGENTS.md invariant 6).

import type { Submission, SubmissionsClient } from "../../domain/types.js";

export class InMemorySubmissions implements SubmissionsClient {
  private readonly byKey = new Map<string, Submission>();
  private failing = false;

  async write(submission: Submission): Promise<void> {
    if (this.failing) {
      this.failing = false;
      // Nothing is stored: the engine must not advance state, and the retry
      // then lands exactly one submission under the same key.
      throw new Error("submissions write failed");
    }
    // First write wins. A retry carrying a different payload under the same key
    // must not overwrite the record that was already accepted.
    if (this.byKey.has(submission.idempotencyKey)) return;
    this.byKey.set(submission.idempotencyKey, structuredClone(submission));
  }

  // ── Test/demo accessors ──

  /** Make the next write throw once — used to prove step 6 runs before step 7. */
  failNext(): void {
    this.failing = true;
  }

  /** Every accepted submission, in write order. */
  all(): Submission[] {
    return structuredClone([...this.byKey.values()]);
  }
}
