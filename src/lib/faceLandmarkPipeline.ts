/**
 * Hierarchical facial landmark pipeline.
 *
 * Stages (strict order — never skip ahead):
 *   1. Extract 5 primary anchors (outer eyes, nose tip, mouth corners)
 *   2. Geometric validation of the 5-anchor triangle
 *   3. Weak-perspective head-pose estimation (yaw/pitch/roll) anchored on (1)
 *   4. Dense landmark adoption — only allowed once (2) passed for N frames
 *   5. Perspective-aware projection + hard convex-hull boundary clamp
 *   6. Per-landmark One-Euro temporal smoothing (sub-pixel, jitter-free)
 *
 * If validation fails, the previous stable frame is held and the dense mesh
 * is suppressed for that face — preventing the "floating landmarks on hair /
 * background" failure mode.
 *
 * A head turned well away from the camera is not a failure: a profile's eyes
 * sit close together and its nose far off the eye line, which the anchor
 * checks used to read as a broken face — and after a few such frames the face
 * was dropped from the view (no box, no recognition) whenever someone turned.
 * Faces from the face-mesh model are trusted at any angle (the model only
 * returns faces it found); a detector-only face is kept through pose changes
 * and suppressed only for geometry no face can have (mouth above the nose, an
 * upside-down face, an impossible mouth).
 */

import type {
  DetectedFace,
  FaceLandmarks,
  NormalizedPoint,
  NormalizedBBox,
} from "@/types/verification";

// MediaPipe FaceMesh canonical oval — used as the hard facial-hull constraint.
const FACE_OVAL_IDX = [
  10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288,
  397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136,
  172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109,
];

// ─── One-Euro filter (sub-pixel jitter suppression) ───

// Speed is measured in face sizes per second (the value's change divided by
// the face's size), so a small far face and a large near one are treated
// alike. A still face is held steady (a 1.2 Hz cut-off takes about two thirds
// of the jitter out at 30 frames a second); a moving one is followed closely
// (at one face size per second the cut-off is over 5 Hz, a lag under one
// frame). The old setting (beta 0.015 on frame coordinates) never rose at
// these speeds, so every landmark trailed a turning head by some 150 ms.
class OneEuro {
  private xPrev = NaN;
  private dxPrev = 0;
  private tPrev = 0;
  constructor(
    private minCutoff = 1.2,
    private beta = 4.0,
    private dCutoff = 1.0,
  ) {}
  private alpha(cutoff: number, dt: number) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }
  filter(value: number, tMs: number, scale = 1): number {
    if (!Number.isFinite(this.xPrev)) {
      this.xPrev = value;
      this.tPrev = tMs;
      return value;
    }
    const dt = Math.max(1, tMs - this.tPrev) / 1000;
    const dx = (value - this.xPrev) / dt / Math.max(1e-3, scale);
    const aD = this.alpha(this.dCutoff, dt);
    const dxHat = aD * dx + (1 - aD) * this.dxPrev;
    const cutoff = this.minCutoff + this.beta * Math.abs(dxHat);
    const a = this.alpha(cutoff, dt);
    const xHat = a * value + (1 - a) * this.xPrev;
    this.xPrev = xHat;
    this.dxPrev = dxHat;
    this.tPrev = tMs;
    return xHat;
  }
  reset() { this.xPrev = NaN; this.dxPrev = 0; }
}

class PointFilter {
  private fx = new OneEuro();
  private fy = new OneEuro();
  private fz = new OneEuro(0.8, 2.0);
  /** `scale`: the face's size in the same units as the point. */
  filter(p: NormalizedPoint, t: number, scale: number): NormalizedPoint {
    return {
      x: this.fx.filter(p.x, t, scale),
      y: this.fy.filter(p.y, t, scale),
      z: p.z != null ? this.fz.filter(p.z, t, scale) : undefined,
      confidence: p.confidence,
    };
  }
}

// ─── Geometric validation of 5 anchors ───

