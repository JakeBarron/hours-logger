// The `interpret` tool: the Interpretation contract (§4) expressed as a tool
// definition. Read it as documentation — the property descriptions are the
// prompt, kept next to the field they govern rather than in a wall of prose.
//
// Forced tool choice plus this schema is the quarantine: the model fills in
// data, and never gets an opportunity to write something a user will read.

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

export function buildInterpretTool() {
  return {
    name: "interpret",
    description:
      "Record your reading of the apprentice's message as structured data. " +
      "You are not replying to them — another component writes every reply.",
    input_schema: {
      type: "object" as const,
      properties: {
        intent: {
          type: "string" as const,
          enum: [...INTENTS],
          description:
            "What the apprentice is doing. Use correct_info — not provide_info — " +
            "whenever the message carries data and the conversation status is " +
            "confirming, including when they also say yes. Use confirm only for a " +
            "bare affirmative. Use unknown if the message doesn't fit the others.",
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
                    description:
                      "An id from the competency list you were given — never a name, " +
                      "and never an id that isn't on that list. Use null when the " +
                      "apprentice amends something without naming which one " +
                      '("actually make it 6"): null lets the system ask which they ' +
                      "meant, whereas a guess silently rewrites the wrong entry.",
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
              description:
                "The date the work was done, as yyyy-mm-dd. Resolve relative dates " +
                '("yesterday", "last Friday") against the apprentice\'s local date ' +
                "and timezone, both given to you. Null when the message says nothing " +
                "about when.",
            },
          },
          required: ["lineItems", "workDate"],
        },
      },
      required: ["intent", "handler", "slots"],
    },
  };
}
