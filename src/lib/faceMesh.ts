/**
 * Dense facial landmark mesh generator and renderer.
 *
 * Hardened version:
 *  - All generated points are clamped to lie strictly inside a face contour
 *    polygon (oval jaw + forehead arc) derived from the bbox + landmarks.
 *  - Triangles whose centroid falls outside the polygon are dropped.
 *  - Per-track exponential smoothing (One-Euro-lite) removes jitter spikes.
 *  - Normalisation is bbox-relative; nothing references frame coords.
 */
import type { NormalizedBBox, FaceLandmarks, NormalizedPoint } from "@/types/verification";
import type { VideoDisplayMapping } from "@/lib/videoCoordMapper";
import { mapNormToCanvas } from "@/lib/videoCoordMapper";

// ─── Face contour polygon ────────────────────────────────────────

/**
 * Build a closed face polygon (clockwise) in normalised coordinates.
 * Lower half: jaw oval; upper half: forehead arc capped at bbox top.
 */
function buildFacePolygon(bbox: NormalizedBBox, landmarks: FaceLandmarks): NormalizedPoint[] {
  const cx = bbox.x + bbox.w / 2;
  // Anchor vertical center near the eyes for a natural face oval.
  const eyeY = (landmarks.leftEye.y + landmarks.rightEye.y) / 2;
  const noseY = landmarks.noseTip.y;
  const mouthY = (landmarks.mouthLeft.y + landmarks.mouthRight.y) / 2;
  const chinY = Math.min(bbox.y + bbox.h * 0.98, mouthY + (mouthY - noseY) * 1.4);
  const foreheadY = Math.max(bbox.y + bbox.h * 0.04, eyeY - (noseY - eyeY) * 1.6);

  const centerY = (foreheadY + chinY) / 2;
  const halfH = (chinY - foreheadY) / 2;
  // Width tapers slightly; use 92% of bbox for safety inside the box.
  const halfW = bbox.w * 0.46;

  const poly: NormalizedPoint[] = [];
  const N = 40;
  for (let i = 0; i < N; i++) {
    const t = (i / N) * Math.PI * 2;
    // Make the jaw rounder than the forehead: stretch lower half vertically.
    const isLower = Math.sin(t) > 0;
    const vScale = isLower ? 1.0 : 0.88;
    poly.push({
      x: cx + Math.cos(t) * halfW,
      y: centerY + Math.sin(t) * halfH * vScale,
    });
  }
  return poly;
}

function pointInPolygon(p: NormalizedPoint, poly: NormalizedPoint[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > p.y) !== (b.y > p.y)) {
      const xCross = a.x + ((p.y - a.y) * (b.x - a.x)) / (b.y - a.y);
      if (p.x < xCross) inside = !inside;
    }
  }
  return inside;
}

/** Clamp a point toward the polygon centroid until it lies inside. */
function clampToPolygon(
  p: NormalizedPoint,
  poly: NormalizedPoint[],
  centroid: NormalizedPoint
): NormalizedPoint {
  if (pointInPolygon(p, poly)) return p;
  // Binary-search along the segment from centroid → p for the deepest inside point.
  let lo = 0, hi = 1;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2;
    const cand = {
      x: centroid.x + (p.x - centroid.x) * mid,
      y: centroid.y + (p.y - centroid.y) * mid,
    };
    if (pointInPolygon(cand, poly)) lo = mid;
    else hi = mid;
  }
  // Pull back a hair from the boundary to avoid edge flicker.
  const t = lo * 0.97;
  return {
    x: centroid.x + (p.x - centroid.x) * t,
    y: centroid.y + (p.y - centroid.y) * t,
  };
}

function polyCentroid(poly: NormalizedPoint[]): NormalizedPoint {
  let sx = 0, sy = 0;
  for (const p of poly) { sx += p.x; sy += p.y; }
  return { x: sx / poly.length, y: sy / poly.length };
}

// ─── Dense Landmark Generation ───────────────────────────────────

/**
 * Generate a face-shaped landmark cloud (~110 pts) anchored to the bbox
 * and 5 keypoints, then clip every point inside the face polygon.
 */
