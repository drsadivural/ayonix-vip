/**
 * What can be measured of an enrolment photo, and what to say about it.
 *
 * Measured in the browser from the photo and the face the detector found in
 * it: the photo's size, the face's size, how the head is turned, how sharp,
 * bright and contrasted the face is, and whether the lower face has detail
 * (a mask or a hand leaves little). The limits below are for advice only:
 * they tell the person enrolling which photo to replace. They take no part
 * in recognition, and change no threshold of the engine.
 */

export interface GrayImage {
  /** One brightness value (0–255) per pixel, row by row. */
  data: Uint8Array | Uint8ClampedArray | number[];
  width: number;
  height: number;
}

export interface FaceInPhoto {
  /** The face's box, in the photo's pixels. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** The detector's confidence, 0–1. */
  score?: number;
  /** Eyes, nose tip and mouth centre, in the photo's pixels, when the detector gave them. */
  points?: { leftEye: Point; rightEye: Point; nose: Point; mouth: Point } | null;
}
interface Point { x: number; y: number }

export type QualityIssue =
  | "no_face" | "several_faces" | "photo_small" | "face_small" | "turned" | "nodding" | "tilted"
  | "blurred" | "dark" | "bright" | "flat" | "covered" | "landmarks_poor" | "no_template";

export interface QualityReport {
  /** The photo, in pixels. */
  width: number;
  height: number;
  /** Faces the detector found. */
  faces: number;
  /** The face's shorter side, in pixels. */
  face_px: number | null;
  /** Degrees; null when the detector gave no face points. */
  yaw: number | null;
  pitch: number | null;
  roll: number | null;
  /** Variance of the Laplacian of the face, scaled to 128 pixels: higher is sharper. */
  sharpness: number | null;
  /** Mean brightness of the face, 0–255. */
  brightness: number | null;
  /** Spread of brightness of the face (standard deviation). */
  contrast: number | null;
  /** Detail in the lower face against the upper, 0–1 and above; low when it is covered. */
  lower_face_detail: number | null;
  landmarks: "good" | "poor" | "none";
  /** Whether the engine made a template of the photo; null when not known. */
  template: boolean | null;
  issues: QualityIssue[];
  /** 0–100: 100 less what each issue costs. A guide to which photo to replace, not a probability. */
  score: number;
  measured_at: string;
}

export const QUALITY_LIMITS = {
  photoMin: 240,
  faceMin: 90,
  faceGood: 140,
  yawMax: 25,
  pitchMax: 20,
  rollMax: 20,
  sharpMin: 45,
  darkBelow: 60,
  brightAbove: 205,
  contrastMin: 28,
  lowerDetailMin: 0.2,
} as const;

/** What each issue takes from 100. */
const COST: Record<QualityIssue, number> = {
  no_face: 100, several_faces: 30, photo_small: 15, face_small: 30, turned: 25, nodding: 15, tilted: 10,
  blurred: 30, dark: 20, bright: 15, flat: 15, covered: 30, landmarks_poor: 15, no_template: 40,
};

const N = 128;

/** The face, scaled to N×N by nearest pixel. */
function faceSample(img: GrayImage, f: FaceInPhoto): Float32Array | null {
  const x0 = Math.max(0, Math.floor(f.x));
  const y0 = Math.max(0, Math.floor(f.y));
  const w = Math.min(img.width - x0, Math.floor(f.width));
  const h = Math.min(img.height - y0, Math.floor(f.height));
  if (w < 4 || h < 4) return null;
  const out = new Float32Array(N * N);
  for (let j = 0; j < N; j++) {
    const sy = y0 + Math.min(h - 1, Math.floor((j * h) / N));
    for (let i = 0; i < N; i++) {
      const sx = x0 + Math.min(w - 1, Math.floor((i * w) / N));
      out[j * N + i] = img.data[sy * img.width + sx];
    }
  }
  return out;
}

/** Variance of the Laplacian over rows [from, to) of the sample. */
function laplacianVariance(s: Float32Array, from: number, to: number): number {
  let sum = 0, sq = 0, n = 0;
  for (let j = Math.max(1, from); j < Math.min(N - 1, to); j++) {
    for (let i = 1; i < N - 1; i++) {
      const k = j * N + i;
      const v = 4 * s[k] - s[k - 1] - s[k + 1] - s[k - N] - s[k + N];
      sum += v;
      sq += v * v;
      n++;
    }
  }
  if (!n) return 0;
  const mean = sum / n;
  return sq / n - mean * mean;
}

