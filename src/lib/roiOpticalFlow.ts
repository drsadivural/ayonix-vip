/**
 * Lightweight ROI tracker that refines face bounding-boxes and landmarks
 * between heavy MediaPipe detections by estimating per-face translation
 * via normalized cross-correlation (NCC) template matching on a downscaled
 * grayscale patch. This is a pragmatic stand-in for sparse Lucas–Kanade
 * optical flow: it gives sub-detection-rate motion updates without
 * reinitializing the detector each frame.
 *
 * Usage:
 *   const flow = new RoiFlowTracker();
 *   // after a fresh detection pass:
 *   flow.seed(video, faces);
 *   // on every intermediate animation frame:
 *   const deltas = flow.track(video); // Map<trackId, {dx, dy}> normalized
 *   // apply delta to bbox + landmarks
 */

import type { DetectedFace, NormalizedBBox, FaceLandmarks, NormalizedPoint } from "@/types/verification";

const TEMPLATE_SIZE = 24;       // grayscale template W=H
const SEARCH_RADIUS_PX = 10;    // pixels at template scale (≈ template px units)
const MAX_TRACKS = 6;

interface Template {
  trackId: string;
  data: Float32Array;     // mean-centred grayscale, length = TEMPLATE_SIZE*TEMPLATE_SIZE
  norm: number;           // sqrt(sum(data^2)) for NCC denominator
  // Centre of the template in video pixels at seed time
  cx: number;
  cy: number;
  // Half-extents of source ROI in video pixels (template covers this area)
  halfW: number;
  halfH: number;
  // Accumulated translation since seed, in normalised video coords (0..1)
  accDx: number;
  accDy: number;
  lastSeen: number;
}

export interface FlowDelta {
  dx: number; // normalised (0..1) translation since LAST track() call
  dy: number;
}

export class RoiFlowTracker {
  private templates = new Map<string, Template>();
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;

  private ensureCanvas(): CanvasRenderingContext2D | null {
    if (!this.canvas) {
      this.canvas = document.createElement("canvas");
      this.canvas.width = TEMPLATE_SIZE + SEARCH_RADIUS_PX * 2;
      this.canvas.height = TEMPLATE_SIZE + SEARCH_RADIUS_PX * 2;
      this.ctx = this.canvas.getContext("2d", { willReadFrequently: true });
    }
    return this.ctx;
  }

  /** Convert RGBA ImageData → mean-centred Float32 grayscale + norm. */
  private toTemplate(img: ImageData, sx: number, sy: number, size: number) {
    const out = new Float32Array(size * size);
    let sum = 0;
    const stride = img.width;
    for (let y = 0; y < size; y++) {
      const row = (sy + y) * stride;
      for (let x = 0; x < size; x++) {
        const i = (row + sx + x) * 4;
        const g = 0.299 * img.data[i] + 0.587 * img.data[i + 1] + 0.114 * img.data[i + 2];
        out[y * size + x] = g;
        sum += g;
      }
    }
    const mean = sum / (size * size);
    let normSq = 0;
    for (let i = 0; i < out.length; i++) {
      out[i] -= mean;
      normSq += out[i] * out[i];
    }
    return { data: out, norm: Math.sqrt(normSq) || 1 };
  }

  /** Sample a square ROI from the video into a scratch canvas, return ImageData. */
  private sampleROI(
    video: HTMLVideoElement,
    cx: number,
    cy: number,
    halfW: number,
    halfH: number,
    outSize: number,
  ): ImageData | null {
    const ctx = this.ensureCanvas();
    if (!ctx || !this.canvas) return null;
    if (this.canvas.width !== outSize || this.canvas.height !== outSize) {
      this.canvas.width = outSize;
      this.canvas.height = outSize;
    }
    const sx = cx - halfW;
    const sy = cy - halfH;
    const sw = halfW * 2;
    const sh = halfH * 2;
    if (sw <= 1 || sh <= 1) return null;
    try {
      ctx.drawImage(video, sx, sy, sw, sh, 0, 0, outSize, outSize);
      return ctx.getImageData(0, 0, outSize, outSize);
    } catch {
      return null;
    }
  }

  /** Seed/refresh templates from a fresh detection pass. */
  seed(video: HTMLVideoElement, faces: DetectedFace[]) {
    if (!video.videoWidth || !video.videoHeight) return;
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const now = performance.now();
    const keep = new Set<string>();

    for (const f of faces.slice(0, MAX_TRACKS)) {
      const cx = (f.bbox.x + f.bbox.w * 0.5) * vw;
      const cy = (f.bbox.y + f.bbox.h * 0.5) * vh;
      // ROI = central 70% of bbox (avoids background contaminating template).
      const halfW = Math.max(8, f.bbox.w * vw * 0.35);
      const halfH = Math.max(8, f.bbox.h * vh * 0.35);
      const img = this.sampleROI(video, cx, cy, halfW, halfH, TEMPLATE_SIZE);
      if (!img) continue;
      const { data, norm } = this.toTemplate(img, 0, 0, TEMPLATE_SIZE);
      this.templates.set(f.trackId, {
        trackId: f.trackId,
        data,
        norm,
        cx,
        cy,
        halfW,
        halfH,
        accDx: 0,
        accDy: 0,
        lastSeen: now,
      });
      keep.add(f.trackId);
    }

    // Drop stale templates not present in latest detection.
    for (const id of Array.from(this.templates.keys())) {
      if (!keep.has(id)) this.templates.delete(id);
    }
  }

