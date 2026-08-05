// Wiring for engine tests: the five in-memory adapters and nothing else.
// If an engine test ever needs a hand-written mock, the engine has grown a
// dependency outside the five ports (AGENTS.md invariant, engine.md rule 5).

import type { EngineDeps, InboundTask } from "../../src/engine/handleMessage.js";
import type { Interpreter } from "../../src/domain/types.js";
import { InMemorySessionStore } from "../../src/adapters/memory/sessionStore.js";
import { InMemorySubmissions } from "../../src/adapters/memory/submissions.js";
import { InMemoryApprenticeRepo } from "../../src/adapters/memory/apprenticeRepo.js";
import { CapturingResponder } from "../../src/adapters/memory/responder.js";
import { FakeInterpreter } from "../../src/adapters/memory/fakeInterpreter.js";
import { ELECTRICAL_L2, MARCUS } from "../../src/config/demo.js";
import { INTERPRETATIONS } from "../fixtures/interpretations.js";

// Monday 2026-07-27, 15:00Z — 10:00 in Marcus's Chicago timezone, so
// "yesterday" is Sunday the 26th. Same clock as the domain builders.
export const NOW = Date.UTC(2026, 6, 27, 15, 0, 0);

export function harness(
  interpreter: Interpreter = new FakeInterpreter(INTERPRETATIONS),
  onSend?: (phoneE164: string, body: string) => void,
) {
  const session = new InMemorySessionStore();
  const submissions = new InMemorySubmissions();
  const responder = new CapturingResponder(onSend);
  const apprentices = new InMemoryApprenticeRepo([MARCUS], {
    [MARCUS.programId]: ELECTRICAL_L2,
  });
  const deps: EngineDeps = { session, interpreter, responder, submissions, apprentices };
  return { deps, session, submissions, responder, apprentices };
}

let sid = 0;
export function task(body: string, receivedAt: number = NOW): InboundTask {
  return { apprenticeId: MARCUS.id, messageSid: `SM${++sid}`, body, receivedAt };
}

/** The reply text of the last message the responder sent. */
export const lastReply = (responder: { sent: { body: string }[] }): string =>
  responder.sent[responder.sent.length - 1]?.body ?? "";
