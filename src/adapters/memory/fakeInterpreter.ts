// Stand-ins for the LLM. FakeInterpreter replays canned interpretations so
// engine tests are deterministic; UnavailableInterpreter is the outage that
// drives the engine into menu mode.

import type { InterpretContext, Interpretation, Interpreter } from "../../domain/types.js";
import { InterpreterUnavailable } from "../../domain/types.js";

export interface InterpretCall {
  body: string;
  context: InterpretContext;
}

export class FakeInterpreter implements Interpreter {
  /** Every call in order — lets tests assert what context the engine handed over. */
  readonly calls: InterpretCall[] = [];

  constructor(private readonly script: Record<string, Interpretation>) {}

  async interpret(body: string, context: InterpretContext): Promise<Interpretation> {
    this.calls.push({ body, context });
    const interpretation = this.script[body];
    // Deliberately strict: returning a default here would let a test pass on
    // input nobody meant to exercise.
    if (!interpretation) throw new Error(`no scripted interpretation for: ${body}`);
    return structuredClone(interpretation);
  }
}

export class UnavailableInterpreter implements Interpreter {
  async interpret(_body: string, _context: InterpretContext): Promise<Interpretation> {
    throw new InterpreterUnavailable();
  }
}
