// Tests for the state machine (tech-spec §5.3, rules R1–R10) — written before
// the implementation. Domain purity means no mocks and no clock reads.
// R9 (session expiry) is deliberately absent: freshIfExpired runs in the
// engine (step 2) before decide() ever sees the conversation.
import { describe, expect, it } from "vitest";
import type { Conversation, Draft, Interpretation } from "../../src/domain/types.js";
import { decide } from "../../src/domain/decide.js";
import {
  COMPETENCIES,
  NOW,
  base,
  confirm,
  confirming,
  correctInfo,
  gathering,
  intent,
  provideInfo,
  submitted,
  validated,
} from "./builders.js";

const run = (convo: Conversation, interp: Interpretation, now = NOW) =>
  decide(convo, interp, validated(interp.slots), COMPETENCIES, now);

// Drafts at each stage of the README conversation.
const PANEL_PENDING: Draft = { lineItems: [{ competencyId: "panel-wiring", hours: null }] };
const PANEL_8: Draft = { lineItems: [{ competencyId: "panel-wiring", hours: 8 }] };
const COMPLETE: Draft = { ...PANEL_8, workDate: "2026-07-26" };
const SPLIT: Draft = {
  lineItems: [
    { competencyId: "conduit-bending", hours: 4 },
    { competencyId: "panel-wiring", hours: 4 },
  ],
  workDate: "2026-07-26",
};

describe("R1 cancel/restart → fresh conversation from anywhere", () => {
  it.each([
    { label: "gathering + cancel", convo: gathering(PANEL_8), name: "cancel" as const },
    { label: "confirming + cancel", convo: confirming(COMPLETE), name: "cancel" as const },
    { label: "confirming + restart", convo: confirming(COMPLETE), name: "restart" as const },
  ])("$label", ({ convo, name }) => {
    const out = run(convo, intent(name));
    expect(out.next).toEqual(base()); // empty draft, revision 0, activeHandler null
    expect(out.sideEffect).toBeUndefined();
    expect(out.reply).toMatch(/starting over/i);
  });

  it("submitted + cancel starts fresh but must NOT imply the submission was cancelled", () => {
    const out = run(submitted(), intent("cancel"));
    expect(out.next).toEqual(base());
    expect(out.sideEffect).toBeUndefined();
    expect(out.reply).toMatch(/already submitted/i);
    expect(out.reply).not.toMatch(/starting over/i);
  });
});

describe("R2 help → contextual help, state unchanged", () => {
  it("gathering: explains what to text and lists the competencies", () => {
    const convo = gathering(PANEL_PENDING);
    const out = run(convo, intent("help"));
    expect(out.next).toEqual(convo);
    expect(out.reply).toContain("Conduit bending");
  });

  it("confirming: points at the pending YES", () => {
    const convo = confirming(COMPLETE);
    const out = run(convo, intent("help"));
    expect(out.next).toEqual(convo);
    expect(out.reply).toContain("YES");
  });

  it("submitted: says the entry is already in", () => {
    const convo = submitted();
    const out = run(convo, intent("help"));
    expect(out.next).toEqual(convo);
    expect(out.reply).toMatch(/submitted/i);
  });
});

describe("R3 gathering: merge, then ask the highest-priority missing slot", () => {
  it("pending hours outrank the missing date", () => {
    const out = run(gathering(), provideInfo({ lineItems: [{ competencyId: "lockout-tagout", hours: null }] }));
    expect(out.reply).toBe("Lockout/tagout — how many hours?");
  });

  it("no line items → the numbered competency menu", () => {
    const out = run(gathering(), provideInfo({ workDate: "2026-07-26" }));
    expect(out.reply).toBe("Which competency? 1) Conduit bending 2) Panel wiring 3) Lockout/tagout");
  });

  it("only the date left → asks for it, and the merge stuck", () => {
    const out = run(gathering(), provideInfo({ lineItems: [{ competencyId: "conduit-bending", hours: 4 }] }));
    expect(out.reply).toBe("What date is this for?");
    expect(out.next.draft.lineItems).toEqual([{ competencyId: "conduit-bending", hours: 4 }]);
  });

  it("correct_info mid-gathering merges too — people amend before confirming", () => {
    const out = run(gathering(PANEL_8), correctInfo({ lineItems: [{ competencyId: "panel-wiring", hours: 6 }] }));
    expect(out.next.draft.lineItems).toEqual([{ competencyId: "panel-wiring", hours: 6 }]);
    expect(out.reply).toBe("What date is this for?");
  });
});

