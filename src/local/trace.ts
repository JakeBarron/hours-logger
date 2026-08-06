// A trace of the whole path a message takes: what was typed, what was sent to
// the model, what came back, and what the store ended up holding. Written out
// on /quit so the run can be read afterwards.
//
// This lives in src/local/ deliberately. It is a demo affordance for seeing
// inside the system, not a production logging strategy — nothing in the engine
// or the adapters knows it exists. The model call is captured by wrapping the
// ChatClient the interpreter already accepts, so the interpreter needs no tap
// of its own.

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ChatClient } from "../adapters/llm/interpreter.js";
import type { Conversation, MessageRecord, Submission } from "../domain/types.js";

export interface TurnRecord {
  input: string;
  reply: string[];
  conversation: Conversation | undefined;
  submissions: Submission[];
  log: MessageRecord[];
}

interface ModelCall {
  request: unknown;
  response: unknown;
}

export interface Tracer {
  recordTurn(record: TurnRecord): void;
  /** Wrap the interpreter's client so this turn's request and response are kept. */
  wrap(client: ChatClient): ChatClient;
  render(): string;
  startedAt: string;
}

export function createTracer({ clock = Date.now }: { clock?: () => number } = {}): Tracer {
  const startedAt = new Date(clock()).toISOString();
  const entries: (TurnRecord & { at: string; call: ModelCall | undefined })[] = [];
  // Filled by the wrapped client during a turn, then consumed by recordTurn —
  // so a turn that made no call (menu mode) reports none rather than
  // inheriting the previous turn's.
  let pending: ModelCall | undefined;

  return {
    startedAt,

    wrap(client) {
      return {
        chat: {
          completions: {
            async create(params) {
              const response = await client.chat.completions.create(params);
              pending = { request: params, response };
              return response;
            },
          },
        },
      };
    },

    recordTurn(record) {
      entries.push({ ...record, at: new Date(clock()).toISOString(), call: pending });
      pending = undefined;
    },

    render() {
      return [
        "hours-logger — conversation trace",
        `started: ${startedAt}`,
        `turns:   ${entries.length}`,
        "",
        ...entries.map(renderTurn),
      ].join("\n");
    },
  };
}

function renderTurn(
  entry: TurnRecord & { at: string; call: ModelCall | undefined },
  index: number,
): string {
  return [
    `${"=".repeat(72)}`,
    `turn ${index + 1}  @ ${entry.at}`,
    "=".repeat(72),
    "",
    section("1. INPUT — what the apprentice typed", entry.input),
    section(
      "2. SENT TO MODEL — the whole prompt, exactly as the model saw it",
      entry.call ? json(entry.call.request) : "(no model call — menu mode, or a meta command)",
    ),
    section(
      "3. MODEL RESPONSE — raw, before any narrowing",
      entry.call ? json(entry.call.response) : "(no model call)",
    ),
    section("4. REPLY — what was sent back", entry.reply.join("\n")),
    section("5. STORED — the conversation document", json(entry.conversation)),
    section("6. STORED — the message log with its interpretations", json(entry.log)),
    section("7. STORED — submissions written", json(entry.submissions)),
  ].join("\n");
}

function section(heading: string, body: string): string {
  return `${heading}\n${indent(body)}\n`;
}

const indent = (text: string): string =>
  text
    .split("\n")
    .map((line) => `    ${line}`)
    .join("\n");

const json = (value: unknown): string => JSON.stringify(value ?? null, null, 2);

/** Write the trace to a timestamped file, creating the directory if needed. */
export async function writeTrace(tracer: Tracer, directory: string): Promise<string> {
  await mkdir(directory, { recursive: true });
  // Colons are legal on POSIX and not on Windows, and are awkward to type
  // either way — swap them out of the ISO stamp.
  const stamp = tracer.startedAt.replace(/:/g, "-").replace(/\..+$/, "");
  const path = join(directory, `trace-${stamp}.txt`);
  await writeFile(path, `${tracer.render()}\n`, "utf8");
  return path;
}
