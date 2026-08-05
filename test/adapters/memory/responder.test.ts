// The responder is the system's only outbound edge. The capturing fake lets
// tests assert on reply copy and lets the REPL print it.

import { expect, test } from "vitest";
import { CapturingResponder } from "../../../src/adapters/memory/responder.js";

test("captures what was sent, and to whom", async () => {
  const responder = new CapturingResponder();

  await responder.send("+15125550142", "Panel wiring — how many hours?");

  expect(responder.sent).toEqual([
    { phoneE164: "+15125550142", body: "Panel wiring — how many hours?" },
  ]);
});

test("keeps replies in send order across a conversation", async () => {
  const responder = new CapturingResponder();

  await responder.send("+15125550142", "first");
  await responder.send("+15125550142", "second");

  expect(responder.sent.map((m) => m.body)).toEqual(["first", "second"]);
});

test("calls onSend so the REPL can print replies as they happen", async () => {
  const printed: string[] = [];
  const responder = new CapturingResponder((_phone, body) => printed.push(body));

  await responder.send("+15125550142", "Confirm: 8 hours, Panel wiring.");

  expect(printed).toEqual(["Confirm: 8 hours, Panel wiring."]);
});