export interface AnchorValidation {
  valid: boolean;
  reason?: string;
  eyeDist: number;
  yaw: number;
  pitch: number;
  roll: number;
}

/**
 * Anchor checks a turned, raised or lowered head fails while still being a
 * face: a profile's eyes close together and its nose off the eye line; a head
 * looking down or up stretches the eye-nose-mouth proportions.
 */
export const POSE_REASONS = new Set(["EYES_TOO_CLOSE", "NOSE_OFF_AXIS", "BAD_PROPORTIONS"]);

export function validateAnchors(lm: FaceLandmarks, bbox: NormalizedBBox): AnchorValidation {
  const { leftEye, rightEye, noseTip, mouthLeft, mouthRight } = lm;
  // Order: ensure left/right by image x.
  const [lEye, rEye] = leftEye.x <= rightEye.x ? [leftEye, rightEye] : [rightEye, leftEye];
  const [lMouth, rMouth] = mouthLeft.x <= mouthRight.x ? [mouthLeft, mouthRight] : [mouthRight, mouthLeft];

  const eyeDist = Math.hypot(rEye.x - lEye.x, rEye.y - lEye.y);
  const roll = Math.atan2(rEye.y - lEye.y, rEye.x - lEye.x) * 180 / Math.PI;

  // Min inter-eye distance relative to bbox width.
  if (eyeDist < bbox.w * 0.18) {
    return { valid: false, reason: "EYES_TOO_CLOSE", eyeDist, yaw: 0, pitch: 0, roll };
  }

  // Roll sanity (head-tilt) — reject extreme upside-down.
  if (Math.abs(roll) > 55) {
    return { valid: false, reason: "EXTREME_ROLL", eyeDist, yaw: 0, pitch: 0, roll };
  }

  // Eye-nose symmetry: nose should sit between eyes horizontally (after roll correction).
  const eyeCx = (lEye.x + rEye.x) / 2;
  const eyeCy = (lEye.y + rEye.y) / 2;
  const yawOffset = (noseTip.x - eyeCx) / (eyeDist || 1e-6);
  if (Math.abs(yawOffset) > 0.9) {
    return { valid: false, reason: "NOSE_OFF_AXIS", eyeDist, yaw: yawOffset * 60, pitch: 0, roll };
  }
  const yaw = Math.max(-70, Math.min(70, yawOffset * 60));

  // Mouth must lie below nose tip in face-frame y.
  const mouthCy = (lMouth.y + rMouth.y) / 2;
  if (mouthCy <= noseTip.y - 1e-3) {
    return { valid: false, reason: "MOUTH_ABOVE_NOSE", eyeDist, yaw, pitch: 0, roll };
  }

  // Vertical facial proportion (eye→nose vs nose→mouth) should be in plausible range.
  const eyeToNose = noseTip.y - eyeCy;
  const noseToMouth = mouthCy - noseTip.y;
  if (eyeToNose <= 0 || noseToMouth <= 0) {
    return { valid: false, reason: "INVERTED_FACE", eyeDist, yaw, pitch: 0, roll };
  }
  const ratio = eyeToNose / noseToMouth;
  if (ratio < 0.35 || ratio > 3.0) {
    return { valid: false, reason: "BAD_PROPORTIONS", eyeDist, yaw, pitch: 0, roll };
  }

  // Pitch from eye-nose-mouth vertical balance.
  const faceH = mouthCy - eyeCy;
  const noseRel = faceH > 0 ? (noseTip.y - eyeCy) / faceH : 0.55;
  const pitch = Math.max(-50, Math.min(50, (noseRel - 0.55) * 90));

  // Mouth width sanity vs eye width.
  const mouthW = Math.hypot(rMouth.x - lMouth.x, rMouth.y - lMouth.y);
  if (mouthW < eyeDist * 0.25 || mouthW > eyeDist * 2.2) {
    return { valid: false, reason: "BAD_MOUTH_WIDTH", eyeDist, yaw, pitch, roll };
  }

  return { valid: true, eyeDist, yaw, pitch, roll };
}

