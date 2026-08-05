// The capturing responder — the system's outbound edge in tests and the REPL.
// Tests assert on `sent`; the REPL passes `onSend` to print replies live.

import type { Responder } from "../../domain/types.js";

export interface SentMessage {
  phoneE164: string;
  body: string;
}

export class CapturingResponder implements Responder {
  readonly sent: SentMessage[] = [];

  constructor(private readonly onSend?: (phoneE164: string, body: string) => void) {}

  async send(phoneE164: string, body: string): Promise<void> {
    this.sent.push({ phoneE164, body });
    this.onSend?.(phoneE164, body);
  }
}
