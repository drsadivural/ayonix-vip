/**
 * Strict post-detection face validation pipeline.
 *
 * Every face produced by the detector MUST pass through validateFace before
 * any landmarks, mesh, tracking ID, or recognition is shown. This prevents the
 * system from drawing boxes on phones, monitors, whiteboards, or random
 * background regions even when the raw detector confidence is high.
 */
import type {
  DetectedFace,
  FaceRejectionReason,
  FaceValidationMetrics,
  FaceValidationResult,
  NormalizedBBox,
} from "@/types/verification";
import type { AppSettings } from "@/stores/settingsStore";
import { estimateHeadPose } from "@/lib/faceProcessing";

// Reusable 64x64 sampling canvas — avoids per-frame allocations.
let _sampleCanvas: HTMLCanvasElement | null = null;
let _sampleCtx: CanvasRenderingContext2D | null = null;
const SAMPLE_SIZE = 64;

function getSampler(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (typeof document === "undefined") return null;
  if (!_sampleCanvas) {
    _sampleCanvas = document.createElement("canvas");
    _sampleCanvas.width = SAMPLE_SIZE;
    _sampleCanvas.height = SAMPLE_SIZE;
    _sampleCtx = _sampleCanvas.getContext("2d", { willReadFrequently: true });
  }
  return _sampleCtx ? { canvas: _sampleCanvas, ctx: _sampleCtx } : null;
}

/** IoU between two normalized bboxes. */
export function bboxIoU(a: NormalizedBBox, b: NormalizedBBox): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

/** Strict NMS — keep highest-quality face per overlapping cluster. */
export function applyNMS(faces: DetectedFace[], iouThreshold: number): DetectedFace[] {
  // Sort by quality desc, then by bbox area desc (larger faces beat tiny ones)
  const sorted = [...faces].sort((a, b) => {
    const qd = (b.quality ?? 0) - (a.quality ?? 0);
    if (Math.abs(qd) > 0.001) return qd;
    return b.bbox.w * b.bbox.h - a.bbox.w * a.bbox.h;
  });
  const kept: DetectedFace[] = [];
  for (const f of sorted) {
    let dup = false;
    for (const k of kept) {
      if (bboxIoU(f.bbox, k.bbox) > iouThreshold) { dup = true; break; }
    }
    if (!dup) kept.push(f);
  }
  return kept;
}

