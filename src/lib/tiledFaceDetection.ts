/**
 * Faces in a photo of any size, with the browser's face detector.
 *
 * The detector (MediaPipe BlazeFace short-range) looks at a 128-pixel copy of
 * what it is given and is made for faces near the camera. In a group photo,
 * or one taken from a few metres, every face shrinks to a few pixels in that
 * copy and none is found. So the photo is looked at whole, then in
 * overlapping square tiles, each a closer view (the long side cut into 2, 3,
 * 4 and 6), and the faces found are mapped back to the photo and merged: a
 * face seen in several tiles counts once, and a part of a face seen up close
 * gives way to the whole face.
 */

/** A face in the photo, in its pixels. */
export interface FaceBox {
  x: number;
  y: number;
  width: number;
  height: number;
  score: number;
  /** Found in the whole photo, or only up close in a tile. */
  source?: "photo" | "tile";
  /** The detector's face points (eyes, nose, mouth, ears), in the photo's pixels. */
  keypoints?: { x: number; y: number }[];
}

/** What the detector returns (MediaPipe's FaceDetector.detect). */
interface Detection {
  boundingBox?: { originX: number; originY: number; width: number; height: number };
  categories?: { score: number }[];
  /** Normalised to the image the detector looked at. */
  keypoints?: { x: number; y: number }[];
}
export interface FaceDetectorLike {
  detect(image: HTMLCanvasElement): { detections?: Detection[] };
}

export interface Tile {
  x: number;
  y: number;
  size: number;
}

/** How many tiles the long side is cut into, at each closer look. */
export const ZOOM_LEVELS = [2, 3, 4, 6];
/** Neighbouring tiles overlap by this much of a tile, so a face on an edge is whole in one of them. */
const OVERLAP = 0.25;
/** Tiles are drawn at most this big for the detector (it looks at 128 pixels). */
const TILE_PIXELS = 256;

/**
 * The tiles of a width × height photo: squares whose side is its long side
 * cut into `n` (plus the overlap), spread evenly to cover it.
 */
export function tilesFor(width: number, height: number, n: number): Tile[] {
  const long = Math.max(width, height);
  const size = Math.min(Math.round((long / n) * (1 + OVERLAP)), Math.min(width, height));
  if (size <= 0) return [];
  const step = size * (1 - OVERLAP);
  const along = (extent: number) => {
    if (extent <= size) return [0];
    const count = Math.ceil((extent - size) / step) + 1;
    return Array.from({ length: count }, (_, i) => Math.round((i * (extent - size)) / (count - 1)));
  };
  const tiles: Tile[] = [];
  for (const y of along(height)) for (const x of along(width)) tiles.push({ x, y, size });
  return tiles;
}

/** How many views a look at a width × height photo takes at these zoom levels (the photo, then its tiles). */
export function viewsFor(width: number, height: number, levels: readonly number[]): number {
  return 1 + levels.reduce((n, level) => n + tilesFor(width, height, level).length, 0);
}

/**
 * The closest look (the first of `choices`, finest first) that takes at most
 * `budgetMs` where one view takes `msPerView`; the coarsest when none does.
 * Unmeasured (0), the middle choice.
 */
export function affordableLevels(
  width: number,
  height: number,
  msPerView: number,
  budgetMs: number,
  choices: readonly (readonly number[])[],
): readonly number[] {
  if (!msPerView) return choices[Math.floor((choices.length - 1) / 2)];
  return choices.find((levels) => viewsFor(width, height, levels) * msPerView <= budgetMs) ?? choices[choices.length - 1];
}

function overlap(a: FaceBox, b: FaceBox): { iou: number; ofSmaller: number } {
  const ix = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  const inter = ix * iy;
  const areaA = a.width * a.height;
  const areaB = b.width * b.height;
  const union = areaA + areaB - inter;
  return { iou: union > 0 ? inter / union : 0, ofSmaller: Math.min(areaA, areaB) > 0 ? inter / Math.min(areaA, areaB) : 0 };
}

/**
 * Each face once: the surest box stays, and any box that overlaps it (the
 * same face from another tile) or is mostly inside it, or holds it mostly
 * inside itself (a part of a face up close; a coarse box around two faces
 * side by side), goes.
 */
export function mergeFaces(boxes: FaceBox[], iou = 0.3, contained = 0.6): FaceBox[] {
  const kept: FaceBox[] = [];
  for (const box of [...boxes].sort((a, b) => b.score - a.score)) {
    const covered = kept.some((k) => {
      const o = overlap(k, box);
      return o.iou >= iou || o.ofSmaller >= contained;
    });
    if (!covered) kept.push(box);
  }
  return kept;
}

