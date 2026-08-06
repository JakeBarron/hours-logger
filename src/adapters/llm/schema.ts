// The `interpret` tool: the Interpretation contract (§4) expressed as a tool
// definition. Read it as documentation — the property descriptions are the
// prompt, kept next to the field they govern rather than in a wall of prose.
//
// Forced tool choice plus this schema is the quarantine: the model fills in
// data, and never gets an opportunity to write something a user will read.
//
// The outer shape is OpenAI's `function` tool, which is what OpenRouter
// speaks. The schema inside is ordinary JSON Schema and carries no provider's
// fingerprints — swapping providers means changing the wrapper, not the rules.

import type { Intent } from "../../domain/types.js";
import { handlerNames } from "../../handlers/registry.js";

export const INTENTS = [
  "provide_info",
  "correct_info",
  "confirm",
  "cancel",
  "restart",
  "help",
  "unknown",
] as const;

// Compile-time proof that the enum above covers the Intent union: add an intent
// to types.ts without adding it here and this line stops type-checking.
const _everyIntentIsListed: (typeof INTENTS)[number] extends Intent
  ? Intent extends (typeof INTENTS)[number]
    ? true
    : never
  : never = true;
void _everyIntentIsListed;

// State the default first, then the exception. An earlier version led with the
// confirming-state rule and emphasised it hard; the model then reached for
// correct_info on any message carrying data, including the very first one.
const INTENT_DESCRIPTION =
  "What the apprentice is doing, given the conversation status you were given:\n" +
  "- provide_info: supplying hours, a competency or a date while the status is " +
  "gathering. This is the usual case, including a first message that happens to " +
  "carry everything at once.\n" +
  "- correct_info: amending the entry. Use this for any message carrying data " +
  "while the status is confirming — even if they also say yes — because that is " +
  "a change to something already shown back to them.\n" +
  "- confirm: a bare affirmative with no new data.\n" +
  "- cancel / restart: they want to stop, or start the entry over.\n" +
  "- help: they are asking what to do.\n" +
  "- unknown: none of the above fits.";

const COMPETENCY_ID_DESCRIPTION =
  "An id from the competency list you were given — never a name, and never an " +
  "id that isn't on that list. Use null when the apprentice amends something " +
  'without naming which one ("actually make it 6"): null lets the system ask ' +
  "which they meant, whereas a guess silently rewrites the wrong entry.";

const WORK_DATE_DESCRIPTION =
  "The date the work was done, as yyyy-mm-dd. Resolve relative dates " +
  '("yesterday", "last Friday") against the apprentice\'s local date and ' +
  "timezone, both given to you. Null when the message says nothing about when.";

export function buildInterpretTool() {
  return {
    type: "function" as const,
    function: {
      name: "interpret",
      description:
        "Record your reading of the apprentice's message as structured data. " +
        "You are not replying to them — another component writes every reply.",
      parameters: {
        type: "object" as const,
        properties: {
          intent: {
            type: "string" as const,
            enum: [...INTENTS],
            description: INTENT_DESCRIPTION,
          },
          handler: {
            type: ["string", "null"] as const,
            enum: [...handlerNames, null],
            description:
              "Which conversation this belongs to, or null if you can't tell. " +
              "Null is safe: an in-progress conversation keeps its own handler.",
          },
          slots: {
            type: "object" as const,
            properties: {
              lineItems: {
                type: "array" as const,
                description:
                  "One entry per competency the message refers to. Empty when the " +
                  "message carries no hours or competency at all.",
                items: {
                  type: "object" as const,
                  properties: {
                    competencyId: {
                      type: ["string", "null"] as const,
                      description: COMPETENCY_ID_DESCRIPTION,
                    },
                    hours: {
                      type: ["number", "null"] as const,
                      description:
                        "Hours worked on this competency. Null when they named the " +
                        "competency but not the hours yet.",
                    },
                  },
                  required: ["competencyId", "hours"],
                },
              },
              workDate: {
                type: ["string", "null"] as const,
                description: WORK_DATE_DESCRIPTION,
              },
            },
            required: ["lineItems", "workDate"],
          },
        },
        required: ["intent", "handler", "slots"],
      },
    },
  };
}
