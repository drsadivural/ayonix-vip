/** How an investigation's results read: periods, filters, groupings, the path across cameras, and the CSV. */
import { dayKey } from "@/lib/dateRange";
import { photoUrl, storagePathOf } from "@/lib/eventPhotos";
import type { InvestigationRow, ReviewStatus } from "./data";

/** The event's photo as Event History's thumbnail reads it. */
export const thumbOf = (r: Pick<InvestigationRow, "thumbnail_url">) => ({
  thumbnailUrl: photoUrl(r.thumbnail_url),
  thumbnailPath: storagePathOf(r.thumbnail_url),
});

export type Period = "24h" | "7d" | "30d" | "all";
export const PERIODS: readonly Period[] = ["24h", "7d", "30d", "all"];
const PERIOD_MS: Record<Exclude<Period, "all">, number> = { "24h": 86_400_000, "7d": 7 * 86_400_000, "30d": 30 * 86_400_000 };

/** When a period starts (null: all time). */
export function periodSince(period: Period, now = Date.now()): string | null {
  return period === "all" ? null : new Date(now - PERIOD_MS[period]).toISOString();
}

/** "0.85", "85" or "85%" as a score from 0 to 1; null when it is not one. */
export function parseMinScore(text: string): number | null {
  const t = text.trim().replace(/%$/, "").replace(",", ".");
  if (!t) return null;
  const n = Number(t);
  if (!Number.isFinite(n) || n < 0) return null;
  const score = n > 1 ? n / 100 : n;
  return score > 1 ? null : score;
}

/** A similarity score as it is shown: a number from 0 to 1, never a percentage of certainty. */
export function formatScore(score: number | null | undefined): string {
  return typeof score === "number" && Number.isFinite(score) ? score.toFixed(3) : "—";
}

/** What a person has said about a match; null: nobody has looked yet. */
export type Verdict = ReviewStatus | "unverified";
export const verdictOf = (r: Pick<InvestigationRow, "review_status">): Verdict => r.review_status ?? "unverified";

/** Green confirmed, red rejected, amber inconclusive, gray not looked at. */
export const VERDICT_TONE: Record<Verdict, string> = {
  confirmed: "bg-success/15 text-success",
  rejected: "bg-destructive/10 text-destructive",
  unsure: "bg-warning/15 text-warning",
  unverified: "bg-muted text-muted-foreground",
};

export interface ClientFilter {
  cameraIds: string[];
  siteId: string | null;
  /** The cameras of the chosen camera group (null: no group chosen). */
  groupCameraIds: string[] | null;
  minSimilarity: number | null;
}

/** Narrowing results in the browser: a photo search knows nothing of sites or groups. */
export function filterRows(rows: InvestigationRow[], f: ClientFilter): InvestigationRow[] {
  return rows.filter((r) =>
    (!f.cameraIds.length || (r.camera_id !== null && f.cameraIds.includes(r.camera_id)))
    && (!f.siteId || r.site_id === f.siteId)
    && (!f.groupCameraIds || (r.camera_id !== null && f.groupCameraIds.includes(r.camera_id)))
    && (f.minSimilarity === null || (r.similarity ?? 0) >= f.minSimilarity));
}

export interface DayGroup {
  /** YYYY-MM-DD, in this browser's time zone. */
  day: string;
  rows: InvestigationRow[];
}

/** The results in time order (oldest first), a group per day. */
export function groupByDay(rows: InvestigationRow[]): DayGroup[] {
  const sorted = [...rows].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  const groups: DayGroup[] = [];
  for (const r of sorted) {
    const day = dayKey(new Date(r.created_at));
    const last = groups[groups.length - 1];
    if (last?.day === day) last.rows.push(r);
    else groups.push({ day, rows: [r] });
  }
  return groups;
}

export interface CameraGroup {
  key: string;
  camera_id: string | null;
  camera_name: string | null;
  site_name: string | null;
  floor_name: string | null;
  first: string;
  last: string;
  rows: InvestigationRow[];
}

/** The results per camera, each camera's in time order; the cameras in the order they first saw the person. */
export function groupByCamera(rows: InvestigationRow[]): CameraGroup[] {
  const sorted = [...rows].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  const groups = new Map<string, CameraGroup>();
  for (const r of sorted) {
    const key = r.camera_id ?? "none";
    const g = groups.get(key);
    if (g) {
      g.rows.push(r);
      g.last = r.created_at;
    } else {
      groups.set(key, { key, camera_id: r.camera_id, camera_name: r.camera_name, site_name: r.site_name, floor_name: r.floor_name,
        first: r.created_at, last: r.created_at, rows: [r] });
    }
  }
  return [...groups.values()];
}

export interface Step {
  camera_id: string | null;
  camera_name: string | null;
  site_name: string | null;
  from: string;
  to: string;
  count: number;
}

/** The movement across cameras: the cameras in time order, sightings in a row at one camera as one step. */
export function movementPath(rows: InvestigationRow[]): Step[] {
  const sorted = [...rows].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  const steps: Step[] = [];
  for (const r of sorted) {
    const last = steps[steps.length - 1];
    if (last && last.camera_id === r.camera_id) {
      last.to = r.created_at;
      last.count += 1;
    } else {
      steps.push({ camera_id: r.camera_id, camera_name: r.camera_name, site_name: r.site_name, from: r.created_at, to: r.created_at, count: 1 });
    }
  }
  return steps;
}

/** Where: "North Campus · Ground floor". */
export const placeOf = (r: Pick<InvestigationRow, "site_name" | "floor_name">) => [r.site_name, r.floor_name].filter(Boolean).join(" · ");

/** One CSV field: quoted when it must be, and never read as a formula by a spreadsheet. */
export function csvField(value: unknown): string {
  let s = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export interface CsvWords {
  /** The lines above the table: what the scores are, and that matches are unverified unless marked. */
  notice: string[];
  columns: string[];
  verdict: Record<Verdict, string>;
  via: Record<InvestigationRow["via"], string>;
}

/** The result list as a CSV file's text. Its first lines say what the scores are. */
export function resultsCsv(rows: InvestigationRow[], words: CsvWords, incidentNumbers: Record<string, string> = {}): string {
  const lines = words.notice.map((n) => csvField(`# ${n}`));
  lines.push(words.columns.map(csvField).join(","));
  for (const r of rows) {
    lines.push([
      r.created_at,
      r.person_name ?? "",
      formatScore(r.similarity) === "—" ? "" : formatScore(r.similarity),
      words.verdict[verdictOf(r)],
      r.reviewed_by ?? "",
      r.reviewed_at ?? "",
      r.review_note ?? "",
      r.camera_name ?? "",
      r.site_name ?? "",
      r.floor_name ?? "",
      r.quality === null ? "" : r.quality.toFixed(2),
      words.via[r.via],
      r.incident_ids.map((id) => incidentNumbers[id] ?? id).join(" "),
      r.event_id,
    ].map(csvField).join(","));
  }
  return `${lines.join("\r\n")}\r\n`;
}

/** Hands text to the browser as a file to keep. */
export function downloadText(fileName: string, text: string, mime = "text/csv;charset=utf-8"): void {
  // The mark at the start has spreadsheets read the file as UTF-8.
  const url = URL.createObjectURL(new Blob(["\ufeff", text], { type: mime }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** "investigation-2026-12-27-1432.csv" */
export function fileStamp(prefix: string, now = new Date()): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${prefix}-${dayKey(now)}-${two(now.getHours())}${two(now.getMinutes())}.csv`;
}
