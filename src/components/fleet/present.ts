/** How the Devices & Health page words and sorts what the server found. */
import type { CheckState, DeviceState, FleetDevice, HealthCheck, Problem, Sample } from "./data";
import type { FleetText, FleetKey } from "./strings";

/** Green healthy, red critical, amber warning, gray disabled or unknown. */
export const STATE_CHIP: Record<DeviceState | CheckState, string> = {
  healthy: "border-success/40 bg-success/10 text-success",
  ok: "border-success/40 bg-success/10 text-success",
  warning: "border-warning/50 bg-warning/10 text-warning",
  critical: "border-destructive/40 bg-destructive/10 text-destructive",
  offline: "border-destructive/40 bg-destructive/10 text-destructive",
  never: "border-border bg-muted text-muted-foreground",
  disabled: "border-border bg-muted text-muted-foreground",
  unknown: "border-border bg-muted text-muted-foreground",
};

export const FILTERS = ["all", "attention", "healthy", "never", "disabled"] as const;
export type Filter = (typeof FILTERS)[number];

export function matches(d: FleetDevice, filter: Filter, site: string | null, words: string): boolean {
  if (filter === "attention" && !["critical", "offline", "warning"].includes(d.state)) return false;
  if (filter !== "all" && filter !== "attention" && d.state !== filter) return false;
  if (site && d.site_id !== site) return false;
  const q = words.trim().toLowerCase();
  return !q || [d.name, d.hostname, d.model, d.site_name, d.version].some((x) => x?.toLowerCase().includes(q));
}

export function ago(iso: string | null | undefined, locale: string, now = Date.now()): string {
  if (!iso) return "—";
  const s = Math.round((new Date(iso).getTime() - now) / 1000);
  const f = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "short" });
  const a = Math.abs(s);
  if (a < 90) return f.format(s, "second");
  if (a < 5400) return f.format(Math.round(s / 60), "minute");
  if (a < 172_800) return f.format(Math.round(s / 3600), "hour");
  return f.format(Math.round(s / 86_400), "day");
}

export const when = (iso: string | null | undefined, locale: string) =>
  iso ? new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso)) : "—";

const pct = (v: number | undefined) => (v == null ? "—" : String(Math.round(v)));

export function problemText(p: Problem, text: FleetText, locale: string): string {
  return text(`problem.${p.code}` as FleetKey, {
    value: pct(p.value), detail: p.detail || "—", since: ago(p.since, locale),
  });
}

/** What a check found, in a sentence. */
export function checkText(c: HealthCheck, text: FleetText, locale: string): string {
  const n = { value: c.value ?? 0, of: c.of ?? 0, count: c.count ?? 0, late: c.late ?? 0 };
  switch (c.key) {
    case "database": return text("check.database.ok");
    case "devices": return c.state === "unknown" ? text("check.devices.none") : text(n.count ? "check.devices.off" : "check.devices.ok", n);
    case "cameras": return c.state === "unknown" ? text("check.cameras.none") : text(n.count ? "check.cameras.off" : "check.cameras.ok", n);
    case "engine":
      if (c.state === "unknown") return c.stale ? text("check.engine.stale", { when: ago(c.at, locale) }) : text("check.engine.never");
      return c.state === "ok" ? text("check.engine.ok", { when: ago(c.at, locale) }) : text("check.engine.down");
    case "notifications":
      if (n.late) return text("check.notifications.late", n);
      if (n.count) return text("check.notifications.failed", n);
      return n.value ? text("check.notifications.ok", n) : text("check.notifications.none");
    case "scheduler":
      if (c.state === "unknown") return text("check.scheduler.unknown");
      if (c.missing) return text("check.scheduler.missing");
      return text(c.state === "ok" ? "check.scheduler.ok" : "check.scheduler.late", { when: ago(c.at, locale) });
    case "licence":
      if (c.detail === "grace") return text("check.licence.grace", { date: when(c.grace_until, locale) });
      if (c.state === "ok") return text("check.licence.ok", { edition: c.edition ?? "—", date: when(c.expires_at, locale) });
      return text(c.detail === "expired" ? "check.licence.expired" : "check.licence.none");
    case "camera_limit": return text(c.state === "ok" ? "check.camera_limit.ok" : "check.camera_limit.full", n);
    default: return "";
  }
}

/** A device's uptime: "3 d 4 h". */
export function uptime(seconds: number | undefined): string {
  if (seconds == null) return "—";
  const d = Math.floor(seconds / 86_400), h = Math.floor((seconds % 86_400) / 3600), m = Math.floor((seconds % 3600) / 60);
  return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`;
}

export type Measure = "cpu" | "memory" | "disk" | "temperature";
/** The line, broken where the device was silent (no sample for 15 minutes): a gap is not joined up. */
export function segments(rows: Sample[], measure: Measure): { t: number; v: number }[][] {
  const out: { t: number; v: number }[][] = [];
  let last = -Infinity;
  for (const r of rows) {
    const v = r[measure];
    if (v == null) continue;
    const t = new Date(r.at).getTime();
    if (t - last > 15 * 60_000) out.push([]);
    out[out.length - 1].push({ t, v });
    last = t;
  }
  return out;
}

/** An answer as a file somebody can send to support. */
export function answerText(result: Record<string, unknown> | null): string {
  if (!result) return "";
  return Array.isArray(result.lines) ? (result.lines as string[]).join("\n") : JSON.stringify(result, null, 2);
}
