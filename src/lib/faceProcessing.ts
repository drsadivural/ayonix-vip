/**
 * Face processing pipeline: alignment, light normalization, tracking,
 * embedding stabilization, and unknown event deduplication.
 * All processing happens in-browser on canvas before embedding extraction.
 */

// ─── Types ───

interface Point { x: number; y: number }

// ─── Face Alignment (similarity transform using eye positions) ───

/**
 * Align a face crop so that eyes are horizontal at canonical positions.
 * This corrects in-plane rotation and scale, approximating "3D normalization"
 * via a 2D similarity transform based on landmark geometry.
 */
export function alignFaceCrop(
  sourceCanvas: HTMLCanvasElement,
  leftEye: Point,
  rightEye: Point,
  outputSize = 112,
): HTMLCanvasElement {
  const out = document.createElement("canvas");
  out.width = outputSize;
  out.height = outputSize;
  const ctx = out.getContext("2d")!;

  // CRITICAL FIX: Ensure eyes are in IMAGE-SPACE order (left = smaller x).
  // MediaPipe returns anatomical labels (person's left/right), which are
  // reversed in image space. Without this swap, atan2 produces ~±180° rotation,
  // flipping the face upside-down and causing "no face detected" on the backend.
  let imgLeftEye = leftEye;
  let imgRightEye = rightEye;
  if (leftEye.x > rightEye.x) {
    imgLeftEye = rightEye;
    imgRightEye = leftEye;
  }

  // Canonical eye positions (normalized to output size)
  const canonLeft = { x: outputSize * 0.3, y: outputSize * 0.35 };
  const canonRight = { x: outputSize * 0.7, y: outputSize * 0.35 };

  const dx = imgRightEye.x - imgLeftEye.x;
  const dy = imgRightEye.y - imgLeftEye.y;
  const cdx = canonRight.x - canonLeft.x;
  const cdy = canonRight.y - canonLeft.y;
  const srcDist = Math.sqrt(dx * dx + dy * dy);
  const dstDist = Math.sqrt(cdx * cdx + cdy * cdy);

  if (srcDist < 1) {
    ctx.drawImage(sourceCanvas, 0, 0, outputSize, outputSize);
    return out;
  }

  const scale = dstDist / srcDist;
  const angle = Math.atan2(dy, dx) - Math.atan2(cdy, cdx);
  const cos = Math.cos(angle) * scale;
  const sin = Math.sin(angle) * scale;

  ctx.save();
  ctx.setTransform(
    cos, sin, -sin, cos,
    canonLeft.x - cos * imgLeftEye.x + sin * imgLeftEye.y,
    canonLeft.y - sin * imgLeftEye.x - cos * imgLeftEye.y,
  );
  ctx.drawImage(sourceCanvas, 0, 0);
  ctx.restore();

  console.log(`[FaceProcessing] Alignment: angle=${(angle * 180 / Math.PI).toFixed(1)}° scale=${scale.toFixed(2)}`);
  return out;
}

/**
 * Estimate head pose from 5-point landmarks (approximate).
 */
export function estimateHeadPose(
  leftEye: Point, rightEye: Point, nose: Point,
  mouthLeft: Point, mouthRight: Point,
): { yaw: number; pitch: number; roll: number } {
  const dx = rightEye.x - leftEye.x;
  const dy = rightEye.y - leftEye.y;
  const roll = Math.atan2(dy, dx) * (180 / Math.PI);

  const eyeCenterX = (leftEye.x + rightEye.x) / 2;
  const eyeDist = Math.sqrt(dx * dx + dy * dy);
  const noseOffset = (nose.x - eyeCenterX) / (eyeDist || 1);
  const yaw = noseOffset * 45;

  const eyeCenterY = (leftEye.y + rightEye.y) / 2;
  const mouthCenterY = (mouthLeft.y + mouthRight.y) / 2;
  const faceH = mouthCenterY - eyeCenterY;
  const noseRatio = faceH > 0 ? (nose.y - eyeCenterY) / faceH : 0.5;
  const pitch = (noseRatio - 0.55) * 60;

  return { yaw, pitch, roll };
}

// ─── Light Normalization ───

/**
 * Apply adaptive illumination normalization for challenging lighting:
 * 1. Adaptive gamma based on mean luminance (handles both dark and overexposed)
 * 2. CLAHE-inspired local contrast enhancement
 * 3. Histogram equalization blend
 * Modifies the canvas in-place and returns it.
 */
