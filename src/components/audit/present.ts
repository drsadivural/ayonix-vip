/** How an audit entry reads: its action in plain words, what it was about, its details, and the CSV. */
import { csvField } from "@/components/investigation/present";
import type { AuditRow } from "./data";

export type Period = "24h" | "7d" | "30d" | "all";
export const PERIODS: readonly Period[] = ["24h", "7d", "30d", "all"];
const PERIOD_MS: Record<Exclude<Period, "all">, number> = { "24h": 86_400_000, "7d": 7 * 86_400_000, "30d": 30 * 86_400_000 };
export function periodSince(period: Period, now = Date.now()): string | null {
  return period === "all" ? null : new Date(now - PERIOD_MS[period]).toISOString();
}

/** Every action the database writes (the migrations' audit_record calls, triggers and audit_log_action's list). */
export const KNOWN_ACTIONS = [
  "biometric.search",
  "match.confirmed", "match.rejected", "match.unsure", "match.review_withdrawn",
  "incident.created", "incident.status",
  "evidence.added", "evidence.removed", "evidence.exported",
  "events.exported", "report.exported", "audit.exported", "snapshot.exported",
  "recording.started", "recording.stopped", "copilot.query",
  "enrollment.created", "enrollment.changed", "enrollment.deleted",
  "watchlist.created", "watchlist.changed", "watchlist.deleted",
  "role.created", "role.changed", "role.deleted",
  "site_access.created", "site_access.deleted",
  "license.created", "license.changed", "license.deleted",
  "settings.created", "settings.changed", "settings.deleted",
  "camera.created", "camera.changed", "camera.deleted",
  "site.created", "site.changed", "site.deleted",
  "channel.created", "channel.changed", "channel.deleted",
  "alert_rule.created", "alert_rule.changed", "alert_rule.deleted",
  "retention.changed", "retention.deleted", "legal_hold.placed", "legal_hold.released",
  "security.mfa_policy", "security.mfa_added", "security.mfa_removed", "security.mfa_reset",
] as const;

/** What the action filter offers: a whole family ("match": every verdict), or one action. */
export const ACTION_FILTERS = [
  "biometric", "match", "incident", "evidence", "events.exported", "report", "device", "audit.exported",
  "enrollment", "watchlist", "role", "site_access", "license", "settings", "camera", "site", "channel", "alert_rule",
  "recording", "snapshot.exported", "copilot.query", "retention", "legal_hold", "security",
] as const;

export const ENTITY_TYPES = ["person", "search", "event", "incident", "audit", "enrollment", "watchlist", "role", "site_access",
  "license", "settings", "camera", "site", "channel", "alert_rule", "events", "device", "report",
  "retention", "legal_hold", "security", "user"] as const;

export const ROLES = ["admin", "supervisor", "operator", "investigator", "viewer", "support", "distributor_admin", "platform_admin", "system"] as const;

type Lookup = (key: string) => string | undefined;

/** The action in plain words, or the action's own name when it is one this console has no words for. */
export function actionLabel(action: string, lookup: Lookup): string {
  return lookup(`action.${action}`) ?? action;
}

export function entityLabel(type: string, lookup: Lookup): string {
  return lookup(`entity.${type}`) ?? type;
}

export function roleLabel(role: string | null, lookup: Lookup): string {
  return role ? lookup(`role.${role}`) ?? role : "";
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * What the entry was about: the kind of thing, and its name. A verdict's
 * summary is the reviewer's name (already under "who") and a watchlist's is
 * an id, so those are named by a short id instead.
 */
export function aboutOf(row: Pick<AuditRow, "action" | "entity_type" | "entity_id" | "summary" | "actor_name">, lookup: Lookup): { kind: string; name: string } {
  const kind = entityLabel(row.entity_type, lookup);
  const summary = (row.summary ?? "").trim();
  const usable = summary && summary !== row.actor_name && !UUID.test(summary) && !row.action.startsWith("match.");
  if (usable) return { kind, name: summary };
  return { kind, name: row.entity_id ? shortId(row.entity_id) : "" };
}

/** A long id, shortened to its start: enough to tell two apart. */
export const shortId = (id: string) => (UUID.test(id) ? id.slice(0, 8) : id);

/** "3f9a…c2d1" */
export const shortHash = (hash: string) => (hash.length > 16 ? `${hash.slice(0, 8)}…${hash.slice(-8)}` : hash);

export const hasDetails = (row: Pick<AuditRow, "details">) => !!row.details && Object.keys(row.details).length > 0;

/** The details as indented JSON. (The server never records templates or secrets: audit_scrub.) */
export function prettyDetails(details: unknown): string {
  try {
    return JSON.stringify(details ?? {}, null, 2);
  } catch {
    return String(details);
  }
}

/** The entries as a CSV file's text, with the lines that say what it is first. */
export function auditCsv(rows: AuditRow[], words: { notice: string[]; columns: string[] }, lookup: Lookup): string {
  const lines = words.notice.map((n) => csvField(`# ${n}`));
  lines.push(words.columns.map(csvField).join(","));
  for (const r of rows) {
    lines.push([
      r.seq, r.created_at, r.actor_name ?? "", roleLabel(r.actor_role, lookup), r.action, actionLabel(r.action, lookup),
      entityLabel(r.entity_type, lookup), r.entity_id ?? "", r.summary ?? "", hasDetails(r) ? JSON.stringify(r.details) : "", r.hash,
    ].map(csvField).join(","));
  }
  return `${lines.join("\r\n")}\r\n`;
}