// ─── Convex hull (monotone chain) over normalised points ───

function convexHull(pts: NormalizedPoint[]): NormalizedPoint[] {
  const p = pts.filter((q) => Number.isFinite(q.x) && Number.isFinite(q.y))
               .slice()
               .sort((a, b) => (a.x - b.x) || (a.y - b.y));
  if (p.length < 3) return p;
  const cross = (o: NormalizedPoint, a: NormalizedPoint, b: NormalizedPoint) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: NormalizedPoint[] = [];
  for (const pt of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], pt) <= 0) lower.pop();
    lower.push(pt);
  }
  const upper: NormalizedPoint[] = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const pt = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], pt) <= 0) upper.pop();
    upper.push(pt);
  }
  upper.pop(); lower.pop();
  return lower.concat(upper);
}

function pointInPolygon(p: NormalizedPoint, poly: NormalizedPoint[]): boolean {
  if (poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > p.y) !== (b.y > p.y)) {
      const xCross = a.x + ((p.y - a.y) * (b.x - a.x)) / ((b.y - a.y) || 1e-9);
      if (p.x < xCross) inside = !inside;
    }
  }
  return inside;
}

function clampToHull(p: NormalizedPoint, hull: NormalizedPoint[], cx: number, cy: number): NormalizedPoint {
  if (pointInPolygon(p, hull)) return p;
  // Binary-search along centroid→point segment for deepest inside point.
  let lo = 0, hi = 1;
  for (let i = 0; i < 14; i++) {
    const mid = (lo + hi) / 2;
    const candidate = { x: cx + (p.x - cx) * mid, y: cy + (p.y - cy) * mid };
    if (pointInPolygon(candidate as NormalizedPoint, hull)) lo = mid; else hi = mid;
  }
  const t = Math.max(0, lo - 0.02); // 2% pullback to avoid edge flicker
  return { x: cx + (p.x - cx) * t, y: cy + (p.y - cy) * t, z: p.z, confidence: p.confidence };
}

// ─── Per-track stabilizer ───

const VALID_FRAMES_TO_TRUST = 3;
const INVALID_FRAMES_TO_DROP = 5;

interface TrackState {
  validStreak: number;
  invalidStreak: number;
  trusted: boolean;
  lastStable: DetectedFace | null;
  filters: Map<string, PointFilter>; // key = anchor name or `d${i}`
  pose: { yaw: number; pitch: number; roll: number };
  lastSeen: number;
}

export class FaceLandmarkPipeline {
  private tracks = new Map<string, TrackState>();

  private ensure(id: string): TrackState {
    let s = this.tracks.get(id);
    if (!s) {
      s = {
        validStreak: 0,
        invalidStreak: 0,
        trusted: false,
        lastStable: null,
        filters: new Map(),
        pose: { yaw: 0, pitch: 0, roll: 0 },
        lastSeen: 0,
      };
      this.tracks.set(id, s);
    }
    return s;
  }

  private getFilter(state: TrackState, key: string): PointFilter {
    let f = state.filters.get(key);
    if (!f) { f = new PointFilter(); state.filters.set(key, f); }
    return f;
  }

