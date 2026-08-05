// Phone → apprentice is the auth mechanism (§3), and competency order is
// load-bearing: the numbered menu and menu-mode's digit parsing map positions
// to competencies on different turns, from different fetches.

import { describe, expect, test } from "vitest";
import { InMemoryApprenticeRepo } from "../../../src/adapters/memory/apprenticeRepo.js";
import { MARCUS, ELECTRICAL_L2 } from "../../../src/config/demo.js";

const repo = () => new InMemoryApprenticeRepo([MARCUS], { [MARCUS.programId]: ELECTRICAL_L2 });

describe("byPhone", () => {
  test("finds the apprentice — this lookup is the authentication", async () => {
    expect(await repo().byPhone(MARCUS.phoneE164)).toEqual(MARCUS);
  });

  test("returns null for an unknown number rather than throwing", async () => {
    // An unknown sender is a normal event at the gateway, not an exception.
    expect(await repo().byPhone("+15550000000")).toBeNull();
  });
});

describe("byId", () => {
  test("finds the apprentice", async () => {
    expect(await repo().byId("marcus")).toEqual(MARCUS);
  });

  test("throws for an unknown id — the engine only ever looks up an id it was given", async () => {
    await expect(repo().byId("nobody")).rejects.toThrow(/nobody/);
  });
});

describe("competencies", () => {
  test("returns the program's competencies in a stable, deterministic order", async () => {
    const r = repo();

    const first = await r.competencies(MARCUS.programId);
    const second = await r.competencies(MARCUS.programId);

    expect(first.map((c) => c.id)).toEqual(["conduit-bending", "panel-wiring", "lockout-tagout"]);
    // A reordering between turns writes the wrong competency to a compliance
    // record: "2" means Panel wiring on the turn the menu was shown and must
    // still mean Panel wiring on the turn the digit arrives.
    expect(second.map((c) => c.id)).toEqual(first.map((c) => c.id));
  });

  test("mutating the returned array cannot reorder the next fetch", async () => {
    const r = repo();
    const first = await r.competencies(MARCUS.programId);

    first.reverse();

    expect((await r.competencies(MARCUS.programId)).map((c) => c.id)).toEqual([
      "conduit-bending",
      "panel-wiring",
      "lockout-tagout",
    ]);
  });

  test("throws for an unknown program rather than returning an empty menu", async () => {
    // An empty menu would render as a competency prompt with no options and
    // strand the conversation with no signal that anything went wrong.
    await expect(repo().competencies("no-such-program")).rejects.toThrow(/no-such-program/);
  });
});
