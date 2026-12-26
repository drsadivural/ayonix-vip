/**
 * Whether the face the engine read is the face a device or the console asked
 * about. Twin of the console's src/lib/faceAgreement.ts (the functions cannot
 * import the console's code); src/test/face-agreement.test.ts runs the same
 * cases through both.
 *
 * A face is sent with a margin around it, and the engine finds the face in
 * that picture itself. When the box sent is not on a face (shelves, a sign, a
 * pattern a detector took for one) and a real face is in the margin, the
 * engine reads that face, and its name came back for the box that is not on
 * it. The engine says where the face it read is (`bbox`, x1 y1 x2 y2 in the
 * picture's pixels); a result counts only when that is the face in the box:
 * they overlap well, or one's centre is inside the other and they are about
 * the same size.
 */

export interface PixelBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Boxes that overlap this much (intersection over union) are one face. */
export const SAME_FACE_IOU = 0.3;
/** Boxes this many times apart in size are not one face, however placed. */
export const SAME_FACE_SIZE_RATIO = 2;

/** The engine's [x1, y1, x2, y2] as a box, or null when it is not one. */
export function engineBox(bbox: unknown): PixelBox | null {
  if (!Array.isArray(bbox) || bbox.length < 4) return null;
  const [x1, y1, x2, y2] = bbox.slice(0, 4).map(Number);
  if (![x1, y1, x2, y2].every(Number.isFinite) || x2 <= x1 || y2 <= y1) return null;
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

/** A device's [x, y, width, height] as a box, or null when it is not one. */
export function deviceBox(bbox: unknown): PixelBox | null {
  if (!Array.isArray(bbox) || bbox.length < 4) return null;
  const [x, y, width, height] = bbox.slice(0, 4).map(Number);
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null;
  return { x, y, width, height };
}

/** `box` cut to a picture of this size (null when nothing of it is in the picture). */
export function clampBox(box: PixelBox, width: number, height: number): PixelBox | null {
  const x1 = Math.max(0, box.x);
  const y1 = Math.max(0, box.y);
  const x2 = Math.min(width, box.x + box.width);
  const y2 = Math.min(height, box.y + box.height);
  return x2 > x1 && y2 > y1 ? { x: x1, y: y1, width: x2 - x1, height: y2 - y1 } : null;
}

export function iou(a: PixelBox, b: PixelBox): number {
  const ix = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  const inter = ix * iy;
  const union = a.width * a.height + b.width * b.height - inter;
  return union > 0 ? inter / union : 0;
}

const centreInside = (inner: PixelBox, outer: PixelBox) => {
  const cx = inner.x + inner.width / 2;
  const cy = inner.y + inner.height / 2;
  return cx >= outer.x && cx <= outer.x + outer.width && cy >= outer.y && cy <= outer.y + outer.height;
};

/** Whether two boxes in one picture are the same face (see the file's note). */
export function sameFaceBox(asked: PixelBox, found: PixelBox): boolean {
  const sa = Math.max(asked.width, asked.height);
  const sf = Math.max(found.width, found.height);
  if (!(sa > 0) || !(sf > 0)) return false;
  if (Math.max(sa, sf) / Math.min(sa, sf) > SAME_FACE_SIZE_RATIO) return false;
  if (iou(asked, found) >= SAME_FACE_IOU) return true;
  return centreInside(found, asked) || centreInside(asked, found);
}

/**
 * Whether the face the engine read (`bbox`, its reply) is the one at `asked`
 * in the picture (`size`: its width and height, when known). True when there
 * is nothing to check: no box was asked about, or the engine did not say
 * where its face was.
 */
export function engineReadThisFace(
  asked: PixelBox | null | undefined,
  bbox: unknown,
  size?: { width: number; height: number } | null,
): boolean {
  if (!asked) return true;
  const found = engineBox(bbox);
  if (!found) return true;
  const box = size ? clampBox(asked, size.width, size.height) : asked;
  return !!box && sameFaceBox(box, found);
}

/** `box` as the engine's x1, y1, x2, y2, to tell it where the face is. */
export function cornersOf(box: PixelBox): number[] {
  return [box.x, box.y, box.x + box.width, box.y + box.height].map((v) => Math.round(v * 10) / 10);
}
