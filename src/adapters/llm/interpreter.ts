// The only non-deterministic component in the system (§5.5). One model call
// per inbound message, forced onto the `interpret` tool, and everything it
// returns is narrowed to the Interpretation shape before it leaves this file.
//
// It decides nothing. The reply, the next state, and the write are all chosen
// downstream by decide(), from data this file produced and validateSlots()
// then filtered.
//
// Provider: OpenRouter, which speaks the OpenAI chat-completions API — hence
// the OpenAI SDK pointed at a different base URL. Nothing outside this file
// knows or cares: the engine sees the Interpreter port and nothing else.

import process from "node:process";
import OpenAI from "openai";
import type {
  HandlerName,
  Intent,
  InterpretContext,
  Interpretation,
  Interpreter,
  MessageRecord,
  ProposedLineItem,
} from "../../domain/types.js";
import { InterpreterUnavailable } from "../../domain/types.js";
import { handlerNames } from "../../handlers/registry.js";
import { INTENTS, buildInterpretTool } from "./schema.js";

const BASE_URL = "https://openrouter.ai/api/v1";
const MODEL = "openai/gpt-4o-mini"; // §5.5: small/fast tier — this is a parse, not a reasoning task
const MAX_TOKENS = 400;
const TIMEOUT_MS = 2_500; // the latency budget (§7) leaves the model ~2s
const MAX_RETRIES = 1;

// Only the one call this adapter makes — narrower than the full SDK client, so
// tests can supply a stand-in without a network or an API key.
export interface ChatClient {
  chat: {
    completions: {
      create(
        params: OpenAI.ChatCompletionCreateParamsNonStreaming,
      ): Promise<OpenAI.ChatCompletion>;
    };
  };
}

/** The real client, exported so callers can decorate it (see src/local/trace.ts). */
export function createOpenRouterClient(): ChatClient {
  return new OpenAI({
    baseURL: BASE_URL,
    apiKey: process.env.OPENROUTER_API_KEY,
    timeout: TIMEOUT_MS,
    maxRetries: MAX_RETRIES,
  });
}

export class OpenRouterInterpreter implements Interpreter {
  private readonly client: ChatClient;

  constructor(client?: ChatClient) {
    this.client = client ?? createOpenRouterClient();
  }

  async interpret(body: string, context: InterpretContext): Promise<Interpretation> {
    let completion: OpenAI.ChatCompletion;
    try {
      completion = await this.client.chat.completions.create({
        model: MODEL,
        max_tokens: MAX_TOKENS,
        temperature: 0, // the same message must interpret the same way twice
        messages: [
          { role: "system", content: systemPrompt(context) },
          ...transcript(context.turns),
          { role: "user", content: body },
        ],
        tools: [buildInterpretTool()],
        tool_choice: { type: "function", function: { name: "interpret" } },
      });
    } catch (error) {
      if (isOutage(error)) throw new InterpreterUnavailable(String(error));
      // Everything else — a malformed schema, a bad key, a retired model — is
      // our bug. Falling back to menu mode here would hide a permanently
      // broken interpreter behind a demo that still appears to work.
      throw error;
    }

    const call = completion.choices[0]?.message?.tool_calls?.[0];
    // Forced tool choice makes an absent call all but unreachable; "all but"
    // is why the fallback is an unknown intent rather than a thrown error.
    return toInterpretation(parseArguments(call));
  }
}

// Tool arguments arrive as a STRING the model wrote, so they can be truncated
// or malformed in ways a native tool-use block never is. Unparseable is just
// another kind of unusable output, and degrades the same way.
function parseArguments(call: OpenAI.ChatCompletionMessageToolCall | undefined): unknown {
  if (call === undefined || !("function" in call)) return undefined;
  try {
    return JSON.parse(call.function.arguments);
  } catch {
    return undefined;
  }
}

// An outage is the model being unreachable or overloaded — nothing else.
// Anything that isn't the SDK reporting a transport or server failure is our
// own bug, and menu mode would hide it behind a demo that still works.
function isOutage(error: unknown): boolean {
  if (error instanceof OpenAI.APIConnectionError) return true; // includes timeouts
  if (!(error instanceof OpenAI.APIError)) return false;
  return error.status === undefined || error.status === 429 || error.status >= 500;
}

// ── Prompt assembly (§5.5) — rebuilt per message; the interpreter is stateless ──

function systemPrompt({ state, apprentice, competencies, now }: InterpretContext): string {
  return [
    "You read one SMS from an apprentice logging on-the-job training hours and " +
      "record what it means, using the interpret tool. You never reply to the " +
      "apprentice and never decide what happens next — deterministic code does " +
      "both, from what you record. Proposing something impossible is safe: it is " +
      "checked against real program data and dropped. Guessing which entry someone " +
      "meant is not.",
    "",
    `Apprentice: ${apprentice.name}, enrolled in ${apprentice.programName}.`,
    // The engine's clock, not the wall clock: the model resolves "yesterday"
    // against exactly the date validateSlots will check the answer against.
    `Today is ${localToday(apprentice.timezone, now)} in their timezone (${apprentice.timezone}).`,
    "",
    "Competencies in their program — the only ids that exist:",
    ...competencies.map((c) => `- ${c.id} (${c.name}; also called: ${c.aliases.join(", ")})`),
    "",
    `Conversation status: ${state.status}.`,
    `Draft so far: ${JSON.stringify(state.draft)}`,
  ].join("\n");
}

// Same computation validateSlots uses, so the two can't disagree about "today".
function localToday(timezone: string, now: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(new Date(now));
}

// Earlier turns become ordinary conversation so the model reads them the way it
// reads any history. A six-record window can begin mid-turn, on a reply — drop
// those, because a transcript must start with the apprentice.
function transcript(turns: MessageRecord[]): OpenAI.ChatCompletionMessageParam[] {
  const firstInbound = turns.findIndex((turn) => turn.direction === "inbound");
  if (firstInbound === -1) return [];
  return turns.slice(firstInbound).map((turn) =>
    turn.direction === "inbound"
      ? { role: "user" as const, content: turn.body }
      : { role: "assistant" as const, content: turn.body },
  );
}

// ── Narrowing: shape is guaranteed here, meaning is checked by validateSlots ──

export function toInterpretation(raw: unknown): Interpretation {
  const input = isRecord(raw) ? raw : {};
  const slots = isRecord(input.slots) ? input.slots : {};

  const lineItems = Array.isArray(slots.lineItems) ? slots.lineItems.filter(isProposedLineItem) : [];
  const workDate = typeof slots.workDate === "string" ? slots.workDate : undefined;

  return {
    intent: asIntent(input.intent),
    handler: asHandler(input.handler),
    // The schema requires workDate, so "no date" arrives as null; the domain
    // says the same thing by leaving the key off.
    slots: workDate === undefined ? { lineItems } : { lineItems, workDate },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asIntent(value: unknown): Intent {
  // An intent nobody implemented is indistinguishable from noise; both are
  // handled by the same rule, so both become "unknown".
  return INTENTS.includes(value as Intent) ? (value as Intent) : "unknown";
}

function asHandler(value: unknown): HandlerName | null {
  return handlerNames.includes(value as HandlerName) ? (value as HandlerName) : null;
}

function isProposedLineItem(value: unknown): value is ProposedLineItem {
  if (!isRecord(value)) return false;
  const idOk = typeof value.competencyId === "string" || value.competencyId === null;
  const hoursOk = typeof value.hours === "number" || value.hours === null;
  return idOk && hoursOk;
}
