/**
 * The Sites page's arithmetic, kept apart from what draws it: where a camera
 * is on a plan and what it sees, where cameras are relative to each other
 * outdoors, what a plan file must be, and what is typed into a form.
 */
import type { BuildingRow, FloorRow, MapCamera, SiteRow } from "./data";

export type CameraStatus = "ONLINE" | "OFFLINE" | "ERROR" | "UNKNOWN";

/** A camera's status as the page knows it: anything unrecognised is unknown. */
export function statusOf(status: string | null | undefined): CameraStatus {
  return status === "ONLINE" || status === "OFFLINE" || status === "ERROR" ? status : "UNKNOWN";
}

/** Green online, red offline, amber error, gray unknown: the marker, its dot and the wedge. */
export const STATUS_TONE: Record<CameraStatus, { marker: string; dot: string; fill: string; text: string }> = {
  ONLINE: { marker: "bg-success text-white", dot: "bg-success", fill: "hsl(var(--success))", text: "text-success" },
  OFFLINE: { marker: "bg-destructive text-white", dot: "bg-destructive", fill: "hsl(var(--destructive))", text: "text-destructive" },
  ERROR: { marker: "bg-warning text-white", dot: "bg-warning", fill: "hsl(var(--warning))", text: "text-warning" },
  UNKNOWN: { marker: "bg-muted-foreground text-white", dot: "bg-muted-foreground", fill: "hsl(var(--muted-foreground))", text: "text-muted-foreground" },
};

export const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/** A place on the plan: a fraction across and down, kept inside it. */
export const clamp01 = (v: number) => clamp(Number.isFinite(v) ? v : 0, 0, 1);

/** Degrees as the database keeps a heading: 0 up to, not including, 360. */
export function normaliseHeading(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  const d = ((deg % 360) + 360) % 360;
  return d >= 360 ? 0 : d;
}

/** What a camera sees when nobody has said: straight up the plan, a quarter turn wide, a short way. */
export const DEFAULT_VIEW = { heading: 0, fov: 90, range: 0.15 };
export const FOV_MIN = 10;
export const FOV_MAX = 360;
export const RANGE_MIN = 0.03;
export const RANGE_MAX = 1;

export interface View {
  heading: number;
  fov: number;
  range: number;
}

/** A camera's view, with the defaults where the row has none, inside what the database accepts. */
export function viewOf(c: Pick<MapCamera, "map_heading" | "map_fov" | "map_range">): View {
  return {
    heading: normaliseHeading(c.map_heading ?? DEFAULT_VIEW.heading),
    fov: clamp(c.map_fov ?? DEFAULT_VIEW.fov, FOV_MIN, FOV_MAX),
    range: clamp(c.map_range ?? DEFAULT_VIEW.range, RANGE_MIN, RANGE_MAX),
  };
}

/** The plan's drawing space: 1000 across, and as tall as the image's shape makes it. */
export const PLAN_UNITS = 1000;
export function planBox(width: number | null | undefined, height: number | null | undefined): { w: number; h: number } {
  const ok = !!width && !!height && width > 0 && height > 0;
  return { w: PLAN_UNITS, h: ok ? Math.round((PLAN_UNITS * height!) / width!) : 750 };
}

const round = (n: number) => Math.round(n * 100) / 100;

/**
 * The field of view as an SVG path in the plan's drawing space. The heading is
 * degrees clockwise from the top of the plan; the range is a fraction of the
 * plan's width. A full circle is drawn as one.
 */
export function wedgePath(x: number, y: number, view: View, box: { w: number; h: number }): string {
  const cx = round(x * box.w);
  const cy = round(y * box.h);
  const r = round(view.range * box.w);
  if (view.fov >= 359.5) {
    return `M ${round(cx - r)} ${cy} a ${r} ${r} 0 1 0 ${round(2 * r)} 0 a ${r} ${r} 0 1 0 ${round(-2 * r)} 0 Z`;
  }
  const point = (deg: number) => {
    const rad = (deg * Math.PI) / 180;
    return `${round(cx + r * Math.sin(rad))} ${round(cy - r * Math.cos(rad))}`;
  };
  const from = view.heading - view.fov / 2;
  const to = view.heading + view.fov / 2;
  return `M ${cx} ${cy} L ${point(from)} A ${r} ${r} 0 ${view.fov > 180 ? 1 : 0} 1 ${point(to)} Z`;
}