export function normalizeLighting(canvas: HTMLCanvasElement, gamma = 0.8): HTMLCanvasElement {
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const data = imageData.data;
  const totalPixels = data.length / 4;

  // Compute luminance histogram + mean
  const hist = new Uint32Array(256);
  let lumSum = 0;
  for (let i = 0; i < data.length; i += 4) {
    const lum = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
    hist[lum]++;
    lumSum += lum;
  }
  const meanLum = lumSum / totalPixels;

  // Adaptive gamma: brighten dark images, darken overexposed
  let adaptiveGamma = gamma;
  if (meanLum < 80) {
    adaptiveGamma = 0.5; // very dark — aggressive brighten
  } else if (meanLum < 120) {
    adaptiveGamma = 0.65; // dim — moderate brighten
  } else if (meanLum > 200) {
    adaptiveGamma = 1.3; // overexposed / strong light reflection — darken
  } else if (meanLum > 170) {
    adaptiveGamma = 1.1; // slightly bright
  }

  // CDF for histogram equalization
  const cdf = new Float32Array(256);
  cdf[0] = hist[0] / totalPixels;
  for (let i = 1; i < 256; i++) {
    cdf[i] = cdf[i - 1] + hist[i] / totalPixels;
  }

  // CLAHE-inspired clip: redistribute histogram peaks to reduce contrast blow-out
  const clipLimit = totalPixels * 0.02; // 2% clip
  let excess = 0;
  const clippedHist = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    if (hist[i] > clipLimit) {
      excess += hist[i] - clipLimit;
      clippedHist[i] = clipLimit;
    } else {
      clippedHist[i] = hist[i];
    }
  }
  const redistrib = Math.floor(excess / 256);
  const clippedCdf = new Float32Array(256);
  clippedCdf[0] = (clippedHist[0] + redistrib) / totalPixels;
  for (let i = 1; i < 256; i++) {
    clippedCdf[i] = clippedCdf[i - 1] + (clippedHist[i] + redistrib) / totalPixels;
  }

  // Build LUT: blend gamma (40%) + standard EQ (20%) + CLAHE EQ (40%)
  const lut = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    const gc = Math.pow(i / 255, adaptiveGamma) * 255;
    const eq = cdf[i] * 255;
    const clahe = clippedCdf[i] * 255;
    lut[i] = Math.min(255, Math.max(0, Math.round(gc * 0.4 + eq * 0.2 + clahe * 0.4)));
  }

  for (let i = 0; i < data.length; i += 4) {
    data[i] = lut[data[i]];
    data[i + 1] = lut[data[i + 1]];
    data[i + 2] = lut[data[i + 2]];
  }

  ctx.putImageData(imageData, 0, 0);
  console.log(`[FaceProcessing] Adaptive light normalization: meanLum=${meanLum.toFixed(0)} gamma=${adaptiveGamma}`);
  return canvas;
}

// ─── Face tracker: motion-predicted, closest pairs first ───

interface TrackedFace {
  trackId: string;
  bbox: { x: number; y: number; w: number; h: number };
  /** Centre velocity (normalised units per ms), from the last two sightings. */
  vx: number;
  vy: number;
  lastSeen: number;
  age: number;
}

type Box = { x: number; y: number; w: number; h: number };

