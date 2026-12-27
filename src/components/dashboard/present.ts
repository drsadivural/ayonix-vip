/**
 * The dashboard's pure logic: the place and period in the address, the
 * moments a period covers, and the chart's buckets from what the database
 * counted. Nothing here invents a figure: a bucket the database did not
 * count had no events.
 */
import { addDays, boundsOf, dayKey, rangeOf } from "@/lib/dateRange";

export type Period = "today" | "24h" | "7d" | "30d" | "custom";
export const PERIODS: readonly Period[] = ["today", "24h", "7d", "30d", "custom"];
export const DEFAULT_PERIOD: Period = "24h";

export interface DashboardFilters {
  site: string | null;
  building: string | null;
  floor: string | null;
  group: string | null;
  period: Period;
  /** The chosen days (YYYY-MM-DD), with the custom period only. */
  from: string | null;
  to: string | null;
}

export const NO_FILTERS: DashboardFilters = {
  site: null, building: null, floor: null, group: null, period: DEFAULT_PERIOD, from: null, to: null,
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = (v: string | null) => (v && UUID.test(v) ? v : null);

/** What the address asks for. Anything that is not a place or a period is ignored, not sent to the server. */
export function parseFilters(params: URLSearchParams): DashboardFilters {
  const site = id(params.get("site"));
  // A building belongs to a site and a floor to a building: neither stands alone.
  const building = site ? id(params.get("building")) : null;
  const floor = building ? id(params.get("floor")) : null;
  const group = id(params.get("group"));
  const asked = params.get("period") as Period | null;
  let period: Period = asked && PERIODS.includes(asked) ? asked : DEFAULT_PERIOD;
  const range = period === "custom" ? rangeOf(params.get("from"), params.get("to")) : null;
  if (period === "custom" && !range) period = DEFAULT_PERIOD;
  return { site, building, floor, group, period, from: range?.from ?? null, to: range?.to ?? null };
}

/** The address for these filters: other parameters stay, the usual view writes nothing. */
export function writeFilters(current: URLSearchParams, f: DashboardFilters): URLSearchParams {
  const next = new URLSearchParams(current);
  const set = (key: string, value: string | null) => (value ? next.set(key, value) : next.delete(key));
  set("site", f.site);
  set("building", f.site ? f.building : null);
  set("floor", f.site && f.building ? f.floor : null);
  set("group", f.group);
  set("period", f.period === DEFAULT_PERIOD ? null : f.period);
  set("from", f.period === "custom" ? f.from : null);
  set("to", f.period === "custom" ? f.to : null);
  return next;
}

export const hasPlace = (f: DashboardFilters) => !!(f.site || f.building || f.floor || f.group);
/** Narrower than a site: edge devices and incidents are not counted that finely. */
export const finerThanSite = (f: DashboardFilters) => !!(f.building || f.floor || f.group);

export interface Bounds {
  since: string;
  until: string;
}

/**
 * The moments a period covers. Today, 7 and 30 days start at a midnight here
 * (today and the 6 or 29 days before it), so that the chart's days are
 * calendar days; the last 24 hours are exactly that.
 */
export function periodBounds(f: Pick<DashboardFilters, "period" | "from" | "to">, now: Date = new Date()): Bounds {
  const until = now.toISOString();
  const midnight = (back: number) => addDays(now, -back);
  switch (f.period) {
    case "today": {
      const start = midnight(0);
      // At midnight exactly the day has no length yet: the server refuses an empty period.
      return { since: start.toISOString(), until: new Date(Math.max(now.getTime(), start.getTime() + 60_000)).toISOString() };
    }
    case "7d":
      return { since: midnight(6).toISOString(), until };
    case "30d":
      return { since: midnight(29).toISOString(), until };
    case "custom": {
      const b = boundsOf(rangeOf(f.from, f.to));
      if (b) return { since: b.from, until: b.to };
      break;
    }
  }
  return { since: new Date(now.getTime() - 24 * 3_600_000).toISOString(), until };
}

/** The days a 7 or 30 day period starts and ends on, to begin a custom range from. */
export function periodDays(period: Period, now: Date = new Date()): { from: string; to: string } {
  const back = period === "30d" ? 29 : period === "7d" ? 6 : 0;
  return { from: dayKey(addDays(now, -back)), to: dayKey(now) };
}

export interface SeriesPoint {
  t: string;
  total: number;
  matched: number;
}

export interface ChartBucket {
  /** When the bucket starts and ends (ms). */
  start: number;
  end: number;
  /** As the axis shows it: the hour, or the day. */
  time: string;
  /** As the tooltip names it. */
  title: string;
  total: number;
  /** Events matched to an enrolled person (the tooltip's faces are these). */
  matches: number;
  unknown: number;
}

const STEP = { hour: 3_600_000, day: 86_400_000 } as const;

/**
 * Every hour or day of the period with what the database counted in it, in
 * order; the database leaves out the ones with nothing, which are zero here.
 */
export function chartBuckets(
  o: { since: string; until: string; bucket: "hour" | "day"; series: SeriesPoint[] },
  locale: string | undefined = undefined,
): ChartBucket[] {
  const since = Date.parse(o.since);
  const until = Date.parse(o.until);
  const step = STEP[o.bucket];
  if (!Number.isFinite(since) || !Number.isFinite(until) || until <= since) return [];
  const counted = new Map<number, SeriesPoint>();
  for (const p of o.series) counted.set(Math.round((Date.parse(p.t) - since) / step), p);
  const clock = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" });
  const day = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" });
  const moment = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const out: ChartBucket[] = [];
  for (let i = 0, at = since; at < until; i++, at += step) {
    const end = Math.min(at + step, until);
    const p = counted.get(i);
    const total = Number(p?.total ?? 0);
    const matched = Number(p?.matched ?? 0);
    const d = new Date(at);
    const wholeDay = o.bucket === "day" && d.getHours() === 0 && d.getMinutes() === 0;
    out.push({
      start: at,
      end,
      time: o.bucket === "hour" ? clock.format(d) : day.format(d),
      title: o.bucket === "hour"
        ? `${day.format(d)}, ${clock.format(d)} – ${clock.format(new Date(end))}`
        : wholeDay ? day.format(d) : `${moment.format(d)} – ${moment.format(new Date(end))}`,
      total,
      matches: matched,
      unknown: Math.max(0, total - matched),
    });
  }
  return out;
}

export type Tone = "good" | "warn" | "bad" | "muted";
export const TONE_TEXT: Record<Tone, string> = {
  good: "text-success",
  warn: "text-warning",
  bad: "text-destructive",
  muted: "text-muted-foreground",
};

export type LicenceState = "active" | "grace" | "expired" | "trial" | "none";
/** Nothing alarming while it is active; amber in the grace period; red once it has run out. */
export function licenceTone(state: string | null | undefined): Tone {
  if (state === "grace") return "warn";
  if (state === "expired" || state === "none") return "bad";
  return "muted";
}
