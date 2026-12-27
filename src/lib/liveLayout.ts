/**
 * The live camera grid, worked out without a screen: which layouts there are
 * and which to offer, which camera is in which place, which places are in
 * view, and how much picture each tile may ask for.
 *
 * A wall of hundreds of cameras is never hundreds of decoded streams: only
 * the places in view show a picture, a small tile asks for the camera's
 * second (smaller) stream, and past a set number of moving pictures the rest
 * show a still that refreshes every few seconds.
 */
import type { GridPreset } from "@/types/verification";

export interface GridShape { cols: number; rows: number; places: number }

export const GRID_SHAPES: Record<GridPreset, GridShape> = {
  "1x1": { cols: 1, rows: 1, places: 1 },
  "2x1": { cols: 2, rows: 1, places: 2 },
  "2x2": { cols: 2, rows: 2, places: 4 },
  "1+2": { cols: 2, rows: 2, places: 3 },
  "1+3": { cols: 3, rows: 2, places: 4 },
  "3x3": { cols: 3, rows: 3, places: 9 },
  "4x4": { cols: 4, rows: 4, places: 16 },
  "8x8": { cols: 8, rows: 8, places: 64 },
  "16x16": { cols: 16, rows: 16, places: 256 },
  "32x32": { cols: 32, rows: 32, places: 1024 },
};

/** The layouts an operator chooses between, smallest first. */
export const LAYOUT_ORDER: GridPreset[] = ["1x1", "2x1", "2x2", "3x3", "4x4", "8x8", "16x16", "32x32"];
/** The layouts a saved layout may have (the server's list). */
export const SAVABLE_LAYOUTS: readonly GridPreset[] = LAYOUT_ORDER;
/** The most cameras in one arrangement: the biggest grid, full. */
export const MAX_PLACES = 1024;

export const placesOf = (preset: GridPreset): number => GRID_SHAPES[preset].places;

/**
 * The layouts worth offering for this many cameras: a bigger one appears once
 * the one before it cannot hold them all. The one in use is always offered.
 */
export function offeredLayouts(cameras: number, current?: GridPreset): GridPreset[] {
  return LAYOUT_ORDER.filter((p, i) => i === 0 || cameras > placesOf(LAYOUT_ORDER[i - 1]) || p === current);
}

/** The smallest layout that holds this many cameras. */
export function layoutFor(cameras: number): GridPreset {
  return LAYOUT_ORDER.find((p) => placesOf(p) >= cameras) ?? "32x32";
}

/** An arrangement: one entry per place in reading order, null for an empty place. */
export type Tiles = Array<string | null>;

const trimmed = (tiles: Tiles): Tiles => {
  let end = tiles.length;
  while (end > 0 && tiles[end - 1] == null) end--;
  return end === tiles.length ? tiles : tiles.slice(0, end);
};

/** The cameras in an arrangement, in order. */
export const openIds = (tiles: Tiles): string[] => tiles.filter((id): id is string => typeof id === "string");

/** What storage or a server held, made safe: strings and nulls, no camera twice, no more than fits. */
export function cleanTiles(value: unknown, max = MAX_PLACES): Tiles {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: Tiles = [];
  for (const v of value.slice(0, max)) {
    if (typeof v === "string" && v.length > 0 && !seen.has(v)) { seen.add(v); out.push(v); }
    else out.push(null);
  }
  return trimmed(out);
}

/** Puts a camera in the first empty place. Returns the same arrangement when it is there already or nothing is free. */
export function placeCamera(tiles: Tiles, id: string, capacity = MAX_PLACES): Tiles {
  if (tiles.includes(id)) return tiles;
  const hole = tiles.indexOf(null);
  if (hole >= 0 && hole < capacity) return tiles.map((t, i) => (i === hole ? id : t));
  if (tiles.length >= capacity) return tiles;
  return [...tiles, id];
}

/** Puts several cameras in, in order, until nothing is free. */
export function placeCameras(tiles: Tiles, ids: string[], capacity = MAX_PLACES): Tiles {
  return ids.reduce((acc, id) => placeCamera(acc, id, capacity), tiles);
}

/** Takes a camera out. The others keep their places. */
export function removeCamera(tiles: Tiles, id: string): Tiles {
  return tiles.includes(id) ? trimmed(tiles.map((t) => (t === id ? null : t))) : tiles;
}

