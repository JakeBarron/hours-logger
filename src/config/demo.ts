// Seed data for local runs — the apprentice and program from the README
// transcript, so the demo, the docs, and the test fixtures tell one story.
// This is the only place demo data is defined; nothing here is business logic.

import type { Apprentice, Competency } from "../domain/types.js";

export const MARCUS: Apprentice = {
  id: "marcus",
  phoneE164: "+15125550142",
  name: "Marcus",
  programId: "electrical-l2",
  programName: "Electrical Level 2",
  timezone: "America/Chicago",
  status: "active",
};

// Order is the menu order the README shows: 1) Conduit bending 2) Panel wiring
// 3) Lockout/tagout. Aliases are what an apprentice actually texts.
export const ELECTRICAL_L2: Competency[] = [
  {
    id: "conduit-bending",
    name: "Conduit bending",
    aliases: ["conduit", "bending", "emt"],
    requiredHours: 200,
  },
  {
    id: "panel-wiring",
    name: "Panel wiring",
    aliases: ["panel", "panels", "wiring"],
    requiredHours: 300,
  },
  {
    id: "lockout-tagout",
    name: "Lockout/tagout",
    aliases: ["loto", "lockout", "tagout"],
    requiredHours: 100,
  },
];
