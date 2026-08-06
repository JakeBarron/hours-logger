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
import { OpenRouterInterpreter } from "../adapters/llm/interpreter.js";
import { MARCUS } from "../config/demo.js";
import type { Interpreter } from "../domain/types.js";
import { createDemo } from "./demo.js";

const key = process.env.OPENROUTER_API_KEY;
const interpreter: Interpreter = key ? new OpenRouterInterpreter() : new UnavailableInterpreter();

const banner = key
  ? `Texting as ${MARCUS.name} (${MARCUS.phoneE164}). Type anything — e.g. "log 8 hrs panel wiring yesterday".`
  : [
      `Texting as ${MARCUS.name} (${MARCUS.phoneE164}).`,
      "No OPENROUTER_API_KEY, so the interpreter is unavailable and the system has",
      "degraded to menu mode: reply with digits, YES or NO. This is the fallback",
      "path, not a limited demo — set a key in .env to use free text.",
    ].join("\n");

async function main(): Promise<void> {
  const { handle } = createDemo({ interpreter });
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

  console.log(banner);
  console.log("Type /help for commands.\n");

  // The async iterator, not rl.question(): it pauses the stream while a turn is
  // being handled, so piped input isn't dropped, and it ends cleanly on EOF.
  rl.setPrompt("you> ");
  rl.prompt();
  try {
    for await (const input of rl) {
      const turn = await handle(input);
      // One block per turn: a multi-line reply is still one text message.
      if (turn.lines.length > 0) console.log(`bot> ${turn.lines.join("\n")}\n`);
      if (turn.quit) break;
      rl.prompt();
    }
  } finally {
    rl.close();
  }
}

await main();