/** Moves the tile at one place to another; what was there takes its place. */
export function moveTile(tiles: Tiles, from: number, to: number): Tiles {
  if (from === to || from < 0 || to < 0 || from >= MAX_PLACES || to >= MAX_PLACES) return tiles;
  const next = tiles.slice();
  while (next.length <= Math.max(from, to)) next.push(null);
  [next[from], next[to]] = [next[to], next[from]];
  return trimmed(next);
}

/** Puts a camera in a given place, moving it if it is elsewhere and swapping with what is there. */
export function dropCamera(tiles: Tiles, id: string, to: number): Tiles {
  const from = tiles.indexOf(id);
  if (from >= 0) return moveTile(tiles, from, to);
  if (to < 0 || to >= MAX_PLACES) return tiles;
  const next = tiles.slice();
  while (next.length <= to) next.push(null);
  const displaced = next[to];
  next[to] = id;
  return displaced == null ? trimmed(next) : placeCamera(next, displaced);
}

/** Keeps only cameras that still exist. */
export function keepKnown(tiles: Tiles, known: (id: string) => boolean): Tiles {
  return tiles.some((t) => t != null && !known(t)) ? trimmed(tiles.map((t) => (t != null && known(t) ? t : null))) : tiles;
}

export interface Shown {
  /** One entry per place of the layout. */
  tiles: Tiles;
  /** True when each place shown is the same place in the arrangement, so tiles can be dragged. */
  arranged: boolean;
}

/**
 * What a layout shows of an arrangement. A layout with room for it shows it
 * as arranged, holes and all. A smaller one shows the first cameras, with the
 * chosen one kept in view in the last place.
 */
export function shownTiles(tiles: Tiles, preset: GridPreset, focusedId?: string | null): Shown {
  const n = placesOf(preset);
  if (tiles.length <= n) return { tiles: [...tiles, ...Array<null>(n - tiles.length).fill(null)], arranged: true };
  const ids = openIds(tiles);
  const shown: Tiles = ids.slice(0, n);
  if (focusedId && ids.includes(focusedId) && !shown.includes(focusedId)) shown[n - 1] = focusedId;
  while (shown.length < n) shown.push(null);
  return { tiles: shown, arranged: false };
}

/* ── Geometry and what is in view ─────────────────────────────────────────── */

export const GRID_GAP = 8;
export const GRID_PAD = 8;
/** A tile is never narrower than this in a grid of this many columns: past it the grid scrolls. */
export const minTileWidth = (cols: number): number => (cols <= 4 ? 0 : cols <= 8 ? 128 : cols <= 16 ? 112 : 96);

export interface GridGeometry { tileW: number; tileH: number; width: number; height: number; scrolls: boolean }

/** Tile and grid sizes for a viewport. Up to 4 columns the grid fills the viewport; bigger grids keep a readable tile and scroll. */
export function gridGeometry(viewW: number, viewH: number, shape: Pick<GridShape, "cols" | "rows">): GridGeometry {
  const { cols, rows } = shape;
  const fitW = (viewW - 2 * GRID_PAD - GRID_GAP * (cols - 1)) / cols;
  const fitH = (viewH - 2 * GRID_PAD - GRID_GAP * (rows - 1)) / rows;
  const minW = minTileWidth(cols);
  const tileW = Math.max(minW, fitW, 0);
  const tileH = minW > 0 ? Math.max(fitH, (tileW * 9) / 16) : Math.max(fitH, 0);
  const width = cols * tileW + GRID_GAP * (cols - 1) + 2 * GRID_PAD;
  const height = rows * tileH + GRID_GAP * (rows - 1) + 2 * GRID_PAD;
  return { tileW, tileH, width, height, scrolls: width > viewW + 0.5 || height > viewH + 0.5 };
}

/** The places in view (plus one row and column around, so a scroll does not show blanks), as indexes. */
export function placesInView(
  scrollLeft: number, scrollTop: number, viewW: number, viewH: number,
  geo: Pick<GridGeometry, "tileW" | "tileH">, shape: Pick<GridShape, "cols" | "rows">, overscan = 1,
): Set<number> {
  const stepX = geo.tileW + GRID_GAP;
  const stepY = geo.tileH + GRID_GAP;
  const visible = new Set<number>();
  if (stepX <= GRID_GAP || stepY <= GRID_GAP) return visible;
  const c0 = Math.max(0, Math.floor((scrollLeft - GRID_PAD) / stepX) - overscan);
  const c1 = Math.min(shape.cols - 1, Math.floor((scrollLeft + viewW - GRID_PAD) / stepX) + overscan);
  const r0 = Math.max(0, Math.floor((scrollTop - GRID_PAD) / stepY) - overscan);
  const r1 = Math.min(shape.rows - 1, Math.floor((scrollTop + viewH - GRID_PAD) / stepY) + overscan);
  for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) visible.add(r * shape.cols + c);
  return visible;
}