export function generateDenseLandmarks(
  bbox: NormalizedBBox,
  landmarks: FaceLandmarks
): NormalizedPoint[] {
  const poly = buildFacePolygon(bbox, landmarks);
  const centroid = polyCentroid(poly);

  const pts: NormalizedPoint[] = [];
  const cx = bbox.x + bbox.w / 2;

  const le = landmarks.leftEye;
  const re = landmarks.rightEye;
  const nose = landmarks.noseTip;
  const ml = landmarks.mouthLeft;
  const mr = landmarks.mouthRight;
  const mouthCx = (ml.x + mr.x) / 2;
  const mouthCy = (ml.y + mr.y) / 2;

  // ─── Face contour ring (sampled from the polygon itself) ───
  // Use a slightly inset copy so contour points are guaranteed inside.
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    pts.push({
      x: centroid.x + (p.x - centroid.x) * 0.985,
      y: centroid.y + (p.y - centroid.y) * 0.985,
    });
  }

  // ─── Eyebrows ───
  const browLift = (nose.y - le.y) * 0.35;
  for (const eye of [le, re]) {
    for (let i = 0; i < 5; i++) {
      const t = (i - 2) / 2;
      pts.push({
        x: eye.x + t * bbox.w * 0.085,
        y: eye.y - browLift - Math.cos(t * Math.PI * 0.5) * bbox.h * 0.012,
      });
    }
  }

  // ─── Eyes (6 pts each) ───
  for (const eye of [le, re]) {
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      pts.push({
        x: eye.x + Math.cos(a) * bbox.w * 0.05,
        y: eye.y + Math.sin(a) * bbox.h * 0.022,
      });
    }
  }

  // ─── Nose bridge + wings ───
  const bridgeTopY = (le.y + re.y) / 2;
  for (let i = 0; i < 6; i++) {
    const t = i / 5;
    pts.push({
      x: cx + (nose.x - cx) * t,
      y: bridgeTopY + (nose.y - bridgeTopY) * t,
    });
  }
  const noseW = bbox.w * 0.09;
  for (let i = 0; i < 7; i++) {
    const t = (i - 3) / 3;
    pts.push({
      x: nose.x + t * noseW,
      y: nose.y + (1 - Math.sqrt(Math.max(0, 1 - t * t))) * bbox.h * 0.02 + bbox.h * 0.006,
    });
  }

  // ─── Lips (outer + inner) ───
  const lipH = Math.max(bbox.h * 0.022, (mouthCy - nose.y) * 0.25);
  for (let i = 0; i <= 6; i++) {
    const t = i / 6;
    const x = ml.x + (mr.x - ml.x) * t;
    const bow = -Math.sin(t * Math.PI) * lipH * 0.55 + Math.sin(t * Math.PI * 2) * lipH * 0.18;
    pts.push({ x, y: mouthCy + bow });
  }
  for (let i = 0; i <= 6; i++) {
    const t = i / 6;
    const x = ml.x + (mr.x - ml.x) * t;
    pts.push({ x, y: mouthCy + Math.sin(t * Math.PI) * lipH * 0.7 });
  }
  const innerW = Math.abs(mr.x - ml.x) * 0.3;
  const innerH = lipH * 0.3;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    pts.push({ x: mouthCx + Math.cos(a) * innerW, y: mouthCy + Math.sin(a) * innerH });
  }

  // ─── Cheek fill (interior grid, anchored to eyes/mouth) ───
  const top = bridgeTopY + bbox.h * 0.04;
  const bot = mouthCy + bbox.h * 0.02;
  for (let row = 0; row < 4; row++) {
    const ry = top + ((bot - top) * row) / 3;
    for (let col = 0; col < 5; col++) {
      const t = col / 4;
      const rowW = bbox.w * (0.38 - row * 0.02);
      pts.push({ x: cx - rowW + t * rowW * 2, y: ry });
    }
  }

  // ─── Forehead fill ───
  for (let row = 0; row < 2; row++) {
    const ry = bbox.y + bbox.h * (0.10 + row * 0.08);
    for (let col = 0; col < 5; col++) {
      const t = col / 4;
      const rowW = bbox.w * 0.34;
      pts.push({ x: cx - rowW + t * rowW * 2, y: ry });
    }
  }

  // ─── Chin fill ───
  for (let i = 0; i < 5; i++) {
    const t = (i - 2) / 2;
    pts.push({
      x: cx + t * bbox.w * 0.14,
      y: mouthCy + bbox.h * 0.10 + Math.abs(t) * bbox.h * 0.015,
    });
  }

  // ─── Hard clip every point inside the face polygon ───
  return pts.map((p) => clampToPolygon(p, poly, centroid));
}

// ─── Triangulation ───────────────────────────────────────────────

interface Triangle { a: number; b: number; c: number; }

export function triangulate(points: NormalizedPoint[]): Triangle[] {
  if (points.length < 3) return [];
  const n = points.length;
  const idx = Array.from({ length: n }, (_, i) => i);
  idx.sort((a, b) => points[a].x - points[b].x || points[a].y - points[b].y);

  const tris: Triangle[] = [];
  const maxDist = 0.12;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const dij = dist(points[idx[i]], points[idx[j]]);
      if (dij > maxDist) continue;
      for (let k = j + 1; k < n; k++) {
        const dik = dist(points[idx[i]], points[idx[k]]);
        const djk = dist(points[idx[j]], points[idx[k]]);
        if (dik > maxDist || djk > maxDist) continue;
        const maxE = Math.max(dij, dik, djk);
        const minE = Math.min(dij, dik, djk);
        if (minE / maxE < 0.18) continue;
        tris.push({ a: idx[i], b: idx[j], c: idx[k] });
      }
    }
  }
  return tris;
}