describe("R4 gathering: nothing missing after merge → confirming", () => {
  it("renders hours, competency name, and a human-readable date", () => {
    const out = run(gathering(PANEL_8), provideInfo({ workDate: "2026-07-26" }));
    expect(out.next.status).toBe("confirming");
    for (const part of ["8 hours", "Panel wiring", "Sunday", "July 26", "YES"]) {
      expect(out.reply).toContain(part);
    }
  });

  it("renders a multi-item split with a plus", () => {
    const out = run(gathering({ lineItems: SPLIT.lineItems }), provideInfo({ workDate: "2026-07-26" }));
    expect(out.reply).toContain("4 hours Conduit bending + 4 hours Panel wiring");
  });

  it("one-shot: everything in a single message goes straight to confirming", () => {
    const out = run(gathering(), provideInfo({ lineItems: [{ competencyId: "panel-wiring", hours: 8 }], workDate: "2026-07-26" }));
    expect(out.next.status).toBe("confirming");
  });

  it("the same one-shot path completes a partially-filled draft", () => {
    const out = run(gathering(PANEL_PENDING), provideInfo({ lineItems: [{ competencyId: "panel-wiring", hours: 8 }], workDate: "2026-07-26" }));
    expect(out.next.status).toBe("confirming");
  });
});

describe("R5 confirming + confirm → submit (the only side effect)", () => {
  it("advances to submitted with the submit side effect and a success reply", () => {
    const out = run(confirming(COMPLETE), confirm());
    expect(out.next.status).toBe("submitted");
    expect(out.sideEffect).toBe("submit");
    expect(out.reply).toContain("Submitted for approval");
    // The idempotency key inputs must be stable across the write.
    expect(out.next.draftRevision).toBe(0);
    expect(out.next.conversationEpoch).toBe(NOW);
  });

  it("defensive guard: an incomplete draft never submits — falls back to gathering", () => {
    const out = run(confirming(PANEL_PENDING), confirm());
    expect(out.sideEffect).toBeUndefined();
    expect(out.next.status).toBe("gathering");
    expect(out.reply).toContain("how many hours");
  });
});

describe("R6 confirming + correct_info → merge, bump revision", () => {
  it("8 → 6 re-renders the confirmation with a new revision", () => {
    const out = run(confirming(COMPLETE), correctInfo({ lineItems: [{ competencyId: "panel-wiring", hours: 6 }] }));
    expect(out.next.status).toBe("confirming");
    expect(out.next.draftRevision).toBe(1);
    expect(out.reply).toContain("6 hours");
  });

  it("a correction that adds a pending item returns to gathering and asks", () => {
    const out = run(confirming(COMPLETE), correctInfo({ lineItems: [{ competencyId: "lockout-tagout", hours: null }] }));
    expect(out.next.status).toBe("gathering");
    expect(out.next.draftRevision).toBe(1);
    expect(out.reply).toBe("Lockout/tagout — how many hours?");
  });
});

describe("R7 confirming + anything else → re-prompt, state unchanged", () => {
  it("unknown intent leaves the pending confirmation standing", () => {
    const convo = confirming(COMPLETE);
    const out = run(convo, intent("unknown"));
    expect(out.next).toEqual(convo);
    expect(out.reply).toBe("Reply YES to submit, or tell me what to change.");
  });
});