function pose(p: NonNullable<FaceInPhoto["points"]>): { yaw: number; pitch: number; roll: number } {
  const dx = p.rightEye.x - p.leftEye.x;
  const dy = p.rightEye.y - p.leftEye.y;
  const eyes = Math.hypot(dx, dy) || 1;
  const cx = (p.leftEye.x + p.rightEye.x) / 2;
  const cy = (p.leftEye.y + p.rightEye.y) / 2;
  const down = p.mouth.y - cy;
  return {
    roll: (Math.atan2(dy, dx) * 180) / Math.PI,
    yaw: ((p.nose.x - cx) / eyes) * 45,
    pitch: ((down > 0 ? (p.nose.y - cy) / down : 0.55) - 0.55) * 60,
  };
}

function landmarkState(f: FaceInPhoto): QualityReport["landmarks"] {
  const p = f.points;
  if (!p) return "none";
  const all = [p.leftEye, p.rightEye, p.nose, p.mouth];
  if (all.some((q) => !Number.isFinite(q.x) || !Number.isFinite(q.y))) return "none";
  const pad = 0.1;
  const inside = all.every((q) =>
    q.x >= f.x - pad * f.width && q.x <= f.x + f.width * (1 + pad) &&
    q.y >= f.y - pad * f.height && q.y <= f.y + f.height * (1 + pad));
  const eyeY = (p.leftEye.y + p.rightEye.y) / 2;
  const ordered = eyeY < p.nose.y && p.nose.y < p.mouth.y;
  const apart = Math.hypot(p.rightEye.x - p.leftEye.x, p.rightEye.y - p.leftEye.y) / Math.max(1, f.width) >= 0.2;
  return inside && ordered && apart && (f.score ?? 1) >= 0.5 ? "good" : "poor";
}

const round = (v: number, places = 1) => Math.round(v * 10 ** places) / 10 ** places;

/**
 * The report for one photo. `faces` is what the detector found (largest
 * first or not: the largest is measured); `template` whether the engine made
 * a template of the photo, when known; `scale` how much smaller than the
 * photo `img` is (0.5: half its width), so that sizes are the photo's own.
 */
export function measurePhoto(
  img: GrayImage, faces: FaceInPhoto[], template: boolean | null = null, now: Date = new Date(), scale = 1,
): QualityReport {
  const L = QUALITY_LIMITS;
  const issues: QualityIssue[] = [];
  const report: QualityReport = {
    width: Math.round(img.width / scale), height: Math.round(img.height / scale), faces: faces.length, face_px: null, yaw: null, pitch: null, roll: null,
    sharpness: null, brightness: null, contrast: null, lower_face_detail: null, landmarks: "none", template,
    issues, score: 0, measured_at: now.toISOString(),
  };
  if (Math.min(report.width, report.height) < L.photoMin) issues.push("photo_small");
  const face = [...faces].sort((a, b) => b.width * b.height - a.width * a.height)[0];
  if (!face) {
    issues.push("no_face");
  } else {
    if (faces.length > 1) issues.push("several_faces");
    report.face_px = Math.round(Math.min(face.width, face.height) / scale);
    if (report.face_px < L.faceMin) issues.push("face_small");
    report.landmarks = landmarkState(face);
    if (face.points && report.landmarks !== "none") {
      const p = pose(face.points);
      report.yaw = round(p.yaw);
      report.pitch = round(p.pitch);
      report.roll = round(p.roll);
      if (Math.abs(p.yaw) > L.yawMax) issues.push("turned");
      if (Math.abs(p.pitch) > L.pitchMax) issues.push("nodding");
      if (Math.abs(p.roll) > L.rollMax) issues.push("tilted");
    }
    if (report.landmarks === "poor") issues.push("landmarks_poor");
    const s = faceSample(img, face);
    if (s) {
      let sum = 0, sq = 0;
      for (let k = 0; k < s.length; k++) { sum += s[k]; sq += s[k] * s[k]; }
      const mean = sum / s.length;
      const spread = Math.sqrt(Math.max(0, sq / s.length - mean * mean));
      report.brightness = round(mean);
      report.contrast = round(spread);
      report.sharpness = round(laplacianVariance(s, 0, N));
      const upper = laplacianVariance(s, Math.round(N * 0.2), Math.round(N * 0.5));
      const lower = laplacianVariance(s, Math.round(N * 0.6), Math.round(N * 0.95));
      report.lower_face_detail = upper > 1 ? round(lower / upper, 2) : null;
      if (report.sharpness < L.sharpMin) issues.push("blurred");
      if (mean < L.darkBelow) issues.push("dark");
      else if (mean > L.brightAbove) issues.push("bright");
      if (spread < L.contrastMin) issues.push("flat");
      // Only said of a sharp face: a blurred one has no detail anywhere.
      if (report.lower_face_detail !== null && report.lower_face_detail < L.lowerDetailMin && report.sharpness >= L.sharpMin) {
        issues.push("covered");
      }
    }
  }
  if (template === false) issues.push("no_template");
  report.score = Math.max(0, 100 - issues.reduce((n, i) => n + COST[i], 0));
  return report;
}

