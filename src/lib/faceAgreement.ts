/**
 * Whether the face the engine read is the face the browser asked about.
 *
 * The console sends the engine a picture of a face with a margin around it
 * (the video check: half the face's size on each side; the live webcam: a
 * square 2.2 times the face), and the engine finds the face in that picture
 * itself. When the browser's box is not on a face (shelves, a sign, a pattern
 * its detector took for one) and a real face is in the margin (the person
 * beside it, a face on a poster or a screen), the engine reads that face and
 * its name came back for the box that is not on it: a box over shelves
 * labelled with someone's name at 100%.
 *
 * The engine says where in the picture the face it read is (`bbox`, x1 y1 x2
 * y2 in the picture's pixels). A result counts only when that face is the one
 * in the box: they overlap well, or one's centre is inside the other and they
 * are about the same size. Otherwise there is no face in the box, as far as
 * recognition goes.
 */

/** A box in a picture's pixels. */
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

/**
 * Whether two boxes in one picture are the same face: they overlap well, or
 * one's centre is inside the other and they are about the same size. The
 * browser's detector and the engine's draw a face's box a little differently
 * (where the forehead starts, how wide the cheeks go); a face beside the box,
 * or a small face somewhere inside a big false box, is neither.
 */
export function sameFaceBox(asked: PixelBox, found: PixelBox): boolean {
  const sa = Math.max(asked.width, asked.height);
  const sf = Math.max(found.width, found.height);
  if (!(sa > 0) || !(sf > 0)) return false;
  if (Math.max(sa, sf) / Math.min(sa, sf) > SAME_FACE_SIZE_RATIO) return false;
  if (iou(asked, found) >= SAME_FACE_IOU) return true;
  return centreInside(found, asked) || centreInside(asked, found);
}

/**
 * Whether the face the engine read in a picture (`bbox`, its reply) is the
 * one at `asked` in that picture (`size`: the picture's width and height).
 * True when there is nothing to check: no box was asked about, or the engine
 * did not say where its face was (engines other than this server's do not).
 */
export function engineReadThisFace(
  asked: PixelBox | null | undefined,
  bbox: unknown,
  size?: { width: number; height: number },
): boolean {
  if (!asked) return true;
  const found = engineBox(bbox);
  if (!found) return true;
  // The engine's box is cut to the picture; cut the asked box the same way.
  const box = size ? clampBox(asked, size.width, size.height) : asked;
  return !!box && sameFaceBox(box, found);
}