describe("R8 submitted + anything → fresh conversation", () => {
  it("a new message after submission starts over with an acknowledgment", () => {
    const out = run(submitted(), provideInfo({}));
    expect(out.next).toEqual(base());
    expect(out.reply).toMatch(/already submitted/i);
  });

  // THE compliance test: a double-texted YES must never submit twice.
  it("double YES: the second confirm produces NO side effect and a fresh epoch", () => {
    const first = run(confirming(COMPLETE), confirm());
    expect(first.sideEffect).toBe("submit");

    const later = NOW + 60_000;
    const second = run(first.next, confirm(), later);
    expect(second.sideEffect).toBeUndefined();
    expect(second.reply).toMatch(/already submitted/i);
    expect(second.next.status).toBe("gathering");
    expect(second.next.draftRevision).toBe(0);
    expect(second.next.conversationEpoch).toBe(later); // new epoch → new idempotency keys
  });
});

describe("R10 untargeted correction against a multi-item draft", () => {
  it("asks which item was meant, naming both; the ambiguous item is not applied", () => {
    const convo = confirming(SPLIT);
    const out = run(convo, correctInfo({ lineItems: [{ competencyId: null, hours: 6 }] }));
    expect(out.next.status).toBe("confirming");
    expect(out.next.draft).toEqual(SPLIT);
    // The shown confirmation is now stale — a later YES must use a fresh key.
    expect(out.next.draftRevision).toBe(1);
    expect(out.reply).toContain("Conduit bending");
    expect(out.reply).toContain("Panel wiring");
    expect(out.reply).toMatch(/which/i);
  });

  it("merges everything that rode along with the ambiguous item — a workDate is not lost", () => {
    const convo = confirming(SPLIT);
    const out = run(
      convo,
      correctInfo({ lineItems: [{ competencyId: null, hours: 6 }], workDate: "2026-07-25" }),
    );
    expect(out.next.draft.workDate).toBe("2026-07-25"); // kept
    expect(out.next.draft.lineItems).toEqual(SPLIT.lineItems); // untargeted still skipped
    expect(out.reply).toMatch(/which/i);
  });

  it("fires in gathering too, not just confirming", () => {
    const out = run(
      gathering({ lineItems: SPLIT.lineItems }),
      provideInfo({ lineItems: [{ competencyId: null, hours: 6 }] }),
    );
    expect(out.next.status).toBe("gathering");
    expect(out.next.draftRevision).toBe(0); // gathering merges never bump
    expect(out.reply).toMatch(/which/i);
  });

  it("guard matches applySlots: a targeted NEW item arriving with an untargeted one is ambiguous", () => {
    // Draft has one item, but the same message adds a second — after the
    // targeted merge two items exist, so "make it 6" has two possible targets.
    const out = run(
      gathering(PANEL_8),
      provideInfo({
        lineItems: [
          { competencyId: "conduit-bending", hours: 4 },
          { competencyId: null, hours: 6 },
        ],
      }),
    );
    expect(out.reply).toMatch(/which/i);
    expect(out.next.draft.lineItems).toEqual([
      { competencyId: "panel-wiring", hours: 8 }, // NOT silently rewritten to 6
      { competencyId: "conduit-bending", hours: 4 },
    ]);
  });

  it("a single-item draft is unambiguous — untargeted hours just apply", () => {
    const out = run(gathering(PANEL_PENDING), provideInfo({ lineItems: [{ competencyId: null, hours: 8 }] }));
    expect(out.next.draft.lineItems).toEqual([{ competencyId: "panel-wiring", hours: 8 }]);
  });

  it('the README headline: "Actually make it 6" on a single-item confirmation', () => {
    const out = run(confirming(COMPLETE), correctInfo({ lineItems: [{ competencyId: null, hours: 6 }] }));
    expect(out.next.status).toBe("confirming");
    expect(out.next.draftRevision).toBe(1);
    expect(out.next.draft.lineItems).toEqual([{ competencyId: "panel-wiring", hours: 6 }]);
    expect(out.reply).toContain("6 hours");
  });
});

