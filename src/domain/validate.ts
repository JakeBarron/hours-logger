// Slot validators (tech-spec §5.4): the deterministic gate between the LLM's
// proposal and the state machine. Invalid slots are DROPPED, never errored —
// decide() simply re-asks for whatever is still missing (invariant 4).

import type {
  Competency,
  Draft,
  Interpretation,
  LineItem,
  MissingSlot,
  ProposedLineItem,
  ValidatedSlots,
} from "./types.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const LOOKBACK_DAYS = 14;
const MAX_HOURS = 16;

// ── validateSlots: drop anything unreal from the LLM's proposal ──

export function validateSlots(
  slots: Interpretation["slots"],
  competencies: Competency[],
  timezone: string,
  now: number,
): ValidatedSlots {
  const known = new Set(competencies.map((c) => c.id));

  const lineItems: ProposedLineItem[] = [];
  for (const item of slots.lineItems ?? []) {
    // A null competencyId is a legitimate untargeted correction ("make it 6"):
    // it passes through for decide() to disambiguate. Unknown ids are dropped.
    if (item.competencyId !== null && !known.has(item.competencyId)) continue;
    if (item.hours === null) {
      lineItems.push({ competencyId: item.competencyId, hours: null }); // pending
      continue;
    }
    // NaN/Infinity slip through < > comparisons — guard before arithmetic.
    if (!Number.isFinite(item.hours)) continue;
    // Round to quarter-hour FIRST, then bounds-check: 16.1 rounds into range; 16.2 doesn't.
    const hours = Math.round(item.hours * 4) / 4;
    if (hours <= 0 || hours > MAX_HOURS) continue;
    lineItems.push({ competencyId: item.competencyId, hours });
  }

  const workDate = validWorkDate(slots.workDate, timezone, now);
  return workDate === undefined ? { lineItems } : { lineItems, workDate };
}

// "Today" is computed in the apprentice's timezone: at 8pm in Chicago the UTC
// day has already rolled over, and hours must not be loggable for a date that
// hasn't happened locally. Intl is built-in — no tz library needed ("en-CA"
// formats as ISO yyyy-mm-dd).
function localToday(timezone: string, now: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(new Date(now));
}

function validWorkDate(
  raw: string | undefined,
  timezone: string,
  now: number,
): string | undefined {
  if (raw === undefined) return undefined;
  const day = utcDayOf(raw);
  if (day === undefined) return undefined;
  const today = utcDayOf(localToday(timezone, now));
  if (today === undefined || day > today) return undefined; // future (apprentice tz)
  if (today - day > LOOKBACK_DAYS * DAY_MS) return undefined; // beyond the lookback
  return raw;
}

function utcDayOf(iso: string): number | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (match === null) return undefined;
  const [, y, m, d] = match;
  const day = Date.UTC(Number(y), Number(m) - 1, Number(d));
  // Date.UTC rolls impossible dates over (Feb 30 → Mar 2); reject those.
  const roundTrip = new Date(day);
  if (roundTrip.getUTCMonth() + 1 !== Number(m) || roundTrip.getUTCDate() !== Number(d)) {
    return undefined;
  }
  return day;
}

// ── applySlots: pure replace-by-competencyId merge (corrections replace, §5.4) ──

export function applySlots(draft: Draft, slots: ValidatedSlots): Draft {
  const lineItems: LineItem[] = draft.lineItems.map((item) => ({ ...item }));

  // Targeted items merge first so the untargeted rule below sees the final
  // list — the outcome must not depend on the order items arrived in.
  for (const proposed of slots.lineItems) {
    if (proposed.competencyId === null) continue;
    const i = lineItems.findIndex((item) => item.competencyId === proposed.competencyId);
    if (i === -1) {
      lineItems.push({ competencyId: proposed.competencyId, hours: proposed.hours });
    } else if (proposed.hours !== null) {
      // Replacement is how corrections work — but a null-hours proposal never
      // erases hours the user already gave us.
      lineItems[i] = { competencyId: proposed.competencyId, hours: proposed.hours };
    }
  }

  // Untargeted hours ("actually make it 6") are unambiguous only when exactly
  // one line item exists; otherwise skip — decide() sees the same ambiguity via
  // untargetedIsAmbiguous and asks which item was meant (rule R10). An
  // untargeted item with null hours carries no information and never erases.
  for (const proposed of slots.lineItems) {
    if (proposed.competencyId !== null) continue;
    if (proposed.hours !== null && lineItems.length === 1) {
      lineItems[0] = { ...lineItems[0], hours: proposed.hours };
    }
  }

  const workDate = slots.workDate ?? draft.workDate;
  return workDate === undefined ? { lineItems } : { lineItems, workDate };
}

// R10's trigger, and the exact inverse of the second-pass guard above: true when
// applySlots will skip an untargeted item because more than one line item remains
// after this batch's targeted merges. decide() consults this; applySlots tests
// `lineItems.length === 1` inline. Change one and you must change the other —
// if they drift, corrections vanish with no question asked.
// (applySlots also skips an untargeted item carrying null hours, and one against
// an empty draft; neither is ambiguous — the first says nothing, the second
// falls through to R3's "Which competency?" anyway.)
export function untargetedIsAmbiguous(draft: Draft, slots: ValidatedSlots): boolean {
  if (!slots.lineItems.some((item) => item.competencyId === null)) return false;
  const ids = new Set(draft.lineItems.map((item) => item.competencyId));
  for (const proposed of slots.lineItems) {
    if (proposed.competencyId !== null) ids.add(proposed.competencyId);
  }
  return ids.size > 1;
}

// ── missingSlots: what decide() still has to ask for, in priority order (§5.3) ──

export function missingSlots(draft: Draft): MissingSlot[] {
  const missing: MissingSlot[] = [];
  if (draft.lineItems.some((item) => item.hours === null)) missing.push("hours");
  if (draft.lineItems.length === 0) missing.push("competency");
  if (draft.workDate === undefined) missing.push("workDate");
  return missing;
}
