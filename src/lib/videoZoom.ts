/**
 * Zooming into a video with the mouse.
 *
 * The view is where the picture is in the player, in fractions of the
 * player's own size, so it stays right when the player changes size (full
 * screen): the picture is drawn `s` times as big, its corner at (x, y). The
 * picture always covers the player: x and y are between 1 - s and 0.
 */
import type { VideoDisplayMapping } from "@/lib/videoCoordMapper";
import type { Box } from "@/lib/videoFaceTracks";

export interface ZoomView {
  s: number;
  x: number;
  y: number;
}

export const WHOLE: ZoomView = { s: 1, x: 0, y: 0 };
export const MAX_ZOOM = 10;
/** How far a double click zooms where there is no face. */
export const CLICK_ZOOM = 2.5;
/** A face zoomed to is this much of the player's height. */
const FACE_SHARE = 0.35;
/** How far from a face (in its sizes) the mouse is still on it: small faces are hard to hit. */
const FACE_MARGIN = 0.5;
/** How soon the view gets where it is going (s). */
const EASE_S = 0.09;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function covering(s: number, x: number, y: number): ZoomView {
  if (s <= 1.001) return WHOLE;
  return { s, x: clamp(x, 1 - s, 0), y: clamp(y, 1 - s, 0) };
}

/** Zoom by `factor` with the point (px, py) of the player staying where it is. */
export function zoomAt(v: ZoomView, factor: number, px: number, py: number): ZoomView {
  const s = clamp(v.s * factor, 1, MAX_ZOOM);
  const k = s / v.s;
  return covering(s, px - (px - v.x) * k, py - (py - v.y) * k);
}

export const panBy = (v: ZoomView, dx: number, dy: number): ZoomView => covering(v.s, v.x + dx, v.y + dy);

/** The view at `s` with the picture's point (cx, cy) (fractions, unzoomed) in the middle, as far as its edges allow. */
export const centredOn = (s: number, cx: number, cy: number): ZoomView => covering(clamp(s, 1, MAX_ZOOM), 0.5 - cx * s, 0.5 - cy * s);

/** How far to zoom to see a face that takes `share` of the player's height. */
export const zoomForFace = (share: number): number => clamp(FACE_SHARE / Math.max(0.001, share), CLICK_ZOOM, MAX_ZOOM);

/** The factor of one turn of the wheel (or a pinch, which comes as a wheel with Ctrl). */
export function wheelFactor(e: { deltaY: number; deltaMode: number; ctrlKey: boolean }): number {
  const px = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1);
  return Math.exp(-clamp(px, -200, 200) * (e.ctrlKey ? 0.01 : 0.002));
}

/** The next view on the way to `goal`, `dt` seconds later. The point zoomed at stays put on the way. */
export function easeTo(v: ZoomView, goal: ZoomView, dt: number): ZoomView {
  const k = 1 - Math.exp(-Math.max(0, dt) / EASE_S);
  const near = Math.abs(goal.s - v.s) < 0.002 * goal.s && Math.abs(goal.x - v.x) < 0.0005 && Math.abs(goal.y - v.y) < 0.0005;
  if (near) return goal;
  return { s: v.s + (goal.s - v.s) * k, x: v.x + (goal.x - v.x) * k, y: v.y + (goal.y - v.y) * k };
}

/** Where the video is in a zoomed player of `w` × `h` pixels. */
export const zoomedMapping = (m: VideoDisplayMapping, v: ZoomView, w: number, h: number): VideoDisplayMapping => ({
  ...m,
  scale: m.scale * v.s,
  offsetX: m.offsetX * v.s + v.x * w,
  offsetY: m.offsetY * v.s + v.y * h,
  displayW: m.displayW * v.s,
  displayH: m.displayH * v.s,
});

/** The face at a point of the video (its pixels), or the closest one beside it; null when there is none. */
export function faceNear<T extends { box: Box }>(faces: readonly T[], vx: number, vy: number): T | null {
  let best: T | null = null;
  let least = Infinity;
  for (const f of faces) {
    const dx = Math.abs(vx - (f.box.x + f.box.width / 2)) / f.box.width;
    const dy = Math.abs(vy - (f.box.y + f.box.height / 2)) / f.box.height;
    const d = Math.max(dx, dy);
    if (d <= 0.5 + FACE_MARGIN && d < least) {
      least = d;
      best = f;
    }
  }
  return best;
}