describe("what YES attaches to (compliance design statements)", () => {
  it("a confirm carrying slots submits the DISPLAYED draft, ignoring the rider", () => {
    const out = run(confirming(COMPLETE), {
      intent: "confirm",
      handler: "submit_ojt_hours",
      slots: { lineItems: [{ competencyId: "panel-wiring", hours: 6 }] },
    });
    expect(out.sideEffect).toBe("submit");
    expect(out.next.draft).toEqual(COMPLETE); // 8 hours — what the user was shown
    expect(out.next.draftRevision).toBe(0); // key matches the displayed revision
  });

  it("provide_info during confirming drops the data and re-prompts (R7)", () => {
    const convo = confirming(COMPLETE);
    const out = run(convo, provideInfo({ lineItems: [{ competencyId: "panel-wiring", hours: 6 }] }));
    expect(out.next).toEqual(convo); // nothing merged
    expect(out.reply).toBe("Reply YES to submit, or tell me what to change.");
  });

  it("pins the confirmation string exactly — the artifact a YES legally affirms", () => {
    const out = run(gathering(PANEL_8), provideInfo({ workDate: "2026-07-26" }));
    expect(out.reply).toBe("Confirm: 8 hours, Panel wiring, Sunday, July 26. Reply YES to submit.");
  });
});

describe("default: unmatched intents in gathering re-ask, merge nothing", () => {
  it("premature YES in gathering never submits — re-asks the missing slot", () => {
    const out = run(gathering(PANEL_8), confirm());
    expect(out.sideEffect).toBeUndefined();
    expect(out.next.status).toBe("gathering");
    expect(out.reply).toBe("What date is this for?");
  });

  it("unknown intent on a fresh conversation re-asks with the menu", () => {
    const out = run(gathering(), intent("unknown"));
    expect(out.reply).toContain("Which competency?");
  });
});

describe("invariants", () => {
  it("never mutates the input conversation", () => {
    const convo = confirming(COMPLETE);
    const snapshot = structuredClone(convo);
    run(convo, correctInfo({ lineItems: [{ competencyId: "panel-wiring", hours: 6 }] }));
    expect(convo).toEqual(snapshot);
  });

  it("engaging a fresh conversation sets activeHandler", () => {
    const out = run(gathering(), provideInfo({}));
    expect(out.next.activeHandler).toBe("submit_ojt_hours");
  });
});

// The README's example conversation, turn by turn. The interpretations are
// what the LLM produces for each message; the greeting personalization
// ("Hi Marcus — you're enrolled in...") is layered on outside decide().
describe("the README conversation", () => {
  it("menu → 2 → 8 → yesterday → YES", () => {
    // "I need to log my hours"
    let out = run(base(), provideInfo({}));
    expect(out.reply).toContain("Which competency? 1) Conduit bending 2) Panel wiring 3) Lockout/tagout");

    // "2" — the interpreter resolves the menu position to a competency
    out = run(out.next, provideInfo({ lineItems: [{ competencyId: "panel-wiring", hours: null }] }));
    expect(out.reply).toContain("Panel wiring — how many hours?");

    // "8"
    out = run(out.next, provideInfo({ lineItems: [{ competencyId: "panel-wiring", hours: 8 }] }));
    expect(out.reply).toContain("What date is this for?");

    // "yesterday" — the interpreter resolves it to ISO
    out = run(out.next, provideInfo({ workDate: "2026-07-26" }));
    for (const part of ["Confirm", "8 hours", "Panel wiring", "Sunday", "July 26", "YES"]) {
      expect(out.reply).toContain(part);
    }

    // "YES"
    out = run(out.next, confirm());
    expect(out.sideEffect).toBe("submit");
    expect(out.next.status).toBe("submitted");
    expect(out.reply).toContain("✓ Submitted for approval. Your supervisor will be notified.");
  });
});
