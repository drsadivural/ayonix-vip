/**
 * What a person looks like apart from their face: the colours of what they
 * wear, to tell whether someone who comes back into view is someone seen a
 * moment (or a few minutes) ago.
 *
 * A person is three regions: the top of the head (hair, a hat or cap), the
 * upper body (shirt, jacket, a bag's strap) and the lower body (trousers, a
 * skirt). Each is a colour histogram of 16 bins: 12 hues for coloured pixels
 * and 4 lightness steps for grey ones (black, dark grey, light grey, white),
 * so a white shirt and a black one are told apart as surely as a red one and
 * a blue one, and a change of light moves a colour less than it moves its
 * brightness. Two people are compared region by region (the Bhattacharyya
 * coefficient: 1 for the same colours in the same shares), the upper body
 * counting most.
 *
 * Colours alone do not make a person: two people in black look alike. So a
 * match on looks is a lead, never a name: the tracker uses it to keep one
 * person's track through the face being lost, and recognition still has to
 * see the face again before a name is shown.
 */

/** A box in the picture's own fractions (0 to 1): left, top, width, height. */
export interface NBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A person's colours, region by region; a region is missing when it was out of the picture. */
export interface Appearance {
  head?: Float32Array;
  torso?: Float32Array;
  legs?: Float32Array;
}

export const REGIONS = ["head", "torso", "legs"] as const;
export type Region = (typeof REGIONS)[number];

/** How much each region counts when two people are compared. */
export const REGION_WEIGHT: Readonly<Record<Region, number>> = { head: 0.2, torso: 0.55, legs: 0.25 };

/** 12 hue bins for coloured pixels and 4 lightness bins for grey ones. */
export const HUE_BINS = 12;
export const BINS = HUE_BINS + 4;
/** A pixel is grey below this saturation, or below this brightness (too dark to have a colour). */
const GREY_SATURATION = 0.25;
const DARK = 0.2;
/** A region needs at least this many pixels to be described. */
const MIN_PIXELS = 24;

/** A picture's pixels: what a canvas's getImageData gives. */
export interface Snapshot {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/** The colour histogram of a rectangle of `snap` (pixel bounds), or null when it is too small. */
export function histogram(snap: Snapshot, x0: number, y0: number, x1: number, y1: number): Float32Array | null {
  const ax = Math.max(0, Math.floor(x0));
  const ay = Math.max(0, Math.floor(y0));
  const bx = Math.min(snap.width, Math.ceil(x1));
  const by = Math.min(snap.height, Math.ceil(y1));
  if (bx <= ax || by <= ay) return null;
  const h = new Float32Array(BINS);
  let n = 0;
  const d = snap.data;
  for (let y = ay; y < by; y++) {
    for (let x = ax; x < bx; x++) {
      const i = (y * snap.width + x) * 4;
      const r = d[i] / 255;
      const g = d[i + 1] / 255;
      const b = d[i + 2] / 255;
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const sat = max > 0 ? (max - min) / max : 0;
      if (sat < GREY_SATURATION || max < DARK) {
        h[HUE_BINS + Math.min(3, Math.floor(max * 4))] += 1;
      } else {
        const c = max - min;
        let hue = max === r ? ((g - b) / c) % 6 : max === g ? (b - r) / c + 2 : (r - g) / c + 4;
        hue = (hue * 60 + 360) % 360;
        // Shared between the two nearest hue bins, so a hue on a bin's edge
        // does not jump from one to the other between two frames.
        const f = hue / (360 / HUE_BINS) - 0.5;
        const lo = Math.floor(f);
        const w = f - lo;
        h[(lo + HUE_BINS) % HUE_BINS] += 1 - w;
        h[(lo + 1) % HUE_BINS] += w;
      }
      n++;
    }
  }
  if (n < MIN_PIXELS) return null;
  for (let k = 0; k < BINS; k++) h[k] /= n;
  return h;
}

/** Bhattacharyya coefficient of two histograms: 1 for the same, 0 for nothing in common. */
export function bhattacharyya(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let k = 0; k < Math.min(a.length, b.length); k++) s += Math.sqrt(a[k] * b[k]);
  return Math.min(1, s);
}

/**
 * How alike two people look, 0 to 1, over the regions both have (the upper
 * body is needed: without it there is too little to go by), or null.
 */
export function lookSimilarity(a: Appearance | null | undefined, b: Appearance | null | undefined): number | null {
  if (!a?.torso || !b?.torso) return null;
  let sum = 0;
  let weight = 0;
  for (const r of REGIONS) {
    const pa = a[r];
    const pb = b[r];
    if (!pa || !pb) continue;
    sum += REGION_WEIGHT[r] * bhattacharyya(pa, pb);
    weight += REGION_WEIGHT[r];
  }
  return weight > 0 ? sum / weight : null;
}

