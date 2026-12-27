/** How an incident reads and looks, and the plain helpers of its files and exports. */
import type {
  IncidentActivity, IncidentExportDoc, IncidentPriority, IncidentStatus, LinkSnapshot, ReviewStatus,
} from "./data";
import type { IncidentsText, IncidentsTextKey } from "./strings";

export const STATUSES: readonly IncidentStatus[] = [
  "new", "pending_review", "under_investigation", "confirmed", "rejected", "escalated", "resolved", "closed",
];
export const PRIORITIES: readonly IncidentPriority[] = ["critical", "high", "medium", "low"];
/** As incident_summary counts them: everything not resolved, closed or rejected is open. */
export const CLOSED_STATUSES: readonly IncidentStatus[] = ["resolved", "closed", "rejected"];
export const OPEN_STATUSES: readonly IncidentStatus[] = STATUSES.filter((s) => !CLOSED_STATUSES.includes(s));
export const AWAITING_STATUSES: readonly IncidentStatus[] = ["new", "pending_review"];

export const isOpen = (status: IncidentStatus) => !CLOSED_STATUSES.includes(status);

/** Blue active, amber pending, green confirmed or resolved, red escalated, gray closed or rejected. */
export const STATUS_TONE: Record<IncidentStatus, string> = {
  new: "bg-primary/10 text-primary",
  pending_review: "bg-warning/15 text-warning",
  under_investigation: "bg-primary/10 text-primary",
  confirmed: "bg-success/15 text-success",
  rejected: "bg-muted text-muted-foreground",
  escalated: "bg-destructive/15 text-destructive",
  resolved: "bg-success/15 text-success",
  closed: "bg-muted text-muted-foreground",
};

export const PRIORITY_TONE: Record<IncidentPriority, { badge: string; dot: string }> = {
  critical: { badge: "bg-destructive/15 text-destructive", dot: "bg-destructive" },
  high: { badge: "bg-destructive/10 text-destructive", dot: "bg-destructive" },
  medium: { badge: "bg-warning/15 text-warning", dot: "bg-warning" },
  low: { badge: "bg-muted text-muted-foreground", dot: "bg-muted-foreground" },
};

export const REVIEW_TONE: Record<ReviewStatus | "unverified", string> = {
  unverified: "bg-warning/15 text-warning",
  confirmed: "bg-success/15 text-success",
  rejected: "bg-muted text-muted-foreground",
  unsure: "bg-warning/15 text-warning",
};

/** The statuses named in the address (status=new,escalated), in the workflow's order; anything else is dropped. */
export function parseStatuses(value: string | null | undefined): IncidentStatus[] {
  const asked = new Set((value ?? "").split(","));
  return STATUSES.filter((s) => asked.has(s));
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: string | null | undefined): value is string => !!value && UUID.test(value);

function statusWord(value: string | undefined, text: IncidentsText): string {
  const key = `status.${value}` as IncidentsTextKey;
  return value && text(key) !== key ? text(key) : value ?? "";
}
function priorityWord(value: string | undefined, text: IncidentsText): string {
  const key = `priority.${value}` as IncidentsTextKey;
  return value && text(key) !== key ? text(key) : value ?? "";
}

