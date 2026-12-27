/** How a report's figures are worded, compared and written to a file. */
import { csvField } from "@/components/investigation/present";
import type { ReportData } from "./data";
import type { ReportKey, ReportText } from "./strings";

/** Whether part of the period before the report's was deleted: nothing to compare with then. */
export const previousGone = (r: ReportData, kind: "events" | "alerts"): boolean => {
  const gone = r[`${kind}_gone_before`], since = Date.parse(r.since);
  return !!gone && Date.parse(gone) > since - (Date.parse(r.until) - since);
};
/** Whether part of the report's own period was. */
export const periodGone = (r: ReportData): string | null => {
  const gone = [r.events_gone_before, r.alerts_gone_before].filter((g): g is string => !!g && Date.parse(g) > Date.parse(r.since)).sort();
  return gone.length ? gone[gone.length - 1] : null;
};

/** Change against the period before, in percent; null when there was nothing to compare with. */
export const change = (now: number, before: number): number | null => (before > 0 ? Math.round(((now - before) / before) * 100) : null);

export function signed(n: number, locale: string): string {
  return new Intl.NumberFormat(locale, { signDisplay: "exceptZero" }).format(n);
}

/** "12 min", "3 h 5 min", "2 d 4 h". */
export function duration(minutes: number | null): string {
  if (minutes == null) return "—";
  if (minutes < 1) return "< 1 min";
  const m = Math.round(minutes);
  if (m < 60) return `${m} min`;
  if (m < 1440) return `${Math.floor(m / 60)} h ${m % 60} min`;
  return `${Math.floor(m / 1440)} d ${Math.floor((m % 1440) / 60)} h`;
}

/** The period in the report's own time zone: "Jun 10 – Jun 11, 2026". */
export function periodLabel(r: { since: string; until: string }, tz: string, locale: string): string {
  const f = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: tz });
  const from = f.format(new Date(r.since)), to = f.format(new Date(Date.parse(r.until) - 1));
  return from === to ? from : `${from} – ${to}`;
}

/** A calendar day as the report counted it: never shifted by this browser's zone. */
export const dayLabel = (day: string, locale: string, long = false) =>
  new Intl.DateTimeFormat(locale, { timeZone: "UTC", ...(long ? { dateStyle: "full" } : { day: "numeric", month: "short" }) } as Intl.DateTimeFormatOptions).format(new Date(`${day}T00:00:00Z`));

/** About `most` labels across the axis: every one when they fit. */
export const every = (count: number, most: number) => Math.max(1, Math.ceil(count / most));

const known = (text: ReportText, key: string, raw: string) => {
  const t = text(key as ReportKey);
  return t === key ? raw : t;
};
export const kindText = (text: ReportText, kind: string) => known(text, `kind.${kind}`, kind);
export const levelText = (text: ReportText, level: string) => known(text, `level.${level}`, level);
export const LEVELS = ["critical", "high", "medium", "low"];

/** One long table: section, item, figure, matched. Opens in any spreadsheet. */
export function reportCsv(r: ReportData, text: ReportText, title: string): string {
  const rows: (string | number)[][] = [[title], [text("csv.period"), r.since, r.until, r.timezone], [text("note.matched")], [],
    [text("csv.section"), text("csv.item"), text("csv.count"), text("csv.matched")]];
  const add = (s: ReportKey, item: string, n: number | null, m?: number) => rows.push([text(s), item, n ?? "", m ?? ""]);
  add("events", text("total"), r.events.total, r.events.matched);
  if (!previousGone(r, "events")) add("events", text("previous"), r.previous.events, r.previous.matched);
  add("events", text("people"), r.events.people);
  for (const k of ["confirmed", "rejected", "unsure", "none"] as const) add("reviews", text(`review.${k}`), r.reviews[k]);
  add("alerts", text("raised"), r.alerts.raised);
  add("alerts", text("stillOpen"), r.alerts.still_open);
  add("alerts", text("medianMinutes"), r.alerts.median_minutes);
  for (const [k, n] of Object.entries(r.alerts.by_kind)) add("alerts", kindText(text, k), n);
  for (const [k, n] of Object.entries(r.alerts.by_severity)) add("alerts", levelText(text, k), n);
  if (r.incidents) {
    add("incidents", text("opened"), r.incidents.opened);
    add("incidents", text("closed"), r.incidents.closed);
    add("incidents", text("openNow"), r.incidents.open_now);
  }
  if (r.enrolment) add("enrolment", text("added"), r.enrolment.added);
  for (const d of r.days) add("byDay", d.day, d.total, d.matched);
  r.hours.forEach((n, h) => add("byHour", `${String(h).padStart(2, "0")}:00`, n));
  for (const c of r.cameras) add("byCamera", c.site ? `${c.name} (${c.site})` : c.name, c.events, c.matched);
  for (const s of r.sites) add("bySite", s.name, s.events, s.matched);
  return rows.map((x) => x.map(csvField).join(",")).join("\r\n") + "\r\n";
}
