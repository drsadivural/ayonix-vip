/**
 * Days as the lists filter by them: whole days of this browser's time zone,
 * the first and the last included, written YYYY-MM-DD (as in the address).
 */
export interface DayRange {
  from: string;
  to: string;
}

/** The moments a range covers: from the first, up to but not including the second. */
export interface DateBounds {
  from: string;
  to: string;
}

const two = (n: number) => String(n).padStart(2, "0");
export const dayKey = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;

/** The start of a written day here; null when it is not a day. */
export function dayStart(key: string | null | undefined): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key ?? "");
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return dayKey(d) === key ? d : null;
}

/** The day `n` days on (by the calendar: a day the clocks change on is one day too). */
export const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

/** The range two written days make, whichever comes first; one day alone is that day. */
export function rangeOf(from: string | null | undefined, to: string | null | undefined): DayRange | null {
  const a = dayStart(from) ? from! : null;
  const b = dayStart(to) ? to! : null;
  if (!a && !b) return null;
  const [x, y] = [a ?? b!, b ?? a!];
  return x <= y ? { from: x, to: y } : { from: y, to: x };
}

export function boundsOf(range: DayRange | null): DateBounds | null {
  if (!range) return null;
  return { from: dayStart(range.from)!.toISOString(), to: addDays(dayStart(range.to)!, 1).toISOString() };
}

export function isWithin(at: string | null | undefined, bounds: DateBounds | null): boolean {
  if (!bounds) return true;
  const t = at ? Date.parse(at) : NaN;
  return t >= Date.parse(bounds.from) && t < Date.parse(bounds.to);
}

export type Preset = "today" | "yesterday" | "7d" | "30d";
export const PRESETS: readonly Preset[] = ["today", "yesterday", "7d", "30d"];
export function presetRange(p: Preset, now = new Date()): DayRange {
  const back = { today: 0, yesterday: 1, "7d": 6, "30d": 29 }[p];
  return { from: dayKey(addDays(now, -back)), to: dayKey(p === "yesterday" ? addDays(now, -1) : now) };
}

/** "24 Dec 2026" or "20 Dec 2026 – 24 Dec 2026", as this browser writes dates. */
export function rangeLabel(r: DayRange): string {
  const f = (k: string) => dayStart(k)!.toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" });
  return r.from === r.to ? f(r.from) : `${f(r.from)} – ${f(r.to)}`;
}

/** The six weeks a month's page shows, starting on `weekStart` (0 Sunday, 1 Monday). */
export function monthDays(year: number, month: number, weekStart = 1): Date[] {
  const first = new Date(year, month, 1);
  const lead = (first.getDay() - weekStart + 7) % 7;
  return Array.from({ length: 42 }, (_, i) => new Date(year, month, 1 - lead + i));
}