function boxesOf(
  result: { detections?: Detection[] },
  offsetX: number,
  offsetY: number,
  scale: number,
  minScore: number,
  source: FaceBox["source"],
  /** The size of the image looked at, in its own pixels (for the face points). */
  seenW = 0,
  seenH = 0,
): FaceBox[] {
  const out: FaceBox[] = [];
  for (const d of result.detections ?? []) {
    const bb = d.boundingBox;
    const score = d.categories?.[0]?.score ?? 0;
    if (!bb || score < minScore || bb.width <= 0 || bb.height <= 0) continue;
    const keypoints =
      d.keypoints?.length && seenW > 0 && seenH > 0
        ? d.keypoints.map((k) => ({ x: offsetX + k.x * seenW * scale, y: offsetY + k.y * seenH * scale }))
        : undefined;
    out.push({ x: offsetX + bb.originX * scale, y: offsetY + bb.originY * scale, width: bb.width * scale, height: bb.height * scale, score, source, ...(keypoints ? { keypoints } : {}) });
  }
  return out;
}

/** A box in a crop, as fractions of its width and height. */
export interface CropBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The face with a margin of half its size, at most 256 pixels wide: what the
 * face check looks at; and where the face is in it.
 */
export function faceCrop(photo: HTMLCanvasElement, f: FaceBox): { canvas: HTMLCanvasElement; face: CropBox } {
  const pad = Math.max(f.width, f.height) * 0.5;
  const x = Math.max(0, f.x - pad);
  const y = Math.max(0, f.y - pad);
  const w = Math.min(photo.width - x, f.width + pad * 2);
  const h = Math.min(photo.height - y, f.height + pad * 2);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(Math.min(256, w)));
  canvas.height = Math.max(1, Math.round((canvas.width * h) / w));
  canvas.getContext("2d")?.drawImage(photo, x, y, w, h, 0, 0, canvas.width, canvas.height);
  return { canvas, face: { x: (f.x - x) / w, y: (f.y - y) / h, width: f.width / w, height: f.height / h } };
}