/** Where a pointer is on the plan, as fractions of it. */
export function fractionIn(rect: { left: number; top: number; width: number; height: number }, clientX: number, clientY: number): { x: number; y: number } {
  if (rect.width <= 0 || rect.height <= 0) return { x: 0.5, y: 0.5 };
  return { x: clamp01((clientX - rect.left) / rect.width), y: clamp01((clientY - rect.top) / rect.height) };
}

export function isInside(rect: { left: number; top: number; width: number; height: number }, clientX: number, clientY: number): boolean {
  return clientX >= rect.left && clientX <= rect.left + rect.width && clientY >= rect.top && clientY <= rect.top + rect.height;
}

// ── Plan files ───────────────────────────────────────────────────────────────

export const PLAN_TYPES = ["image/png", "image/jpeg", "image/webp", "image/svg+xml"] as const;
export const PLAN_MAX_BYTES = 20 * 1024 * 1024;
const EXTENSION: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/svg+xml": "svg" };

/** Why a file cannot be a plan, or null when it can. */
export function planFileProblem(file: { type: string; size: number }): "type" | "size" | null {
  if (!(PLAN_TYPES as readonly string[]).includes(file.type)) return "type";
  if (file.size > PLAN_MAX_BYTES) return "size";
  return null;
}

/** The plan's place in the floor-plans bucket: <tenant>/<floor>/<file>. A new name each time, so a replaced plan is never a stale copy. */
export function planObjectPath(tenantId: string, floorId: string, type: string, now = Date.now()): string {
  return `${tenantId}/${floorId}/plan-${now}.${EXTENSION[type] ?? "img"}`;
}