export type QualityGrade = "good" | "usable" | "replace";

/** Good: nothing to say. Usable: something to improve. Replace: take another photo. */
export function gradeOf(report: Pick<QualityReport, "score" | "issues">): QualityGrade {
  if (report.issues.includes("no_face") || report.issues.includes("no_template") || report.score < 50) return "replace";
  return report.issues.length === 0 ? "good" : "usable";
}

/** A stored report made safe to show: anything else is no report. */
export function readReport(value: unknown): QualityReport | null {
  const r = value as Partial<QualityReport> | null;
  if (!r || typeof r !== "object" || typeof r.score !== "number" || !Array.isArray(r.issues)) return null;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  return {
    width: num(r.width) ?? 0, height: num(r.height) ?? 0, faces: num(r.faces) ?? 0, face_px: num(r.face_px),
    yaw: num(r.yaw), pitch: num(r.pitch), roll: num(r.roll), sharpness: num(r.sharpness), brightness: num(r.brightness),
    contrast: num(r.contrast), lower_face_detail: num(r.lower_face_detail),
    landmarks: r.landmarks === "good" || r.landmarks === "poor" ? r.landmarks : "none",
    template: typeof r.template === "boolean" ? r.template : null,
    issues: r.issues.filter((i): i is QualityIssue => typeof i === "string" && i in COST),
    score: Math.max(0, Math.min(100, r.score)), measured_at: typeof r.measured_at === "string" ? r.measured_at : "",
  };
}

/**
 * Of a person's photos, what to do: nothing, add a better one, or replace
 * the poor ones. `best` is the photo to keep as the reference.
 */
export function photoAdvice(reports: { id: string; report: QualityReport | null }[]): {
  best: string | null; replace: string[]; unmeasured: number; needsBetter: boolean;
} {
  const measured = reports.filter((r): r is { id: string; report: QualityReport } => !!r.report);
  const ranked = [...measured].sort((a, b) => b.report.score - a.report.score);
  const replace = measured.filter((r) => gradeOf(r.report) === "replace").map((r) => r.id);
  return {
    best: ranked[0]?.id ?? null,
    replace,
    unmeasured: reports.length - measured.length,
    needsBetter: measured.length > 0 && !measured.some((r) => gradeOf(r.report) === "good"),
  };
}

/** Brightness per pixel of RGBA data (as a canvas gives it). */
export function toGray(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number): GrayImage {
  const data = new Uint8Array(width * height);
  for (let k = 0, p = 0; k < data.length; k++, p += 4) {
    data[k] = (rgba[p] * 299 + rgba[p + 1] * 587 + rgba[p + 2] * 114) / 1000;
  }
  return { data, width, height };
}

/** What the browser's detector returns for a face (MediaPipe's FaceDetector). */
export interface Detection {
  boundingBox?: { originX: number; originY: number; width: number; height: number };
  categories?: { score: number }[];
  /** Normalised to the image: the two eyes, nose tip, mouth, then the ears. */
  keypoints?: { x: number; y: number }[];
}

/**
 * Below this the detector is guessing: the console's detector is asked for
 * everything above 0.2, and a guess measured as a face gives wrong advice.
 */
export const FACE_MIN_SCORE = 0.5;

/** The detector's faces it is sure of, in the pixels of the image it looked at. */
export function facesOf(detections: Detection[] | undefined, width: number, height: number): FaceInPhoto[] {
  return (detections ?? []).flatMap((d) => {
    const b = d.boundingBox;
    const score = d.categories?.[0]?.score;
    if (!b || (score ?? 0) < FACE_MIN_SCORE) return [];
    const k = (d.keypoints ?? []).map((p) => ({ x: p.x * width, y: p.y * height }));
    const eyes = k.length >= 4 ? [k[0], k[1]].sort((a, c) => a.x - c.x) : null;
    return [{
      x: b.originX, y: b.originY, width: b.width, height: b.height, score,
      points: eyes ? { leftEye: eyes[0], rightEye: eyes[1], nose: k[2], mouth: k[3] } : null,
    }];
  });
}