/** Where a face mesh's points lie in its crop (points as fractions of the crop), or null for none. */
export function landmarksBox(points: ReadonlyArray<{ x: number; y: number }> | undefined | null): CropBox | null {
  if (!points || points.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** How much two boxes in a crop are the same box (intersection over union). */
export function cropOverlap(a: CropBox, b: CropBox): number {
  const as = { ...a, score: 0 };
  const bs = { ...b, score: 0 };
  return overlap(as, bs).iou;
}

export interface TiledResult {
  faces: FaceBox[];
  /** How many views the detector looked at (the photo, then its tiles). */
  views: number;
  /** The score a face needed in the whole photo: the first of the thresholds that found any. */
  threshold: number;
  ms: number;
}

/** Up close, a lower score is mostly leaves, fences and the backs of heads. */
export const TILE_THRESHOLD = 0.5;
/** Tile faces are taken at this lower score when nothing surer is found anywhere. */
export const TILE_FALLBACK_THRESHOLD = 0.35;
/**
 * A face found only up close needs this score, or the face check's yes. The
 * check (a face mesh) turns down the backs of heads and patterns, but also a
 * real face turned well away, which the detector is usually sure of.
 */
export const SURE_TILE_SCORE = 0.7;
/** The face the check finds must be where the box is: this much the same box, at least. */
const CHECK_OVERLAP = 0.3;

/**
 * What the detector found in one view of the photo, in the photo's pixels:
 * the whole photo (tile null) or one tile.
 */
export type LookAt = (tile: Tile | null) => FaceBox[];

/**
 * The faces in a width × height photo, surest first, from what `look` finds
 * in each view of it. The whole photo is judged as the panel always did: the
 * first of the thresholds that finds any face. The tiles add the faces they
 * are sure of. With `confirm` (a face check), a face below SURE_TILE_SCORE
 * must pass it: one found up close always, one in the whole photo when a
 * surer face shows what the photo's faces look like. With `confirmAll`,
 * every face must pass it, however sure the detector is (a live picture,
 * where a box on a wall or between two people must never be shown); without
 * a check to run, only faces of SURE_TILE_SCORE are kept then. Faces smaller
 * than `minFace` pixels (too small to recognise anyone by) are left out.
 */
export function findFaces(
  width: number,
  height: number,
  look: LookAt,
  {
    thresholds = [0.5, 0.3, 0.2],
    minFace = 20,
    levels = ZOOM_LEVELS,
    confirm,
    confirmAll = false,
  }: { thresholds?: number[]; minFace?: number; levels?: readonly number[]; confirm?: (face: FaceBox) => boolean; confirmAll?: boolean } = {},
): { faces: FaceBox[]; views: number; threshold: number } {
  const big = (f: FaceBox) => Math.min(f.width, f.height) >= minFace;
  const lowest = Math.min(...thresholds);

  const whole = look(null).filter((f) => big(f) && f.score >= lowest).map((f) => ({ ...f, source: "photo" as const }));
  let threshold = thresholds[thresholds.length - 1];
  let wholeFaces: FaceBox[] = [];
  for (const th of thresholds) {
    const found = whole.filter((f) => f.score >= th);
    if (found.length > 0) {
      wholeFaces = found;
      threshold = th;
      break;
    }
  }

  const close: FaceBox[] = [];
  let views = 1;
  for (const n of levels) {
    for (const t of tilesFor(width, height, n)) {
      for (const f of look(t)) if (big(f) && f.score >= TILE_FALLBACK_THRESHOLD) close.push({ ...f, source: "tile" });
      views += 1;
    }
  }

  const candidates = [...wholeFaces, ...close.filter((f) => f.score >= TILE_THRESHOLD)];
  // With a sure face in the photo, a weak box from the whole photo is checked
  // too (it is often something else: a rocket, a poster); without one, it is
  // shown as it always was.
  const anySure = candidates.some((f) => f.score >= SURE_TILE_SCORE);
  const verdicts = new Map<FaceBox, boolean>();
  const passes = (f: FaceBox, sure: number) => {
    if (confirmAll && !confirm) return f.score >= SURE_TILE_SCORE;
    if (!confirm) return true;
    if (!confirmAll && f.score >= sure) return true;
    if (!confirmAll && f.source === "photo" && !anySure) return true;
    let ok = verdicts.get(f);
    if (ok === undefined) {
      try {
        ok = confirm(f);
      } catch {
        ok = true; // the check failed to run: the face is shown, as without it
      }
      verdicts.set(f, ok);
    }
    return ok;
  };
  // Merged, then checked; a box that fails goes, and what it covered gets its turn.
  const settle = (pool: FaceBox[], sure: number) => {
    for (;;) {
      const merged = mergeFaces(pool);
      const failed = new Set(merged.filter((f) => !passes(f, sure)));
      if (failed.size === 0) return merged;
      pool = pool.filter((f) => !failed.has(f));
    }
  };
  let faces = settle(candidates, SURE_TILE_SCORE);
  // Nothing sure anywhere: the less sure faces up close, each checked.
  if (faces.length === 0) faces = settle(close, Infinity);
  return { faces, views, threshold };
}

/**
 * The faces in `photo` (a canvas), with the browser's detector: the whole
 * photo, then its tiles drawn at most TILE_PIXELS across (findFaces). With
 * `findFace` (where a face mesh finds a face in a crop, or null), the check
 * is that it finds one where the box is.
 */
export function detectFacesTiled(
  photo: HTMLCanvasElement,
  detector: FaceDetectorLike,
  {
    findFace,
    ...options
  }: {
    thresholds?: number[];
    minFace?: number;
    levels?: readonly number[];
    confirmAll?: boolean;
    findFace?: (crop: HTMLCanvasElement) => CropBox | null;
  } = {},
): TiledResult {
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const tile = document.createElement("canvas");
  const ctx = tile.getContext("2d");
  const look: LookAt = (t) => {
    if (!t) return boxesOf(detector.detect(photo), 0, 0, 1, 0, "photo", photo.width, photo.height);
    if (!ctx) return [];
    const px = Math.min(t.size, TILE_PIXELS);
    if (tile.width !== px) {
      tile.width = px;
      tile.height = px;
    }
    ctx.drawImage(photo, t.x, t.y, t.size, t.size, 0, 0, px, px);
    return boxesOf(detector.detect(tile), t.x, t.y, t.size / px, 0, "tile", px, px);
  };
  const confirm = findFace
    ? (f: FaceBox) => {
        const crop = faceCrop(photo, f);
        const seen = findFace(crop.canvas);
        return !!seen && cropOverlap(seen, crop.face) >= CHECK_OVERLAP;
      }
    : undefined;
  const result = findFaces(photo.width, photo.height, look, { ...options, confirm });
  const ms = (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0;
  return { ...result, ms };
}