/** An SVG's size from its own text (width/height, or its viewBox), for browsers that report none. */
export function svgSize(source: string): { width: number; height: number } | null {
  const tag = /<svg\b[^>]*>/i.exec(source)?.[0];
  if (!tag) return null;
  const attr = (name: string) => {
    const m = new RegExp(`\\s${name}\\s*=\\s*["']\\s*([0-9.]+)(px)?\\s*["']`, "i").exec(tag);
    return m ? Number(m[1]) : NaN;
  };
  const w = attr("width");
  const h = attr("height");
  if (w > 0 && h > 0) return { width: Math.round(w), height: Math.round(h) };
  const box = /\sviewBox\s*=\s*["']\s*[-0-9.]+[\s,]+[-0-9.]+[\s,]+([0-9.]+)[\s,]+([0-9.]+)\s*["']/i.exec(tag);
  if (box && Number(box[1]) > 0 && Number(box[2]) > 0) return { width: Math.round(Number(box[1])), height: Math.round(Number(box[2])) };
  return null;
}

// ── Forms ────────────────────────────────────────────────────────────────────

/** A typed latitude or longitude: null when left empty, NaN when it is not one. */
export function parseCoordinate(typed: string, kind: "lat" | "lng"): number | null {
  const s = typed.trim().replace(",", ".");
  if (!s) return null;
  if (!/^-?\d+(\.\d+)?$/.test(s)) return NaN;
  const n = Number(s);
  const limit = kind === "lat" ? 90 : 180;
  return n >= -limit && n <= limit ? n : NaN;
}

/** Both or neither: a position needs a latitude and a longitude. */
export function coordinatesProblem(lat: number | null, lng: number | null): "invalid" | "pair" | null {
  if (Number.isNaN(lat) || Number.isNaN(lng)) return "invalid";
  if ((lat === null) !== (lng === null)) return "pair";
  return null;
}

/** What to add and what to take away to turn one set of ids into another. */
export function diffIds(before: readonly string[], after: readonly string[]): { add: string[]; remove: string[] } {
  const was = new Set(before);
  const now = new Set(after);
  return { add: [...now].filter((id) => !was.has(id)), remove: [...was].filter((id) => !now.has(id)) };
}

// ── The tree ─────────────────────────────────────────────────────────────────

export interface FloorNode extends FloorRow {
  cameras: number;
}
export interface BuildingNode extends BuildingRow {
  floors: FloorNode[];
  cameras: number;
}
export interface SiteNode extends SiteRow {
  buildings: BuildingNode[];
  cameras: number;
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { numeric: true });

/** Sites with their buildings and floors (floors from the top down), each with how many cameras are in it. */
export function buildTree(sites: SiteRow[], buildings: BuildingRow[], floors: FloorRow[], cameras: Pick<MapCamera, "site_id" | "building_id" | "floor_id">[]): SiteNode[] {
  const count = (key: "site_id" | "building_id" | "floor_id", id: string) => cameras.filter((c) => c[key] === id).length;
  return [...sites].sort(byName).map((s) => ({
    ...s,
    cameras: count("site_id", s.id),
    buildings: buildings
      .filter((b) => b.site_id === s.id)
      .sort(byName)
      .map((b) => ({
        ...b,
        cameras: count("building_id", b.id),
        floors: floors
          .filter((f) => f.building_id === b.id)
          .sort((x, y) => y.level - x.level || byName(x, y))
          .map((f) => ({ ...f, cameras: count("floor_id", f.id) })),
      })),
  }));
}

/** Cameras that are in no site. */
export function unassigned<T extends Pick<MapCamera, "site_id">>(cameras: T[]): T[] {
  return cameras.filter((c) => !c.site_id);
}

/** Where a camera is, in words: "Headquarters › Main building › Ground floor", or "" for nowhere. */
export function placeLabel(c: Pick<MapCamera, "site_id" | "building_id" | "floor_id">, sites: SiteRow[], buildings: BuildingRow[], floors: FloorRow[]): string {
  return [
    sites.find((s) => s.id === c.site_id)?.name,
    buildings.find((b) => b.id === c.building_id)?.name,
    floors.find((f) => f.id === c.floor_id)?.name,
  ].filter(Boolean).join(" › ");
}

// ── Outdoors, without a map service ──────────────────────────────────────────

export interface GeoPoint {
  id: string;
  lat: number;
  lng: number;
}
export interface Plotted {
  id: string;
  x: number;
  y: number;
}

/**
 * Places relative to each other in a box: east to the right, north up, the
 * same scale both ways (a degree of longitude is shorter away from the
 * equator), centred, with a margin. One place alone sits in the middle.
 */
export function scatter(points: GeoPoint[], width: number, height: number, margin = 40): { plotted: Plotted[]; metresAcross: number } {
  if (!points.length) return { plotted: [], metresAcross: 0 };
  const midLat = points.reduce((sum, p) => sum + p.lat, 0) / points.length;
  const kx = Math.cos((midLat * Math.PI) / 180) * 111_320;
  const ky = 110_540;
  const xs = points.map((p) => p.lng * kx);
  const ys = points.map((p) => p.lat * ky);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const innerW = Math.max(1, width - 2 * margin);
  const innerH = Math.max(1, height - 2 * margin);
  const scale = spanX === 0 && spanY === 0 ? 1 : Math.min(innerW / (spanX || 1e-9), innerH / (spanY || 1e-9));
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  return {
    plotted: points.map((p, i) => ({
      id: p.id,
      x: round(width / 2 + (xs[i] - cx) * scale),
      y: round(height / 2 - (ys[i] - cy) * scale),
    })),
    metresAcross: spanX === 0 && spanY === 0 ? 0 : innerW / scale,
  };
}

/** A round length for the scale bar that fits in about a quarter of the box: 1, 2 or 5 times a power of ten. */
export function scaleBar(metresAcross: number): number {
  if (!(metresAcross > 0)) return 0;
  const target = metresAcross / 4;
  const pow = 10 ** Math.floor(Math.log10(target));
  const step = [5, 2, 1].find((s) => s * pow <= target) ?? 1;
  return step * pow;
}