  /**
   * Run one frame of NCC-based translation tracking for every templated face.
   * Returns the *incremental* normalised translation since the previous call,
   * keyed by trackId.
   */
  track(video: HTMLVideoElement): Map<string, FlowDelta> {
    const out = new Map<string, FlowDelta>();
    if (!video.videoWidth || !video.videoHeight || this.templates.size === 0) return out;
    const vw = video.videoWidth;
    const vh = video.videoHeight;

    for (const tpl of this.templates.values()) {
      // Sample search window around current predicted centre.
      const winSize = TEMPLATE_SIZE + SEARCH_RADIUS_PX * 2;
      // Map search-window pixels back to source extents using same scale as template.
      const scaleX = tpl.halfW * 2 / TEMPLATE_SIZE;
      const scaleY = tpl.halfH * 2 / TEMPLATE_SIZE;
      const searchHalfW = (winSize * 0.5) * scaleX;
      const searchHalfH = (winSize * 0.5) * scaleY;
      const img = this.sampleROI(video, tpl.cx, tpl.cy, searchHalfW, searchHalfH, winSize);
      if (!img) continue;

      // Slide template over search window, pick max NCC.
      let bestScore = -Infinity;
      let bestDx = 0;
      let bestDy = 0;
      const tplData = tpl.data;
      const tplNorm = tpl.norm;
      for (let oy = 0; oy <= SEARCH_RADIUS_PX * 2; oy++) {
        for (let ox = 0; ox <= SEARCH_RADIUS_PX * 2; ox++) {
          // Compute mean of window region first
          let sum = 0;
          for (let y = 0; y < TEMPLATE_SIZE; y++) {
            const row = (oy + y) * winSize;
            for (let x = 0; x < TEMPLATE_SIZE; x++) {
              const i = (row + ox + x) * 4;
              sum += 0.299 * img.data[i] + 0.587 * img.data[i + 1] + 0.114 * img.data[i + 2];
            }
          }
          const mean = sum / (TEMPLATE_SIZE * TEMPLATE_SIZE);
          let dot = 0;
          let normSq = 0;
          for (let y = 0; y < TEMPLATE_SIZE; y++) {
            const row = (oy + y) * winSize;
            for (let x = 0; x < TEMPLATE_SIZE; x++) {
              const i = (row + ox + x) * 4;
              const g = 0.299 * img.data[i] + 0.587 * img.data[i + 1] + 0.114 * img.data[i + 2] - mean;
              const t = tplData[y * TEMPLATE_SIZE + x];
              dot += g * t;
              normSq += g * g;
            }
          }
          const denom = Math.sqrt(normSq) * tplNorm || 1;
          const score = dot / denom;
          if (score > bestScore) {
            bestScore = score;
            bestDx = (ox - SEARCH_RADIUS_PX) * scaleX;
            bestDy = (oy - SEARCH_RADIUS_PX) * scaleY;
          }
        }
      }

      // Reject low-confidence matches — keep face static rather than drift.
      if (bestScore < 0.55) {
        out.set(tpl.trackId, { dx: 0, dy: 0 });
        continue;
      }

      // Update template centre (predict-then-correct) and return incremental
      // translation in normalised video coords.
      const incDx = bestDx;
      const incDy = bestDy;
      tpl.cx += incDx;
      tpl.cy += incDy;
      out.set(tpl.trackId, { dx: incDx / vw, dy: incDy / vh });
    }

    return out;
  }

  clear() {
    this.templates.clear();
  }
}

/** Apply a translation delta to a bbox (clamped to [0,1]). */
export function shiftBBox(bbox: NormalizedBBox, dx: number, dy: number): NormalizedBBox {
  return {
    x: Math.min(1 - bbox.w, Math.max(0, bbox.x + dx)),
    y: Math.min(1 - bbox.h, Math.max(0, bbox.y + dy)),
    w: bbox.w,
    h: bbox.h,
  };
}

function shiftPoint(p: NormalizedPoint, dx: number, dy: number): NormalizedPoint {
  return { x: p.x + dx, y: p.y + dy, z: p.z, confidence: p.confidence };
}

/** Apply a translation delta to a landmark set (sparse + dense). */
export function shiftLandmarks(lm: FaceLandmarks, dx: number, dy: number): FaceLandmarks {
  return {
    leftEye: shiftPoint(lm.leftEye, dx, dy),
    rightEye: shiftPoint(lm.rightEye, dx, dy),
    noseTip: shiftPoint(lm.noseTip, dx, dy),
    mouthLeft: shiftPoint(lm.mouthLeft, dx, dy),
    mouthRight: shiftPoint(lm.mouthRight, dx, dy),
    dense: lm.dense?.map((p) => shiftPoint(p, dx, dy)),
  };
}