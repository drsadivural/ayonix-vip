/**
 * The dashboard's Matches Today chart: the matches of the last 24 clock hours,
 * hour by hour, in this browser's time zone, the current hour last (so far).
 * The database counts them (match_hours): it is given when the first hour
 * starts and answers with each hour's number from there.
 */
export const HOUR_MS = 3_600_000;
export const CHART_HOURS = 24;

export interface MatchHour {
  /** When the hour starts (ms). */
  start: number;
  /** The hour as the axis and the tooltip show it, e.g. "23:00". */
  time: string;
  matches: number;
}

/** One row of match_hours: the hour's place from the first, and its count. */
export interface CountedHour {
  bucket: number;
  matches: number | string;
}

/** When the first hour shown starts: this clock hour, 23 hours back. */
export function chartStart(now: Date = new Date(), hours = CHART_HOURS): Date {
  const top = new Date(now);
  top.setMinutes(0, 0, 0);
  return new Date(top.getTime() - (hours - 1) * HOUR_MS);
}

export const hourLabel = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** Every hour from `start`, with its count (an hour not counted had none). */
export function matchHours(start: Date, counted: CountedHour[], hours = CHART_HOURS, label = hourLabel): MatchHour[] {
  const byBucket = new Map(counted.map((r) => [Number(r.bucket), Number(r.matches) || 0]));
  return Array.from({ length: hours }, (_, i) => {
    const at = start.getTime() + i * HOUR_MS;
    return { start: at, time: label(at), matches: byBucket.get(i) ?? 0 };
  });
}
