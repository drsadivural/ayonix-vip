/**
 * Seeing the face in a dark event photo. A webcam in a dim room keeps its
 * frame rate by shortening its exposure, and the face it sees is nearly
 * black: on one server, a third of the webcam events' photos had the face's
 * middle tone at about 22 of 255, against 111 in the others.
 *
 * For viewing, such a photo is lifted: stretched between the face's own
 * darkest and brightest tones, then a gamma brings its middle tone up. The
 * stored photo is not changed; the viewer shows the original on request.
 */

/** Tones of a picture, as luminance 0-255: its darkest (1st percentile), middle and brightest (99th). */
export interface LightStats {
  low: number;
  mid: number;
  high: number;
}

/** A face whose middle tone is below this is lifted... */
export const DARK_MID = 70;
/** ...as is one whose brightest tones stay below this (a flat, grey picture). */
export const FLAT_HIGH = 140;
/** Below this even the face's brightest tones are black: there is nothing to lift. */
export const NEARLY_BLACK = 10;
/** Where the face's middle tone is brought to, 0-1 (about 115 of 255). */
export const TARGET_MID = 0.45;
/** The most a tone is multiplied by: beyond it, only the noise grows. */
export const MAX_GAIN = 8;

/**
 * The tones of RGBA pixels: of the middle of the picture, where an event
 * photo has the face (the webcam's and the devices' crops are about the face),
 * or of all of it.
 */
export function lightStats(data: ArrayLike<number>, width: number, height: number, whole = false): LightStats {
  const hist = new Uint32Array(256);
  const x0 = whole ? 0 : Math.floor(width * 0.25);
  const x1 = whole ? width : Math.ceil(width * 0.75);
  const y0 = whole ? 0 : Math.floor(height * 0.2);
  const y1 = whole ? height : Math.ceil(height * 0.7);
  let n = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * width + x) * 4;
      hist[(data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8]++;
      n++;
    }
  }
  const at = (q: number) => {
    const k = Math.max(1, Math.ceil(n * q));
    let seen = 0;
    for (let v = 0; v < 256; v++) {
      seen += hist[v];
      if (seen >= k) return v;
    }
    return 255;
  };
  return { low: at(0.01), mid: at(0.5), high: at(0.99) };
}

/**
 * The curve that lifts a dark face, as a table for each tone 0-255; null when
 * the face is lit well enough, or too black to lift.
 */
export function lightCurve(s: LightStats): Uint8Array | null {
  if (s.high < NEARLY_BLACK) return null;
  if (s.mid >= DARK_MID && s.high >= FLAT_HIGH) return null;
  const black = Math.min(s.low, s.mid);
  const white = Math.min(255, Math.max(s.high, black + 255 / MAX_GAIN));
  const span = Math.max(1, white - black);
  const m = Math.min(0.98, Math.max(0.02, (s.mid - black) / span));
  // Only ever brighter: a face already above the target keeps its gamma.
  const gamma = Math.min(1, Math.max(0.35, Math.log(TARGET_MID) / Math.log(m)));
  if (black <= 2 && white >= 250 && gamma > 0.97) return null;
  const lut = new Uint8Array(256);
  for (let v = 0; v < 256; v++) {
    const t = Math.min(1, Math.max(0, (v - black) / span));
    lut[v] = Math.round(255 * Math.pow(t, gamma));
  }
  return lut;
}

/** The curve applied to RGBA pixels, in place; alpha is left as it is. */
export function applyCurve(data: Uint8ClampedArray, lut: Uint8Array): void {
  for (let i = 0; i < data.length; i += 4) {
    data[i] = lut[data[i]];
    data[i + 1] = lut[data[i + 1]];
    data[i + 2] = lut[data[i + 2]];
  }
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    // Pixels of a photo from another address can be read only when it allows it.
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

/**
 * A photo as it is best seen. `url`: the lifted photo, an object URL (the
 * caller revokes it); `nearlyBlack`: almost no light reached the camera. Null
 * when the photo needs nothing, or cannot be read.
 */
export async function brightenPhoto(src: string): Promise<{ url: string | null; nearlyBlack: boolean } | null> {
  const img = await loadImage(src);
  const w = img?.naturalWidth ?? 0;
  const h = img?.naturalHeight ?? 0;
  if (!img || !w || !h) return null;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0);
  let pixels: ImageData;
  try {
    pixels = ctx.getImageData(0, 0, w, h);
  } catch {
    return null; // another address's photo, which does not allow reading it
  }
  const face = lightStats(pixels.data, w, h);
  if (face.high < NEARLY_BLACK) {
    return lightStats(pixels.data, w, h, true).high < NEARLY_BLACK ? { url: null, nearlyBlack: true } : null;
  }
  const lut = lightCurve(face);
  if (!lut) return null;
  applyCurve(pixels.data, lut);
  ctx.putImageData(pixels, 0, 0);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
  return blob ? { url: URL.createObjectURL(blob), nearlyBlack: false } : null;
}