/** One line of the history, in words. */
export function activityLine(a: Pick<IncidentActivity, "action" | "actor_name" | "details">, text: IncidentsText): string {
  const name = !a.actor_name ? text("someone") : a.actor_name === "system" ? text("system") : a.actor_name;
  const d = a.details ?? {};
  switch (a.action) {
    case "created":
      return d.source === "rule" ? text("act.created.rule") : d.source === "alert" ? text("act.created.alert", { name }) : text("act.created", { name });
    case "status":
      return text("act.status", { name, from: statusWord(d.from, text), to: statusWord(d.to, text) });
    case "assigned":
      return text("act.assigned", { name, assignee: d.assignee_name || text("someone") });
    case "unassigned":
      return text("act.unassigned", { name });
    case "priority":
      return text("act.priority", { name, from: priorityWord(d.from, text), to: priorityWord(d.to, text) });
    case "edited":
      return text("act.edited", { name });
    case "comment":
      return text("act.comment", { name });
    case "linked":
      return text(d.alert_id ? "act.linked.alert" : "act.linked.event", { name });
    case "unlinked":
      return text(d.alert_id ? "act.unlinked.alert" : "act.unlinked.event", { name });
    case "evidence_added":
      return text("act.evidence_added", { name, file: d.file_name ?? "" });
    case "evidence_removed":
      return text("act.evidence_removed", { name, file: d.file_name ?? "" });
    case "exported":
      return text("act.exported", { name, format: (d.format ?? "").toUpperCase() });
    default:
      return `${name}: ${a.action}`;
  }
}

/**
 * What a linked recognition event is called. An automated match is only ever
 * a potential match: the person's name is who the camera suggested, not who
 * it is, until someone has confirmed it.
 */
export function eventHeadline(s: LinkSnapshot, text: IncidentsText): string {
  if (s.matched === false || !s.person_id) return text("link.noMatch");
  return s.person_name || text("link.unnamed");
}

// ── Evidence files ──────────────────────────────────────────────────────────
export function evidenceKind(mime: string | null | undefined): "image" | "video" | "document" {
  if (mime?.startsWith("image/")) return "image";
  if (mime?.startsWith("video/")) return "video";
  return "document";
}

/** A name storage accepts: plain letters, digits, dot, dash and underscore; never empty, never dots alone. */
export function safeFileName(name: string): string {
  const base = name.normalize("NFKD").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._]+/, "").slice(-120);
  return base || "file";
}

/** <tenant>/<incident>/<unique>-<file>: the incident's own folder, as the bucket's policy and incident_add_evidence require. */
export function evidencePath(tenantId: string, incidentId: string, fileName: string, unique: string = crypto.randomUUID()): string {
  return `${tenantId}/${incidentId}/${unique}-${safeFileName(fileName)}`;
}

/** The SHA-256 of the bytes, as 64 lower-case hex digits. */
export async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function formatBytes(n: number, locale: string): string {
  const units = ["byte", "kilobyte", "megabyte", "gigabyte"] as const;
  let value = Math.max(0, Number(n) || 0);
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i++;
  }
  return new Intl.NumberFormat(locale, {
    style: "unit", unit: units[i], unitDisplay: i === 0 ? "long" : "short", maximumFractionDigits: i === 0 ? 0 : 1,
  }).format(value);
}

// ── Exports ─────────────────────────────────────────────────────────────────
/** One CSV cell: quoted, and never something a spreadsheet would run as a formula. */
export function csvCell(value: unknown): string {
  let s = value === null || value === undefined ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

/** The incident's history as CSV: when, what, who, in words, the note, and the recorded details. */
export function timelineCsv(doc: Pick<IncidentExportDoc, "incident" | "activity">, text: IncidentsText): string {
  const head = ["incident", "at", "action", "actor", "summary", "note", "details"];
  const rows = doc.activity.map((a) => [
    doc.incident.number, a.created_at, a.action, a.actor_name ?? "", activityLine(a, text), a.note ?? "",
    a.details && Object.keys(a.details).length ? a.details : "",
  ]);
  return [head, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

export const exportFileName = (number: string, suffix: string) => `${number}-${suffix}`;

/** Hands a file made here to the browser to save. */
export function saveFile(name: string, content: string, type: string): void {
  // The mark makes spreadsheets read a CSV as UTF-8.
  const blob = new Blob(type.startsWith("text/csv") ? ["\ufeff", content] : [content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// ── Shared by the page's forms ──────────────────────────────────────────────
export const FIELD =
  "w-full rounded border border-border bg-card px-3 text-sm text-foreground placeholder:text-muted-foreground focus-visible:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30";

export const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));