function iou(a: Box, b: Box): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * Stable track ids for faces from frame to frame.
 *
 * Each face is matched to the track whose box, carried forward along its own
 * motion to now, it overlaps most (or, for a small fast face whose boxes no
 * longer overlap, whose centre it is nearest: within one face width between
 * passes a frame apart, up to two and a half when passes are a quarter of a
 * second apart, as a walking person's face moves that far in that time).
 * Pairs are joined best first over all faces at once, so two people crossing
 * keep their own ids instead of whichever face came first in the list taking
 * the better track. A track survives 1.5 s unseen (a turn, a hand passing).
 */
export class FaceTracker {
  private tracks: TrackedFace[] = [];
  private nextId = 1;
  private readonly iouThreshold = 0.2;
  /** Drop a track after this long unseen: long enough to outlast a face held between detector looks. */
  private readonly maxMissMs = 1500;
  /** Furthest a centre may be from where its track was heading, in face widths, `dt` ms on. */
  private maxCentreJump(dt: number): number {
    return 1 + 1.5 * Math.min(1, Math.max(0, (dt - 50) / 200));
  }

  /** Where a track's box is expected now. */
  private predicted(t: TrackedFace, now: number): Box {
    const dt = Math.min(500, Math.max(0, now - t.lastSeen));
    return { ...t.bbox, x: t.bbox.x + t.vx * dt, y: t.bbox.y + t.vy * dt };
  }

  /**
   * Match new detections against existing tracks.
   * Returns stable trackIds for each detection.
   */
  update(
    detections: Array<{ bbox: Box }>,
    now: number = performance.now(),
  ): string[] {
    // Tracks unseen too long are gone before matching, not after it.
    this.tracks = this.tracks.filter((t) => now - t.lastSeen < this.maxMissMs);
    const assignments: string[] = new Array(detections.length).fill("");
    const pairs: Array<{ di: number; ti: number; score: number }> = [];
    const predictions = this.tracks.map((t) => this.predicted(t, now));
    for (let di = 0; di < detections.length; di++) {
      const d = detections[di].bbox;
      for (let ti = 0; ti < this.tracks.length; ti++) {
        const p = predictions[ti];
        const overlap = iou(d, p);
        if (overlap >= this.iouThreshold) {
          pairs.push({ di, ti, score: 1 + overlap });
          continue;
        }
        const size = Math.max(d.w, p.w, 1e-6);
        const jump = Math.hypot(d.x + d.w / 2 - (p.x + p.w / 2), d.y + d.h / 2 - (p.y + p.h / 2)) / size;
        const ratio = Math.max(d.w, p.w) / Math.max(1e-6, Math.min(d.w, p.w));
        const limit = this.maxCentreJump(now - this.tracks[ti].lastSeen);
        if (jump <= limit && ratio <= 1.8) pairs.push({ di, ti, score: 1 - jump / limit });
      }
    }
    pairs.sort((a, b) => b.score - a.score);
    const usedTracks = new Set<number>();
    for (const { di, ti } of pairs) {
      if (assignments[di] || usedTracks.has(ti)) continue;
      usedTracks.add(ti);
      const t = this.tracks[ti];
      const d = detections[di].bbox;
      const dt = Math.max(1, now - t.lastSeen);
      // Velocity of the centre, lightly smoothed so one jittery box does not fling the next prediction.
      const vx = (d.x + d.w / 2 - (t.bbox.x + t.bbox.w / 2)) / dt;
      const vy = (d.y + d.h / 2 - (t.bbox.y + t.bbox.h / 2)) / dt;
      t.vx = t.age > 1 ? t.vx * 0.5 + vx * 0.5 : vx;
      t.vy = t.age > 1 ? t.vy * 0.5 + vy * 0.5 : vy;
      t.bbox = { ...d };
      t.lastSeen = now;
      t.age++;
      assignments[di] = t.trackId;
    }

    // Create new tracks for unmatched detections
    for (let di = 0; di < detections.length; di++) {
      if (!assignments[di]) {
        const trackId = `track_${this.nextId++}`;
        this.tracks.push({ trackId, bbox: { ...detections[di].bbox }, vx: 0, vy: 0, lastSeen: now, age: 1 });
        assignments[di] = trackId;
      }
    }

    return assignments;
  }
}

// ─── Cosine Similarity ───

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return normA > 0 && normB > 0 ? dot / (Math.sqrt(normA) * Math.sqrt(normB)) : 0;
}

// ─── Multi-frame Embedding Stabilization ───

export class EmbeddingStabilizer {
  private buffers = new Map<string, number[][]>();
  private readonly windowSize: number;
  private readonly outlierThreshold: number;

  constructor(windowSize = 8, outlierThreshold = 0.65) {
    this.windowSize = windowSize;
    this.outlierThreshold = outlierThreshold;
  }