/** Sample image quality (blur / brightness / contrast) from a video crop. */
function sampleCropQuality(
  video: HTMLVideoElement,
  px: number, py: number, pw: number, ph: number,
): { blur: number; brightness: number; contrast: number } {
  const s = getSampler();
  if (!s || pw <= 2 || ph <= 2) {
    return { blur: 9999, brightness: 128, contrast: 64 };
  }
  try {
    s.ctx.drawImage(video, px, py, pw, ph, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
    const img = s.ctx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data;
    const N = SAMPLE_SIZE * SAMPLE_SIZE;
    const lum = new Float32Array(N);
    let sum = 0;
    for (let i = 0, j = 0; i < img.length; i += 4, j++) {
      const v = 0.299 * img[i] + 0.587 * img[i + 1] + 0.114 * img[i + 2];
      lum[j] = v;
      sum += v;
    }
    const mean = sum / N;
    let varSum = 0;
    for (let j = 0; j < N; j++) {
      const d = lum[j] - mean;
      varSum += d * d;
    }
    const contrast = Math.sqrt(varSum / N);

    // Discrete Laplacian variance — sharpness proxy
    let lapMean = 0, lapCount = 0;
    const lapVals = new Float32Array((SAMPLE_SIZE - 2) * (SAMPLE_SIZE - 2));
    for (let y = 1; y < SAMPLE_SIZE - 1; y++) {
      for (let x = 1; x < SAMPLE_SIZE - 1; x++) {
        const i = y * SAMPLE_SIZE + x;
        const v = 4 * lum[i] - lum[i - 1] - lum[i + 1] - lum[i - SAMPLE_SIZE] - lum[i + SAMPLE_SIZE];
        lapVals[lapCount++] = v;
        lapMean += v;
      }
    }
    lapMean /= lapCount;
    let lapVar = 0;
    for (let k = 0; k < lapCount; k++) {
      const d = lapVals[k] - lapMean;
      lapVar += d * d;
    }
    lapVar /= lapCount;

    return { blur: lapVar, brightness: mean, contrast };
  } catch {
    return { blur: 9999, brightness: 128, contrast: 64 };
  }
}

/**
 * Validate a single detection against the strict pipeline.
 * Pure / synchronous; safe to call from the rAF detection loop.
 */
export function validateFace(
  face: DetectedFace,
  video: HTMLVideoElement | null,
  videoW: number,
  videoH: number,
  s: AppSettings,
): FaceValidationResult {
  const { bbox, landmarks } = face;
  const pxW = bbox.w * videoW;
  const pxH = bbox.h * videoH;

  // A) Minimum size — driven by `minFaceSize` (user-configurable square edge).
  // We fall back to legacy minFaceWidth/minFaceHeight when present so existing
  // configurations don't silently drop to 0.
  const minEdge = Math.max(
    1,
    s.minFaceSize ?? Math.max(s.minFaceWidth ?? 0, s.minFaceHeight ?? 0),
  );
  if (pxW < minEdge || pxH < minEdge) {
    return reject("FACE_TOO_SMALL", { pxW, pxH, video, bbox, landmarks, videoW, videoH, s });
  }

  // B) Aspect ratio (face bbox is roughly square / portrait)
  const aspect = pxW / Math.max(1, pxH);
  if (aspect < s.faceAspectMin || aspect > s.faceAspectMax) {
    return reject("INVALID_ASPECT_RATIO", { pxW, pxH, aspect, video, bbox, landmarks, videoW, videoH, s });
  }

  // C) Landmark presence + finiteness
  const lmList = [landmarks.leftEye, landmarks.rightEye, landmarks.noseTip, landmarks.mouthLeft, landmarks.mouthRight];
  for (const p of lmList) {
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) {
      return reject("LANDMARKS_MISSING", { pxW, pxH, aspect, video, bbox, landmarks, videoW, videoH, s });
    }
  }

  // C2) Landmarks inside bbox (with small padding)
  const pad = 0.05;
  for (const p of lmList) {
    if (
      p.x < bbox.x - pad * bbox.w || p.x > bbox.x + bbox.w + pad * bbox.w ||
      p.y < bbox.y - pad * bbox.h || p.y > bbox.y + bbox.h + pad * bbox.h
    ) {
      return reject("LANDMARKS_OUTSIDE_BBOX", { pxW, pxH, aspect, video, bbox, landmarks, videoW, videoH, s });
    }
  }

  // C3) No duplicate landmarks (clustered)
  const eyeDx = landmarks.rightEye.x - landmarks.leftEye.x;
  const eyeDy = landmarks.rightEye.y - landmarks.leftEye.y;
  const eyeDist = Math.hypot(eyeDx, eyeDy);
  const eyeDistRatio = eyeDist / Math.max(1e-6, bbox.w);
  if (eyeDistRatio < s.minEyeDistRatio) {
    return reject("INVALID_LANDMARK_GEOMETRY", { pxW, pxH, aspect, eyeDistRatio, video, bbox, landmarks, videoW, videoH, s });
  }

  // D) Geometry — eyes above nose, nose above mouth
  const eyeY = (landmarks.leftEye.y + landmarks.rightEye.y) / 2;
  const mouthY = (landmarks.mouthLeft.y + landmarks.mouthRight.y) / 2;
  if (!(eyeY < landmarks.noseTip.y && landmarks.noseTip.y < mouthY)) {
    return reject("INVALID_LANDMARK_GEOMETRY", { pxW, pxH, aspect, eyeDistRatio, video, bbox, landmarks, videoW, videoH, s });
  }

  // E) Pose
  const pose = estimateHeadPose(
    landmarks.leftEye, landmarks.rightEye, landmarks.noseTip,
    landmarks.mouthLeft, landmarks.mouthRight,
  );
  if (Math.abs(pose.yaw) > s.maxYaw || Math.abs(pose.pitch) > s.maxPitch || Math.abs(pose.roll) > s.maxRoll) {
    return reject("BAD_POSE", { pxW, pxH, aspect, eyeDistRatio, pose, video, bbox, landmarks, videoW, videoH, s });
  }

  // F) Quality — blur / brightness / contrast (sampled from video crop)
  let blur = 9999, brightness = 128, contrast = 64;
  if (video && video.readyState >= 2) {
    const px = Math.max(0, Math.floor(bbox.x * videoW));
    const py = Math.max(0, Math.floor(bbox.y * videoH));
    const pw = Math.min(videoW - px, Math.floor(bbox.w * videoW));
    const ph = Math.min(videoH - py, Math.floor(bbox.h * videoH));
    const q = sampleCropQuality(video, px, py, pw, ph);
    blur = q.blur; brightness = q.brightness; contrast = q.contrast;

    if (blur < s.minBlurScore) {
      return rejectFinal("FACE_TOO_BLURRY", { pxW, pxH, aspect, eyeDistRatio, pose, blur, brightness, contrast });
    }
    if (brightness < s.minBrightness || brightness > s.maxBrightness) {
      return rejectFinal("BAD_BRIGHTNESS", { pxW, pxH, aspect, eyeDistRatio, pose, blur, brightness, contrast });
    }
    if (contrast < s.minContrast) {
      return rejectFinal("LOW_CONTRAST", { pxW, pxH, aspect, eyeDistRatio, pose, blur, brightness, contrast });
    }
  }

  const metrics: FaceValidationMetrics = {
    bboxPxW: pxW, bboxPxH: pxH, aspect, eyeDistRatio,
    yaw: pose.yaw, pitch: pose.pitch, roll: pose.roll,
    blur, brightness, contrast,
  };
  return { valid: true, metrics };
}