/** `old` moved towards `next` by `rate` (regions `next` lacks are kept as they were). */
export function blendLooks(old: Appearance | null | undefined, next: Appearance | null | undefined, rate = 0.3): Appearance | null {
  if (!old) return next ?? null;
  if (!next) return old;
  const out: Appearance = {};
  for (const r of REGIONS) {
    const a = old[r];
    const b = next[r];
    if (a && b) {
      const m = new Float32Array(BINS);
      let s = 0;
      for (let k = 0; k < BINS; k++) {
        m[k] = a[k] * (1 - rate) + b[k] * rate;
        s += m[k];
      }
      if (s > 0) for (let k = 0; k < BINS; k++) m[k] /= s;
      out[r] = m;
    } else if (a || b) {
      out[r] = (a ?? b)!;
    }
  }
  return out;
}

/** The part of a picture-fraction rectangle inside the picture, in its pixels, if most of it is. */
function region(snap: Snapshot, x0: number, y0: number, x1: number, y1: number, minInside = 0.6): [number, number, number, number] | null {
  const area = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  if (area <= 0) return null;
  const cx0 = Math.max(0, x0);
  const cy0 = Math.max(0, y0);
  const cx1 = Math.min(1, x1);
  const cy1 = Math.min(1, y1);
  const inside = Math.max(0, cx1 - cx0) * Math.max(0, cy1 - cy0);
  if (inside / area < minInside) return null;
  return [cx0 * snap.width, cy0 * snap.height, cx1 * snap.width, cy1 * snap.height];
}

function describe(snap: Snapshot, rects: Partial<Record<Region, [number, number, number, number] | null>>): Appearance | null {
  const out: Appearance = {};
  for (const r of REGIONS) {
    const rect = rects[r];
    const h = rect ? histogram(snap, ...rect) : null;
    if (h) out[r] = h;
  }
  return out.torso ? out : null;
}

/**
 * A person's looks from the person detector's box (picture fractions): the
 * top of the head, the upper body and the lower body, each from the middle of
 * the box (its edges are mostly background). A region cut off by the edge of
 * the picture is left out: the legs of someone close to the camera, say.
 */
export function lookOfBody(snap: Snapshot, body: NBox): Appearance | null {
  const { x, y, w, h } = body;
  const band = (top: number, bottom: number, width: number) =>
    region(snap, x + w * (0.5 - width / 2), y + h * top, x + w * (0.5 + width / 2), y + h * bottom);
  return describe(snap, {
    head: y > 0.005 ? band(0.0, 0.12, 0.4) : null,
    torso: band(0.22, 0.52, 0.6),
    legs: y + h < 0.995 ? band(0.6, 0.92, 0.5) : null,
  });
}

/**
 * A person's looks from their face alone, when the person detector has not
 * found their body: the hair or hat just above the face, and the clothes just
 * below the chin.
 */
export function lookBelowFace(snap: Snapshot, face: NBox): Appearance | null {
  const { x, y, w, h } = face;
  const cx = x + w / 2;
  return describe(snap, {
    head: region(snap, cx - w * 0.35, y - h * 0.3, cx + w * 0.35, y + h * 0.05),
    torso: region(snap, cx - w * 1.0, y + h * 1.25, cx + w * 1.0, y + h * 2.6),
  });
}

/**
 * The picture, small (at most `maxWidth` pixels across), for describing the
 * people in it: a few hundred pixels per region is plenty for their colours,
 * and reading back a small picture costs little.
 */
export function snapshotOf(source: CanvasImageSource, width: number, height: number, maxWidth = 192): Snapshot | null {
  if (!width || !height || typeof document === "undefined") return null;
  const k = Math.min(1, maxWidth / width);
  const cw = Math.max(1, Math.round(width * k));
  const ch = Math.max(1, Math.round(height * k));
  const canvas = document.createElement("canvas");
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  try {
    ctx.drawImage(source, 0, 0, cw, ch);
    const img = ctx.getImageData(0, 0, cw, ch);
    return { data: img.data, width: cw, height: ch };
  } catch {
    return null;
  }
}

/** What MediaPipe's object detector returns (the parts used here). */
export interface DetectorResult {
  detections?: Array<{
    boundingBox?: { originX: number; originY: number; width: number; height: number };
    categories?: Array<{ categoryName?: string; score?: number }>;
  }>;
}

/** The people a detection found, as boxes in the picture's fractions (cut to it). */
export function personBoxes(result: DetectorResult | null | undefined, width: number, height: number): NBox[] {
  if (!result?.detections || !width || !height) return [];
  const out: NBox[] = [];
  for (const d of result.detections) {
    const bb = d.boundingBox;
    const cat = d.categories?.[0];
    if (!bb || (cat?.categoryName && cat.categoryName !== "person")) continue;
    const x0 = Math.max(0, bb.originX / width);
    const y0 = Math.max(0, bb.originY / height);
    const x1 = Math.min(1, (bb.originX + bb.width) / width);
    const y1 = Math.min(1, (bb.originY + bb.height) / height);
    if (x1 - x0 > 0.01 && y1 - y0 > 0.02) out.push({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
  }
  return out;
}
