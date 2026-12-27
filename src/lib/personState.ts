/**
 * Where a person stands for recognition: searched for, or not and why. The
 * server decides (face_match_scores); this says the same for the console.
 */

export type PersonState = "active" | "awaiting_approval" | "refused" | "expired" | "expiring" | "no_template";

export interface PersonStanding {
  approval?: string | null;
  valid_until?: string | null;
  status?: string | null;
}

/** Days ahead of an end date from which the console warns. */
export const EXPIRING_DAYS = 14;

export function personState(p: PersonStanding, now: Date = new Date()): PersonState {
  if (p.approval === "pending") return "awaiting_approval";
  if (p.approval === "rejected") return "refused";
  const until = p.valid_until ? new Date(p.valid_until).getTime() : NaN;
  if (Number.isFinite(until) && until <= now.getTime()) return "expired";
  if (p.status && p.status !== "enrolled") return "no_template";
  if (Number.isFinite(until) && until - now.getTime() <= EXPIRING_DAYS * 86_400_000) return "expiring";
  return "active";
}

/** Whether cameras look for the person now. */
export const isSearchedFor = (p: PersonStanding, now: Date = new Date()): boolean => {
  const s = personState(p, now);
  return s === "active" || s === "expiring";
};

/** A date field's value (YYYY-MM-DD) for an end moment: the last day the person is valid. */
export function endDateInput(validUntil: string | null | undefined): string {
  if (!validUntil) return "";
  const t = new Date(validUntil).getTime();
  if (!Number.isFinite(t)) return "";
  // Stored as the start of the day after, in UTC.
  return new Date(t - 1).toISOString().slice(0, 10);
}

/** The end moment for a date field's value: the end of that day (UTC); null when empty. */
export function endMoment(dateInput: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateInput)) return null;
  const t = Date.parse(`${dateInput}T00:00:00Z`);
  return Number.isFinite(t) ? new Date(t + 86_400_000).toISOString() : null;
}