// ─── Internal helpers ───

interface RejCtx {
  pxW: number; pxH: number; aspect?: number; eyeDistRatio?: number;
  pose?: { yaw: number; pitch: number; roll: number };
  video: HTMLVideoElement | null;
  bbox: NormalizedBBox; landmarks: DetectedFace["landmarks"];
  videoW: number; videoH: number; s: AppSettings;
}

function reject(reason: FaceRejectionReason, c: RejCtx): FaceValidationResult {
  // For early rejections we still report best-effort metrics (no quality sample).
  const metrics: FaceValidationMetrics = {
    bboxPxW: c.pxW,
    bboxPxH: c.pxH,
    aspect: c.aspect ?? c.pxW / Math.max(1, c.pxH),
    eyeDistRatio: c.eyeDistRatio ?? 0,
    yaw: c.pose?.yaw ?? 0,
    pitch: c.pose?.pitch ?? 0,
    roll: c.pose?.roll ?? 0,
    blur: 0, brightness: 0, contrast: 0,
  };
  return { valid: false, reason, metrics };
}

function rejectFinal(
  reason: FaceRejectionReason,
  m: { pxW: number; pxH: number; aspect: number; eyeDistRatio: number;
       pose: { yaw: number; pitch: number; roll: number };
       blur: number; brightness: number; contrast: number },
): FaceValidationResult {
  return {
    valid: false,
    reason,
    metrics: {
      bboxPxW: m.pxW, bboxPxH: m.pxH, aspect: m.aspect, eyeDistRatio: m.eyeDistRatio,
      yaw: m.pose.yaw, pitch: m.pose.pitch, roll: m.pose.roll,
      blur: m.blur, brightness: m.brightness, contrast: m.contrast,
    },
  };
}