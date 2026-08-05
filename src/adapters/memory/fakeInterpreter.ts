// Stand-ins for the LLM. FakeInterpreter replays canned interpretations so
// engine tests are deterministic; UnavailableInterpreter is the outage that
// drives the engine into menu mode.

import type {
  Apprentice,
  Conversation,
  Interpretation,
  Interpreter,
  MessageRecord,
} from "../../domain/types.js";
import { InterpreterUnavailable } from "../../domain/types.js";

export interface InterpretCall {
  body: string;
  state: Conversation;
  turns: MessageRecord[];
}

export class FakeInterpreter implements Interpreter {
  /** Every call in order — lets tests assert what context the engine handed over. */
  readonly calls: InterpretCall[] = [];

  constructor(private readonly script: Record<string, Interpretation>) {}

  async interpret(
    body: string,
    state: Conversation,
    _appr: Apprentice,
    turns: MessageRecord[],
  ): Promise<Interpretation> {
    this.calls.push({ body, state, turns });
    const interpretation = this.script[body];
    // Deliberately strict: returning a default here would let a test pass on
    // input nobody meant to exercise.
    if (!interpretation) throw new Error(`no scripted interpretation for: ${body}`);
    return structuredClone(interpretation);
  }
}

export class UnavailableInterpreter implements Interpreter {
  async interpret(
    _body: string,
    _state: Conversation,
    _appr: Apprentice,
    _turns: MessageRecord[],
  ): Promise<Interpretation> {
    throw new InterpreterUnavailable();
  }
}