function dist(a: NormalizedPoint, b: NormalizedPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

// ─── Per-track cache + temporal smoothing ────────────────────────

interface CachedMesh {
  points: NormalizedPoint[];     // smoothed points
  triangles: Triangle[];
  polygon: NormalizedPoint[];    // smoothed face polygon for clipping
  bboxKey: string;
  lastUpdate: number;
}

const meshCache = new Map<string, CachedMesh>();
const SMOOTH_ALPHA = 0.45; // 0 = no update, 1 = no smoothing

function bboxKey(bbox: NormalizedBBox): string {
  return `${bbox.x.toFixed(2)}_${bbox.y.toFixed(2)}_${bbox.w.toFixed(2)}_${bbox.h.toFixed(2)}`;
}

function smoothPts(prev: NormalizedPoint[], next: NormalizedPoint[], a: number): NormalizedPoint[] {
  if (prev.length !== next.length) return next;
  const out: NormalizedPoint[] = new Array(next.length);
  for (let i = 0; i < next.length; i++) {
    out[i] = {
      x: prev[i].x + (next[i].x - prev[i].x) * a,
      y: prev[i].y + (next[i].y - prev[i].y) * a,
    };
  }
  return out;
}

function getCachedMesh(
  trackId: string,
  bbox: NormalizedBBox,
  landmarks: FaceLandmarks
): CachedMesh {
  const key = bboxKey(bbox);
  const cached = meshCache.get(trackId);
  const freshPoly = buildFacePolygon(bbox, landmarks);
  const freshPts = generateDenseLandmarks(bbox, landmarks);

  if (cached && cached.bboxKey === key && cached.points.length === freshPts.length) {
    cached.points = smoothPts(cached.points, freshPts, SMOOTH_ALPHA);
    cached.polygon = smoothPts(cached.polygon, freshPoly, SMOOTH_ALPHA);
    cached.lastUpdate = Date.now();
    return cached;
  }

  // New track or bbox jumped: rebuild but still smooth if we have something.
  const points = cached ? smoothPts(cached.points, freshPts, 0.7) : freshPts;
  const triangles = triangulate(points);
  const mesh: CachedMesh = {
    points,
    triangles,
    polygon: freshPoly,
    bboxKey: key,
    lastUpdate: Date.now(),
  };
  meshCache.set(trackId, mesh);

  if (meshCache.size > 20) {
    const first = meshCache.keys().next().value;
    if (first) meshCache.delete(first);
  }
  return mesh;
}

// ─── Drawing ─────────────────────────────────────────────────────

const MESH_LINE_COLOR = "rgba(138, 43, 226, 0.45)";
const MESH_LINE_WIDTH = 0.8;
const POINT_COLOR = "rgba(255, 165, 0, 0.9)";
const POINT_RADIUS = 2.2;

export function drawFaceMesh(
  ctx: CanvasRenderingContext2D,
  trackId: string,
  bbox: NormalizedBBox,
  landmarks: FaceLandmarks,
  vw: number,
  vh: number,
  mapping: VideoDisplayMapping,
  options: { showMesh: boolean; showLandmarkPoints: boolean }
) {
  // Guard against bogus inputs that would spray points everywhere.
  if (!bbox || bbox.w <= 0 || bbox.h <= 0) return;
  if (!landmarks?.leftEye || !landmarks?.rightEye || !landmarks?.noseTip) return;

  const mesh = getCachedMesh(trackId, bbox, landmarks);
  const poly = mesh.polygon;

  if (options.showMesh && mesh.triangles.length > 0) {
    ctx.strokeStyle = MESH_LINE_COLOR;
    ctx.lineWidth = MESH_LINE_WIDTH;
    ctx.setLineDash([]);
    ctx.beginPath();
    for (const tri of mesh.triangles) {
      const A = mesh.points[tri.a];
      const B = mesh.points[tri.b];
      const C = mesh.points[tri.c];
      // Drop any triangle whose centroid escaped the face polygon (extra safety).
      const ccx = (A.x + B.x + C.x) / 3;
      const ccy = (A.y + B.y + C.y) / 3;
      if (!pointInPolygon({ x: ccx, y: ccy }, poly)) continue;

      const pa = mapNormToCanvas(A.x, A.y, vw, vh, mapping);
      const pb = mapNormToCanvas(B.x, B.y, vw, vh, mapping);
      const pc = mapNormToCanvas(C.x, C.y, vw, vh, mapping);
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.lineTo(pc.x, pc.y);
      ctx.lineTo(pa.x, pa.y);
    }
    ctx.stroke();
  }

  if (options.showLandmarkPoints) {
    ctx.fillStyle = POINT_COLOR;
    for (const pt of mesh.points) {
      if (!pointInPolygon(pt, poly)) continue;
      const cp = mapNormToCanvas(pt.x, pt.y, vw, vh, mapping);
      ctx.beginPath();
      ctx.arc(cp.x, cp.y, POINT_RADIUS, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}
