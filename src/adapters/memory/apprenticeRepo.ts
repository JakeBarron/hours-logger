// The in-memory apprentice repo — stands in for the read-only Firestore
// collections (§3). Phone → apprentice is the authentication mechanism.

import type { Apprentice, ApprenticeRepo, Competency } from "../../domain/types.js";

export class InMemoryApprenticeRepo implements ApprenticeRepo {
  constructor(
    private readonly apprentices: Apprentice[],
    private readonly programs: Record<string, Competency[]>,
  ) {}

  async byPhone(phoneE164: string): Promise<Apprentice | null> {
    // An unknown sender is a normal event at the gateway, not an exception.
    return this.apprentices.find((a) => a.phoneE164 === phoneE164) ?? null;
  }

  async byId(id: string): Promise<Apprentice> {
    const apprentice = this.apprentices.find((a) => a.id === id);
    // The engine only looks up an id it was just given by byPhone, so a miss
    // is a wiring bug and should be loud.
    if (!apprentice) throw new Error(`unknown apprentice: ${id}`);
    return apprentice;
  }

  async competencies(programId: string): Promise<Competency[]> {
    const competencies = this.programs[programId];
    // An empty menu would render as a competency prompt with no options and
    // strand the conversation with no signal that anything went wrong.
    if (!competencies) throw new Error(`unknown program: ${programId}`);
    // Copied because order is load-bearing: the numbered menu and menu-mode's
    // digit parsing map positions to competencies across different turns.
    return [...competencies];
  }
}
