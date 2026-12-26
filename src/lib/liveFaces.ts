/**
 * Pieces of the live webcam face loop that need no browser: how often the
 * face-mesh model runs, head pose from its 3D transform, which detector faces
 * the mesh model missed, and how long a face is held while unseen.
 */
import type { DetectedFace, NormalizedBBox } from "@/types/verification";

/** Shortest time between face-mesh passes (about one camera frame at 30 fps). */
export const MIN_PASS_MS = 33;
/** Longest time between passes, on a computer too slow for more (the old fixed rate). */
export const MAX_PASS_MS = 250;
/** A pass may take at most this share of the time (1 / PASS_SHARE), leaving the rest for the page. */
export const PASS_SHARE = 4;
/** The detector looks this often besides, for faces the mesh model does not follow. */
export const DETECTOR_EVERY_MS = 500;
/**
 * How often the person detector looks (PersonTracker): people move slower
 * than faces turn, and their bodies only have to be known well enough to put
 * a face back on its person.
 */
export const PERSON_EVERY_MS = 400;
/**
 * The look for faces the mesh model does not follow (small and far-off ones)
 * is the whole picture and closer views of it (lib/tiledFaceDetection). It
 * may take about this long; how close it looks is chosen to fit.
 */
export const LIVE_LOOK_MS = 35;
/** The closer views a live look may take, closest first (the long side cut into 2 and 3, then 2, then the picture alone). */
export const LIVE_LEVEL_CHOICES: readonly (readonly number[])[] = [[2, 3], [2], []];
/** After the mesh model loses a face, the next look comes this soon. */
export const LOST_LOOK_MS = 150;
/** Faces smaller than this many pixels are not looked for: too small to show or name anyone. */
export const LIVE_MIN_FACE_PX = 24;

/**
 * Whether the detector should look now: on its own beat, sooner when the
 * mesh model has just lost a face.
 */
export function lookDue(now: number, lastLook: number, meshLost: boolean): boolean {
  const since = now - lastLook;
  return since >= DETECTOR_EVERY_MS || (meshLost && since >= LOST_LOOK_MS);
}

/** A mesh face missing from a pass is held this long (a quick turn, a blink of the model). */
export const HOLD_MESH_MS = 400;
/** A detector-only face is held until the detector has had a second look. */
export const HOLD_DETECTOR_MS = DETECTOR_EVERY_MS * 2 + 100;

/** Time to wait between passes, given what a pass costs on this computer. */
export function passInterval(passMs: number): number {
  if (!Number.isFinite(passMs) || passMs <= 0) return MIN_PASS_MS;
  return Math.min(MAX_PASS_MS, Math.max(MIN_PASS_MS, passMs * PASS_SHARE));
}

export interface HeadPose {
  /** Degrees; positive when the nose points to the image's right. */
  yaw: number;
  /** Degrees; positive when looking down. */
  pitch: number;
  /** Degrees; positive when the head tilts clockwise on screen. */
  roll: number;
}

export interface MatrixLike {
  rows: number;
  columns: number;
  data: ArrayLike<number>;
}

const DEG = 180 / Math.PI;

/**
 * Head pose from the face-mesh model's 4×4 canonical-face-to-camera transform.
 *
 * MediaPipe packs the matrix column by column, with the head's translation
 * (z some 30–100 cm in front of the camera) in the last column; the packing is
 * told apart by where that translation sits. The face looks along +z in its
 * own frame, so the rotated z axis is where the nose points.
 */
export function poseFromMatrix(m: MatrixLike | null | undefined): HeadPose | null {
  if (!m || m.rows !== 4 || m.columns !== 4 || !m.data || m.data.length < 16) return null;
  const d = m.data;
  const columnMajor = Math.abs(d[14]) >= Math.abs(d[11]);
  const at = (r: number, c: number) => (columnMajor ? d[c * 4 + r] : d[r * 4 + c]);
  const fx = at(0, 2);
  const fy = at(1, 2);
  const fz = at(2, 2);
  const yaw = Math.atan2(fx, fz) * DEG;
  const pitch = -Math.atan2(fy, Math.hypot(fx, fz)) * DEG;
  const roll = Math.atan2(-at(1, 0), at(0, 0)) * DEG;
  if (![yaw, pitch, roll].every(Number.isFinite)) return null;
  return { yaw, pitch, roll };
}

function iou(a: NormalizedBBox, b: NormalizedBBox): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

function centreInside(a: NormalizedBBox, b: NormalizedBBox): boolean {
  const cx = a.x + a.w / 2;
  const cy = a.y + a.h / 2;
  return cx >= b.x && cx <= b.x + b.w && cy >= b.y && cy <= b.y + b.h;
}

/** Two boxes are one face when they overlap well or one's centre lies in the other. */
export function sameFace(a: NormalizedBBox, b: NormalizedBBox, minIou = 0.3): boolean {
  return iou(a, b) >= minIou || centreInside(a, b) || centreInside(b, a);
}

/** The faces in `found` that none of `known` already covers. */
export function facesMissing<T extends { bbox: NormalizedBBox }>(found: T[], known: Array<{ bbox: NormalizedBBox }>): T[] {
  return found.filter((f) => !known.some((k) => sameFace(f.bbox, k.bbox)));
}

/**
 * Faces from the last output to keep showing although this pass did not see
 * them: seen recently enough (mesh faces briefly, detector-only faces until
 * the detector looks again) and not overlapping a face this pass found.
 */
export function facesToHold(
  previous: DetectedFace[],
  current: DetectedFace[],
  lastSeen: ReadonlyMap<string, number>,
  meshIds: ReadonlySet<string>,
  now: number,
): DetectedFace[] {
  const shown = new Set(current.map((f) => f.trackId));
  return previous.filter((f) => {
    if (shown.has(f.trackId)) return false;
    const seen = lastSeen.get(f.trackId);
    if (seen == null) return false;
    const hold = meshIds.has(f.trackId) ? HOLD_MESH_MS : HOLD_DETECTOR_MS;
    if (now - seen > hold) return false;
    return !current.some((c) => sameFace(f.bbox, c.bbox));
  });
}