  /**
   * Process a single raw face through the full pipeline.
   * Returns `null` when the face must be suppressed for this frame
   * (failed validation and no stable history to fall back to).
   */
  process(face: DetectedFace, tMs: number): DetectedFace | null {
    const state = this.ensure(face.trackId);
    state.lastSeen = tMs;
    const rawDense = face.landmarks.dense;
    const fromMesh = !!rawDense && rawDense.length >= 100;

    // Stage 1+2 — validate 5 anchors. The mesh model's faces are trusted at
    // any pose; a detector face fails only on geometry no face can have.
    const v = validateAnchors(face.landmarks, face.bbox);
    const broken = !v.valid && !fromMesh && !POSE_REASONS.has(v.reason ?? "");
    if (broken) {
      state.invalidStreak += 1;
      state.validStreak = 0;
      if (state.invalidStreak >= INVALID_FRAMES_TO_DROP) {
        state.trusted = false;
        state.lastStable = null;
      }
      // Hold previous stable frame if available (graceful drop-out).
      return state.lastStable;
    }

    state.validStreak += 1;
    state.invalidStreak = 0;
    if (state.validStreak >= VALID_FRAMES_TO_TRUST) state.trusted = true;

    // Stage 3 — head pose: the mesh model's own 3D pose when it gave one,
    // else the weak-perspective estimate from the anchors.
    state.pose = face.pose ?? { yaw: v.yaw, pitch: v.pitch, roll: v.roll };

    // Stage 6 (anchors) — One-Euro smooth the 5 primary points first.
    const scale = Math.max(0.01, face.bbox.w, face.bbox.h);
    const smooth = (key: string, p: NormalizedPoint) => this.getFilter(state, key).filter(p, tMs, scale);
    const anchors: FaceLandmarks = {
      leftEye:    smooth("leftEye",    face.landmarks.leftEye),
      rightEye:   smooth("rightEye",   face.landmarks.rightEye),
      noseTip:    smooth("noseTip",    face.landmarks.noseTip),
      mouthLeft:  smooth("mouthLeft",  face.landmarks.mouthLeft),
      mouthRight: smooth("mouthRight", face.landmarks.mouthRight),
    };
    // The box, by its corners: steady when still, close behind a moving head.
    const tl = smooth("boxTL", { x: face.bbox.x, y: face.bbox.y });
    const br = smooth("boxBR", { x: face.bbox.x + face.bbox.w, y: face.bbox.y + face.bbox.h });
    const bbox: NormalizedBBox = { x: tl.x, y: tl.y, w: Math.max(0, br.x - tl.x), h: Math.max(0, br.y - tl.y) };

    // Stages 4+5+6 — dense points ONLY if we've established trust AND the
    // detector actually returned a dense topology. Smooth + hull-clamp each.
    let dense: NormalizedPoint[] | undefined;
    if (state.trusted && fromMesh && rawDense) {
      // Build the hard facial hull from the canonical face-oval indices.
      const ovalPts = FACE_OVAL_IDX.map((i) => rawDense[i]).filter(Boolean) as NormalizedPoint[];
      const hull = ovalPts.length >= 12 ? convexHull(ovalPts) : convexHull(rawDense);
      // Centroid for clamp segment fallback.
      let cx = 0, cy = 0;
      for (const p of hull) { cx += p.x; cy += p.y; }
      cx /= hull.length || 1;
      cy /= hull.length || 1;

      dense = new Array(rawDense.length);
      for (let i = 0; i < rawDense.length; i++) {
        const p = rawDense[i];
        if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) {
          dense[i] = { x: cx, y: cy, z: 0, confidence: 0 };
          continue;
        }
        const filtered = this.getFilter(state, `d${i}`).filter(p, tMs, scale);
        dense[i] = clampToHull(filtered, hull, cx, cy);
      }
    }

    const stable: DetectedFace = {
      ...face,
      bbox,
      pose: state.pose,
      landmarks: { ...anchors, dense },
    };
    state.lastStable = stable;
    return stable;
  }

  /** Drop per-track state for tracks no longer alive. */
  prune(activeIds: Set<string>) {
    for (const id of Array.from(this.tracks.keys())) {
      if (!activeIds.has(id)) this.tracks.delete(id);
    }
  }

  /** Start a track's smoothing afresh: its face is back after a while, maybe elsewhere. */
  forget(id: string) {
    this.tracks.delete(id);
  }

  /** Read the latest pose for a track (for HUD/debug). */
  pose(id: string): { yaw: number; pitch: number; roll: number } | null {
    return this.tracks.get(id)?.pose ?? null;
  }

  clear() { this.tracks.clear(); }
}