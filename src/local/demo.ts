// The demo, minus the terminal. Everything that decides what appears on screen
// is here so it can be tested; index.ts is readline and nothing else.
//
// This is also the whole composition root: the five in-memory adapters wired to
// the same handleMessage a Cloud Run handler would call. Nothing below this
// file knows it is being driven by a keyboard instead of by SMS.

import { InMemoryApprenticeRepo } from "../adapters/memory/apprenticeRepo.js";
import { CapturingResponder } from "../adapters/memory/responder.js";
import { InMemorySessionStore } from "../adapters/memory/sessionStore.js";
import { InMemorySubmissions } from "../adapters/memory/submissions.js";
import { ELECTRICAL_L2, MARCUS } from "../config/demo.js";
import type { Interpreter, MessageRecord } from "../domain/types.js";
import { handleMessage, type EngineDeps } from "../engine/handleMessage.js";
import type { TurnRecord } from "./trace.js";

// A bounced message is re-enqueued by the caller; here the caller is a person
// waiting at a prompt, so we retry a couple of times and then say so.
const RETRY_WAIT_MS = 750;
const MAX_ATTEMPTS = 3;

export interface DemoOptions {
  interpreter: Interpreter;
  clock?: () => number;
  wait?: (ms: number) => Promise<void>;
  // Optional so the tests that don't care about tracing don't have to know it
  // exists. Only apprentice turns are recorded — a meta command is a question
  // about the demo, not part of the conversation being traced.
  tracer?: { recordTurn(record: TurnRecord): void };
}

export interface DemoTurn {
  lines: string[];
  quit: boolean;
}

export function createDemo({ interpreter, clock = Date.now, wait = sleep, tracer }: DemoOptions) {
  const session = new InMemorySessionStore();
  const submissions = new InMemorySubmissions();
  const responder = new CapturingResponder();
  const deps: EngineDeps = {
    session,
    interpreter,
    responder,
    submissions,
    apprentices: new InMemoryApprenticeRepo([MARCUS], { [MARCUS.programId]: ELECTRICAL_L2 }),
  };

  let messageCount = 0;
  let repliesRead = 0;

  /** Whatever the responder sent during the turn just processed. */
  const newReplies = (): string[] => {
    const fresh = responder.sent.slice(repliesRead).map((m) => m.body);
    repliesRead = responder.sent.length;
    return fresh;
  };

  async function send(body: string): Promise<DemoTurn> {
    // One sid per turn: reusing one would make this message indistinguishable
    // from a provider retry of the previous one.
    const task = {
      apprenticeId: MARCUS.id,
      messageSid: `SM-local-${++messageCount}`,
      body,
      receivedAt: clock(),
    };

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const result = await handleMessage(deps, task);
      if (result.kind === "handled") {
        const reply = newReplies();
        tracer?.recordTurn({
          input: body,
          reply,
          conversation: session.peek(MARCUS.id),
          submissions: submissions.all(),
          log: session.log(MARCUS.id),
        });
        return { lines: reply, quit: false };
      }
      await wait(RETRY_WAIT_MS);
    }
    return {
      lines: ["(that conversation is busy — try again in a moment)"],
      quit: false,
    };
  }

  async function handle(input: string): Promise<DemoTurn> {
    const trimmed = input.trim();
    if (trimmed === "") return { lines: [], quit: false };
    // Meta commands never reach the engine — typing "/state" is a question
    // about the demo, not a message from the apprentice.
    if (trimmed.startsWith("/")) return meta(trimmed);
    return send(trimmed);
  }

  function meta(command: string): DemoTurn {
    switch (command) {
      case "/state": {
        const convo = session.peek(MARCUS.id);
        return lines(convo ? JSON.stringify(convo, null, 2) : "(no conversation yet)");
      }
      case "/submissions": {
        const written = submissions.all();
        return lines(written.length === 0 ? "(none yet)" : JSON.stringify(written, null, 2));
      }
      case "/log": {
        const records = session.log(MARCUS.id);
        return records.length === 0
          ? lines("(nothing logged yet)")
          : { lines: records.map(auditLine), quit: false };
      }
      case "/quit":
        return { lines: ["Bye."], quit: true };
      case "/help":
        return { lines: HELP, quit: false };
      default:
        return { lines: [`Unknown command: ${command}`, ...HELP], quit: false };
    }
  }

  return { handle, session, submissions };
}

// One line per stored MessageRecord. Inbound rows carry the interpretation
// that drove them — that pairing is the compliance trail and the golden-eval
// dataset (invariant 10), so it is the row worth showing, not the reply.
function auditLine(record: MessageRecord): string {
  const arrow = record.direction === "inbound" ? "in " : "out";
  const head = `${arrow} ${JSON.stringify(record.body)}`;
  if (record.interpretation === undefined) return head;
  const { intent, slots } = record.interpretation;
  return `${head}\n     [${record.source}] ${intent} ${JSON.stringify(slots)}`;
}

const HELP = [
  "Commands:",
  "  /state        the conversation the engine is working from",
  "  /log          every message stored, with the interpretation it produced",
  "  /submissions  what has actually been written",
  "  /help         this list",
  "  /quit         exit, writing a full trace of the run to logs/",
  "Anything else is sent as if it were an SMS from Marcus.",
];

const lines = (text: string): DemoTurn => ({ lines: [text], quit: false });

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
