// The per-message lifecycle (tech-spec §5.2). The numbered comments are the
// spec's nine steps — the code and the spec are meant to read as one document.
//
// The engine talks to nothing but the five ports. No transport, no SDK, no
// queue: that is what lets the same function back the CLI demo, the test suite,
// and a Cloud Run handler without changing.

import type {
  ApprenticeRepo,
  Interpretation,
  Interpreter,
  MessageRecord,
  Responder,
  SessionStore,
  SubmissionsClient,
} from "../domain/types.js";
import { InterpreterUnavailable, freshIfExpired, toSubmission, touch } from "../domain/types.js";
import { validateSlots } from "../domain/validate.js";
import { resolveHandler } from "../handlers/registry.js";
import { menuModeInterpret } from "./menuMode.js";

export interface EngineDeps {
  session: SessionStore;
  interpreter: Interpreter;
  responder: Responder;
  submissions: SubmissionsClient;
  apprentices: ApprenticeRepo;
}

export interface InboundTask {
  apprenticeId: string; // resolved from the phone number at the gateway (§5.1)
  messageSid: string; // the provider's id; the outbound reply derives its own from it
  body: string;
  receivedAt: number; // the engine's clock — passed down as `now` so nothing below reads a clock
}

// Re-enqueueing a bounced message is the caller's concern: Cloud Tasks retries
// on 5xx, the local REPL waits and retries.
export type EngineResult = { kind: "handled" } | { kind: "lease_busy" };

// The model's short-term memory: three turns of conversation, inbound + outbound.
const RECENT_TURNS = 6;

export async function handleMessage(deps: EngineDeps, task: InboundTask): Promise<EngineResult> {
  const now = task.receivedAt;

  // 1 acquire lease
  const held = await deps.session.acquire(task.apprenticeId, now);
  if (held === null) return { kind: "lease_busy" };

  try {
    // 2 load/refresh
    const convo = touch(freshIfExpired(held, now), now);
    const apprentice = await deps.apprentices.byId(task.apprenticeId);
    const competencies = await deps.apprentices.competencies(apprentice.programId);
    // 3 interpret — ONE model call; an outage degrades to menu mode, never dies
    const turns = await deps.session.recentMessages(task.apprenticeId, RECENT_TURNS);
    // The greeting belongs to a conversation nothing has been said in yet.
    // Comparing conversationEpoch to `now` looks equivalent and isn't: two
    // messages arriving in the same millisecond both match, and then the demo
    // greets you three times. Asking whether anything was recorded since the
    // conversation began is the question we actually meant.
    const isFirstTurn = !turns.some((turn) => turn.receivedAt >= convo.conversationEpoch);
    let interpretation: Interpretation;
    let source: "llm" | "menu";
    try {
      interpretation = await deps.interpreter.interpret(task.body, {
        state: convo,
        apprentice,
        competencies,
        turns,
        now,
      });
      source = "llm";
    } catch (error) {
      if (!(error instanceof InterpreterUnavailable)) throw error;
      interpretation = menuModeInterpret(task.body, convo, competencies);
      source = "menu";
    }

    // 4 validate — model output is a proposal; anything unreal is dropped here
    const slots = validateSlots(interpretation.slots, competencies, apprentice.timezone, now);

    // 5 decide — the only place the next state and the reply are chosen
    const handler = resolveHandler(convo, interpretation);
    const outcome = handler.decide(convo, interpretation, slots, competencies, now);

    // decide() never greets: personalization would put apprentice data in the
    // pure state machine, so the engine prefixes it instead (§5.2 step 8).
    const reply = isFirstTurn
      ? `Hi ${apprentice.name} — you're enrolled in ${apprentice.programName}.\n${outcome.reply}`
      : outcome.reply;

    // 6 side effect — BEFORE step 7, deliberately. If the write fails, state is
    // not advanced to `submitted`, so the task retry re-runs safely under the
    // same idempotency key. Reordering these two silently loses submissions.
    if (outcome.sideEffect === "submit") {
      await deps.submissions.write(toSubmission(task.apprenticeId, outcome.next));
    }

    // 7 persist — the conversation plus this turn's two audit records
    await deps.session.save(outcome.next, [
      {
        messageSid: task.messageSid,
        direction: "inbound",
        body: task.body,
        receivedAt: now,
        interpretation,
        source,
      } satisfies MessageRecord,
      {
        messageSid: `${task.messageSid}:reply`,
        direction: "outbound",
        body: reply,
        receivedAt: now,
      } satisfies MessageRecord,
    ]);

    // 8 reply
    await deps.responder.send(apprentice.phoneE164, reply);

    return { kind: "handled" };
  } finally {
    // 9 release — always. A crash mid-turn must not wedge the conversation for
    // the life of the lease.
    await deps.session.release(task.apprenticeId);
  }
}