/* ── How much each tile shows ─────────────────────────────────────────────── */

/** full: header bar and controls. compact: name and status over the picture. micro: status and name only. */
export type TileDensity = "full" | "compact" | "micro";
export const densityFor = (tileW: number): TileDensity => (tileW >= 300 ? "full" : tileW >= 150 ? "compact" : "micro");

/** main: the camera's full stream. sub: its second, smaller stream. still: a picture refreshed every few seconds. none: no picture. */
export type StreamMode = "main" | "sub" | "still" | "none";
/** The most moving pictures at once. */
export const LIVE_STREAM_BUDGET = 16;
/** How often a still refreshes. */
export const STILL_REFRESH_MS = 5000;

/**
 * What each place may ask of its camera. Out of view: nothing. A few big
 * tiles: the full stream. Smaller: the second stream. Tiny, or past the
 * budget of moving pictures: a still. The chosen tile is served first.
 */
export function streamPlan(
  shown: Tiles, inView: Set<number> | null, tileW: number, places: number,
  focusedId?: string | null, budget = LIVE_STREAM_BUDGET,
): StreamMode[] {
  const want: StreamMode[] = shown.map((id, i) => {
    if (id == null || (inView && !inView.has(i))) return "none";
    if (places <= 4 || tileW >= 640) return "main";
    return tileW >= 150 ? "sub" : "still";
  });
  let live = 0;
  const grant = (i: number) => {
    if (want[i] !== "main" && want[i] !== "sub") return;
    if (live < budget) live++;
    else want[i] = "still";
  };
  const first = focusedId ? shown.indexOf(focusedId) : -1;
  if (first >= 0) grant(first);
  want.forEach((_, i) => { if (i !== first) grant(i); });
  return want;
}

/* ── Digital zoom ─────────────────────────────────────────────────────────── */

export interface Zoom { scale: number; x: number; y: number }
export const NO_ZOOM: Zoom = { scale: 1, x: 0, y: 0 };
export const MAX_ZOOM = 8;

/** Keeps the picture covering its tile: x and y are the offset of the picture's centre, as a fraction of the tile. */
export function clampZoom(z: Zoom): Zoom {
  const scale = Math.min(MAX_ZOOM, Math.max(1, z.scale));
  const limit = (scale - 1) / 2;
  const clamp = (v: number) => Math.min(limit, Math.max(-limit, v));
  return { scale, x: clamp(z.x), y: clamp(z.y) };
}

/** Zooms by a factor about a point of the tile (0..1 across and down), which stays under the pointer. */
export function zoomAbout(z: Zoom, factor: number, px = 0.5, py = 0.5): Zoom {
  const scale = Math.min(MAX_ZOOM, Math.max(1, z.scale * factor));
  const k = scale / z.scale;
  const dx = px - 0.5;
  const dy = py - 0.5;
  return clampZoom({ scale, x: dx - (dx - z.x) * k, y: dy - (dy - z.y) * k });
}

/* ── What a camera is doing ───────────────────────────────────────────────── */

/** on: working. off: not set up for this camera. unavailable: set up, but cannot work now. */
export type FunctionState = "on" | "off" | "unavailable";
export interface TileFunctions { detection: FunctionState; extraction: FunctionState; recognition: FunctionState; recording: FunctionState }

export interface FunctionFacts {
  /** What the device hosting the camera does with its faces, when it is on an edge device. */
  edgeRole?: "detection" | "extraction" | "recognition" | null;
  /** True while the recognition server is sending results for this camera. */
  analysing?: boolean;
  online: boolean;
  /** People enrolled, or null when that is not known. */
  enrolled: number | null;
}

/**
 * The state of each function for a tile's icons, from what is known and
 * nothing else. Recognition is unavailable when nobody is enrolled: there is
 * nobody to recognise. Cameras are not recorded by this system.
 */
export function tileFunctions(f: FunctionFacts): TileFunctions {
  const level = f.edgeRole === "recognition" ? 3 : f.edgeRole === "extraction" ? 2 : f.edgeRole === "detection" ? 1 : f.analysing ? 3 : 0;
  const state = (needed: number): FunctionState => (level < needed ? "off" : f.online ? "on" : "unavailable");
  const recognition = state(3);
  return {
    detection: state(1),
    extraction: state(2),
    recognition: recognition === "on" && f.enrolled === 0 ? "unavailable" : recognition,
    recording: "off",
  };
}