  /** Add embedding for a track, return averaged embedding with outlier rejection */
  add(trackId: string, embedding: number[]): number[] {
    let buf = this.buffers.get(trackId);
    if (!buf) {
      buf = [];
      this.buffers.set(trackId, buf);
    }
    buf.push(embedding);
    if (buf.length > this.windowSize) buf.shift();

    // If we have enough samples, reject outliers (embeddings too different from median)
    let validEmbeddings = buf;
    if (buf.length >= 3) {
      // Compute centroid
      const dim = embedding.length;
      const centroid = new Array(dim).fill(0);
      for (const e of buf) {
        for (let i = 0; i < dim; i++) centroid[i] += e[i];
      }
      for (let i = 0; i < dim; i++) centroid[i] /= buf.length;

      // Keep only embeddings with cosine sim > threshold to centroid
      validEmbeddings = buf.filter((e) => {
        let dot = 0, nA = 0, nB = 0;
        for (let i = 0; i < dim; i++) {
          dot += e[i] * centroid[i];
          nA += e[i] * e[i];
          nB += centroid[i] * centroid[i];
        }
        const sim = nA > 0 && nB > 0 ? dot / (Math.sqrt(nA) * Math.sqrt(nB)) : 0;
        return sim >= this.outlierThreshold;
      });
      if (validEmbeddings.length === 0) validEmbeddings = buf; // fallback
    }

    const dim = embedding.length;
    const avg = new Array(dim).fill(0);
    for (const e of validEmbeddings) {
      for (let i = 0; i < dim; i++) avg[i] += e[i];
    }
    for (let i = 0; i < dim; i++) avg[i] /= validEmbeddings.length;
    return avg;
  }

  prune(activeTrackIds: Set<string>) {
    for (const key of this.buffers.keys()) {
      if (!activeTrackIds.has(key)) this.buffers.delete(key);
    }
  }
}

// ─── Unknown Cache (10-minute TTL dedup) ───

export interface UnknownRecord {
  key: string;
  firstSeenAt: number;
  lastSeenAt: number;
  count: number;
  lastDetectedFaceThumbnail: string;
  cameraId: string;
  cameraName: string;
  representativeEmbedding?: number[];
}

export class UnknownCache {
  private cache = new Map<string, UnknownRecord>();
  private readonly ttlMs: number;
  private readonly mergeThreshold: number;

  constructor(ttlMs = 10 * 60 * 1000, mergeThreshold = 0.80) {
    this.ttlMs = ttlMs;
    this.mergeThreshold = mergeThreshold;
  }

  /**
   * Add or merge an unknown detection. Returns the aggregated record.
   */
  addOrMerge(
    trackId: string | null,
    embedding: number[] | null,
    thumbnail: string,
    cameraId: string,
    cameraName: string,
  ): UnknownRecord {
    const now = Date.now();
    this.expireOld(now);

    // Try by trackId first
    if (trackId) {
      const existing = this.cache.get(trackId);
      if (existing && (now - existing.lastSeenAt) < this.ttlMs) {
        existing.lastSeenAt = now;
        existing.count++;
        existing.lastDetectedFaceThumbnail = thumbnail;
        existing.cameraId = cameraId;
        existing.cameraName = cameraName;
        console.log(`[UnknownCache] Merged by trackId=${trackId}, count=${existing.count}`);
        return existing;
      }
    }

    // Try by embedding similarity
    if (embedding) {
      for (const [, rec] of this.cache) {
        if ((now - rec.lastSeenAt) >= this.ttlMs) continue;
        if (rec.representativeEmbedding && rec.cameraId === cameraId) {
          const sim = cosineSimilarity(embedding, rec.representativeEmbedding);
          if (sim >= this.mergeThreshold) {
            rec.lastSeenAt = now;
            rec.count++;
            rec.lastDetectedFaceThumbnail = thumbnail;
            rec.cameraName = cameraName;
            console.log(`[UnknownCache] Merged by embedding sim=${sim.toFixed(3)}, count=${rec.count}`);
            return rec;
          }
        }
      }
    }

    // Create new record
    const key = trackId || `unk_${now}_${Math.random().toString(36).slice(2, 6)}`;
    const record: UnknownRecord = {
      key,
      firstSeenAt: now,
      lastSeenAt: now,
      count: 1,
      lastDetectedFaceThumbnail: thumbnail,
      cameraId,
      cameraName,
      representativeEmbedding: embedding ?? undefined,
    };
    this.cache.set(key, record);
    console.log(`[UnknownCache] New unknown: key=${key}`);
    return record;
  }

  getAll(): UnknownRecord[] {
    const now = Date.now();
    this.expireOld(now);
    return Array.from(this.cache.values()).sort((a, b) => b.lastSeenAt - a.lastSeenAt);
  }

  private expireOld(now: number) {
    for (const [key, rec] of this.cache) {
      if (now - rec.lastSeenAt >= this.ttlMs) {
        this.cache.delete(key);
      }
    }
  }
}
