// `npm run dev` — the demo. Readline in, replies out; every decision about
// what to print lives in demo.ts, which is why this file has no tests and
// needs none.
//
// The interpreter is the only thing that changes with an API key present. If
// there isn't one, the same conversation still works through menu mode — which
// is the fallback path doing its job, not a reduced demo.

import process from "node:process";
import * as readline from "node:readline/promises";
import { UnavailableInterpreter } from "../adapters/memory/fakeInterpreter.js";
import { OpenRouterInterpreter, createOpenRouterClient } from "../adapters/llm/interpreter.js";
import { MARCUS } from "../config/demo.js";
import { loadEnvFiles } from "../config/env.js";
import type { Interpreter } from "../domain/types.js";
import { createDemo } from "./demo.js";
import { createTracer, writeTrace } from "./trace.js";

loadEnvFiles();
const key = process.env.OPENROUTER_API_KEY;
const TRACE_DIR = "logs";
const tracer = createTracer();
// Wrapping the client is how the model request and response get captured
// without the interpreter knowing anything about tracing.
const interpreter: Interpreter = key
  ? new OpenRouterInterpreter(tracer.wrap(createOpenRouterClient()))
  : new UnavailableInterpreter();

const banner = key
  ? `Texting as ${MARCUS.name} (${MARCUS.phoneE164}). Type anything — e.g. "log 8 hrs panel wiring yesterday".`
  : [
      `Texting as ${MARCUS.name} (${MARCUS.phoneE164}).`,
      "No OPENROUTER_API_KEY, so the interpreter is unavailable and the system has",
      "degraded to menu mode: reply with digits, YES or NO. This is the fallback",
      "path, not a limited demo — put a key in .env or local.env for free text.",
    ].join("\n");

async function main(): Promise<void> {
  const { handle } = createDemo({ interpreter, tracer });
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

  console.log(banner);
  console.log("Type /help for commands.\n");

  // The async iterator, not rl.question(): it pauses the stream while a turn is
  // being handled, so piped input isn't dropped, and it ends cleanly on EOF.
  //
  // Prompting has to be guarded. A turn takes as long as the model does, and
  // piped input reaches EOF during that wait — so by the time we prompt for the
  // next line the interface can already be closed, and prompting a closed
  // interface throws ERR_USE_AFTER_CLOSE mid-conversation.
  let open = true;
  rl.on("close", () => {
    open = false;
  });
  const prompt = () => {
    if (open) rl.prompt();
  };

  rl.setPrompt("you> ");
  prompt();
  try {
    for await (const input of rl) {
      const turn = await handle(input);
      // One block per turn: a multi-line reply is still one text message.
      if (turn.lines.length > 0) console.log(`bot> ${turn.lines.join("\n")}\n`);
      if (turn.quit) break;
      prompt();
    }
  } finally {
    rl.close();
    // In `finally` so a Ctrl-D or a crash still leaves the trace behind —
    // the run you most want to read is usually the one that went wrong.
    console.log(`Trace written to ${await writeTrace(tracer, TRACE_DIR)}`);
  }
}

await main();
