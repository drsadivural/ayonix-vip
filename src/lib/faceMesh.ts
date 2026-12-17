/**
 * Production-grade facial landmark mesh renderer.
 *
 * The renderer prefers MediaPipe FaceLandmarker dense topology when present and
 * falls back to a constrained 5-point anatomical model only when dense points
 * are unavailable. Every vertex is validated against an adaptive face silhouette
 * and re-clamped after temporal filtering, so no rendered point can escape the
 * face contour.
 */
import { FaceLandmarker } from "@mediapipe/tasks-vision";
import type { NormalizedBBox, FaceLandmarks, NormalizedPoint } from "@/types/verification";
import type { VideoDisplayMapping } from "@/lib/videoCoordMapper";
import { mapNormToCanvas } from "@/lib/videoCoordMapper";

interface MeshEdge { a: number; b: number; }
interface Triangle { a: number; b: number; c: number; }

type Point3 = NormalizedPoint;

// MediaPipe canonical face-oval order. This is the hard silhouette used as the
// segmentation-mask equivalent for rendering constraints.
const FACE_OVAL = [
  10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288,
  397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136,
  172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109,
];

const MIN_STRICT_INSET = 0.965;
const MAX_EDGE_RATIO = 0.22;
const POINT_RADIUS = 1.9;
// The Ayonix logo is itself a face mesh: sky-blue lines (#03A7F6) with
// lighter sky-blue nodes (#5DC2F4). Drawn over live video, so these are fixed
// colours rather than theme tokens; blue also stands off skin tones better
// than the orange this used before.
const MESH_LINE_COLOR = "rgba(3, 167, 246, 0.5)";
const MESH_LINE_WIDTH = 0.75;
const POINT_COLOR = "rgba(93, 194, 244, 0.95)";

function finitePoint(p: NormalizedPoint | undefined): p is NormalizedPoint {
  return !!p && Number.isFinite(p.x) && Number.isFinite(p.y);
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function dist(a: NormalizedPoint, b: NormalizedPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function pointInPolygon(p: NormalizedPoint, poly: NormalizedPoint[]): boolean {
  if (poly.length < 3 || !finitePoint(p)) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if ((a.y > p.y) !== (b.y > p.y)) {
      const xCross = a.x + ((p.y - a.y) * (b.x - a.x)) / ((b.y - a.y) || 1e-9);
      if (p.x < xCross) inside = !inside;
    }
  }
  return inside;
}

function polyCentroid(poly: NormalizedPoint[]): NormalizedPoint {
  if (!poly.length) return { x: 0.5, y: 0.5 };
  let sx = 0;
  let sy = 0;
  for (const p of poly) { sx += p.x; sy += p.y; }
  return { x: sx / poly.length, y: sy / poly.length };
}

function insetPolygon(poly: NormalizedPoint[], amount = MIN_STRICT_INSET): NormalizedPoint[] {
  const c = polyCentroid(poly);
  return poly.map((p) => ({
    x: c.x + (p.x - c.x) * amount,
    y: c.y + (p.y - c.y) * amount,
    z: p.z,
    confidence: p.confidence,
  }));
}

function clampToPolygon(p: Point3, poly: NormalizedPoint[], centroid = polyCentroid(poly)): Point3 {
  const safe = finitePoint(p) ? p : centroid;
  const candidate = { ...safe, x: clamp01(safe.x), y: clamp01(safe.y) };
  if (pointInPolygon(candidate, poly)) return candidate;

  // Binary search along centroid → candidate, then pull inward so the result is
  // strictly inside the contour instead of resting on the edge.
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 18; i++) {
    const t = (lo + hi) / 2;
    const q = {
      x: centroid.x + (candidate.x - centroid.x) * t,
      y: centroid.y + (candidate.y - centroid.y) * t,
    };
    if (pointInPolygon(q, poly)) lo = t;
    else hi = t;
  }
  const t = lo * 0.985;
  return {
    x: centroid.x + (candidate.x - centroid.x) * t,
    y: centroid.y + (candidate.y - centroid.y) * t,
    z: candidate.z,
    confidence: Math.min(candidate.confidence ?? 1, 0.55),
  };
}

function convexHull(points: NormalizedPoint[]): NormalizedPoint[] {
  const pts = points
    .filter(finitePoint)
    .map((p) => ({ x: p.x, y: p.y, z: p.z, confidence: p.confidence }))
    .sort((a, b) => a.x - b.x || a.y - b.y);
  if (pts.length <= 3) return pts;
  const cross = (o: NormalizedPoint, a: NormalizedPoint, b: NormalizedPoint) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: NormalizedPoint[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: NormalizedPoint[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

function buildFallbackPolygon(bbox: NormalizedBBox, landmarks: FaceLandmarks): NormalizedPoint[] {
  const le = landmarks.leftEye;
  const re = landmarks.rightEye;
  const nose = landmarks.noseTip;
  const ml = landmarks.mouthLeft;
  const mr = landmarks.mouthRight;
  const eyeMid = { x: (le.x + re.x) / 2, y: (le.y + re.y) / 2 };
  const eyeDist = Math.max(0.001, dist(le, re));
  const yaw = Math.max(-0.75, Math.min(0.75, (nose.x - eyeMid.x) / (eyeDist * 0.55)));
  const mouthY = (ml.y + mr.y) / 2;
  const chinY = Math.min(bbox.y + bbox.h * 0.96, mouthY + Math.max(eyeDist * 0.62, (mouthY - nose.y) * 1.25));
  const browY = Math.max(bbox.y + bbox.h * 0.08, eyeMid.y - Math.max(eyeDist * 0.55, (nose.y - eyeMid.y) * 1.15));
  const cx = eyeMid.x + yaw * bbox.w * 0.06;
  const halfW = Math.max(eyeDist * 0.88, bbox.w * 0.34);
  const poly: NormalizedPoint[] = [];

  // Anatomical silhouette, clockwise: forehead → cheek → jaw → chin → jaw → cheek.
  const samples = [
    [-0.10, -1.00], [0.38, -0.92], [0.72, -0.66], [0.92, -0.24], [0.86, 0.22], [0.62, 0.58], [0.34, 0.86], [0.00, 1.00],
    [-0.34, 0.86], [-0.62, 0.58], [-0.86, 0.22], [-0.92, -0.24], [-0.72, -0.66], [-0.38, -0.92],
  ];
  const cy = (browY + chinY) / 2;
  const halfH = Math.max(0.001, (chinY - browY) / 2);
  for (const [sx, sy] of samples) {
    const profileTaper = sx > 0 ? 1 - yaw * 0.12 : 1 + yaw * 0.12;
    poly.push({ x: cx + sx * halfW * profileTaper, y: cy + sy * halfH });
  }
  return insetPolygon(poly, 0.955);
}

function buildFacePolygon(bbox: NormalizedBBox, landmarks: FaceLandmarks): NormalizedPoint[] {
  const dense = landmarks.dense?.filter(finitePoint) ?? [];
  if (dense.length >= 100) {
    const oval = FACE_OVAL.map((i) => dense[i]).filter(finitePoint);
    const silhouette = oval.length >= 24 ? oval : convexHull(dense);
    if (silhouette.length >= 12) return insetPolygon(silhouette, MIN_STRICT_INSET);
  }
  return buildFallbackPolygon(bbox, landmarks);
}

function estimatePose(landmarks: FaceLandmarks) {
  const le = landmarks.leftEye;
  const re = landmarks.rightEye;
  const nose = landmarks.noseTip;
  const ml = landmarks.mouthLeft;
  const mr = landmarks.mouthRight;
  const eyeMid = { x: (le.x + re.x) / 2, y: (le.y + re.y) / 2 };
  const mouthMid = { x: (ml.x + mr.x) / 2, y: (ml.y + mr.y) / 2 };
  const eyeDist = Math.max(0.001, dist(le, re));
  const roll = Math.atan2(re.y - le.y, re.x - le.x);
  const yaw = Math.max(-0.9, Math.min(0.9, (nose.x - eyeMid.x) / (eyeDist * 0.52)));
  const pitch = Math.max(-0.9, Math.min(0.9, ((nose.y - eyeMid.y) / Math.max(0.001, mouthMid.y - eyeMid.y)) - 0.48));
  return { roll, yaw, pitch, eyeDist, eyeMid, mouthMid };
}

function rotate2D(x: number, y: number, a: number) {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return { x: x * c - y * s, y: x * s + y * c };
}

function projectCanonicalPoint(
  u: number,
  v: number,
  z: number,
  bbox: NormalizedBBox,
  landmarks: FaceLandmarks,
): Point3 {
  const pose = estimatePose(landmarks);
  const focal = 1.35;
  const depth = Math.max(0.62, focal + z * 0.34 + pose.pitch * 0.08);
  const yawScale = Math.cos(pose.yaw * 0.82);
  const pitchScale = Math.cos(pose.pitch * 0.55);
  const rr = rotate2D(u * bbox.w * 0.46 * yawScale, v * bbox.h * 0.50 * pitchScale, pose.roll);
  return {
    x: pose.eyeMid.x + rr.x / depth + pose.yaw * z * bbox.w * 0.08,
    y: pose.eyeMid.y + bbox.h * 0.22 + rr.y / depth - pose.pitch * z * bbox.h * 0.07,
    z,
    confidence: 0.72,
  };
}

function generateFallbackLandmarks(bbox: NormalizedBBox, landmarks: FaceLandmarks): Point3[] {
  const pts: Point3[] = [];
  const addRing = (count: number, yBias = 0) => {
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2;
      const lower = Math.sin(a) > 0 ? 1.0 : 0.72;
      pts.push(projectCanonicalPoint(Math.cos(a), Math.sin(a) * lower + yBias, -0.05, bbox, landmarks));
    }
  };
  addRing(36);
  for (const eye of [landmarks.leftEye, landmarks.rightEye]) {
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      pts.push({ x: eye.x + Math.cos(a) * bbox.w * 0.048, y: eye.y + Math.sin(a) * bbox.h * 0.02, z: 0.08, confidence: 0.8 });
    }
  }
  for (let i = 0; i < 12; i++) {
    const t = i / 11;
    pts.push({
      x: landmarks.leftEye.x * (1 - t) * 0.5 + landmarks.rightEye.x * t * 0.5 + landmarks.noseTip.x * 0.5,
      y: ((landmarks.leftEye.y + landmarks.rightEye.y) / 2) * (1 - t) + landmarks.noseTip.y * t,
      z: 0.16,
      confidence: 0.78,
    });
  }
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    const cx = (landmarks.mouthLeft.x + landmarks.mouthRight.x) / 2;
    const cy = (landmarks.mouthLeft.y + landmarks.mouthRight.y) / 2;
    pts.push({ x: cx + Math.cos(a) * bbox.w * 0.13, y: cy + Math.sin(a) * bbox.h * 0.035, z: 0.06, confidence: 0.78 });
  }
  for (let row = 0; row < 7; row++) {
    for (let col = 0; col < 9; col++) {
      const u = (col - 4) / 4;
      const v = (row - 2.6) / 4.2;
      pts.push(projectCanonicalPoint(u * (1 - Math.abs(v) * 0.18), v, 0.12 - Math.abs(u) * 0.05, bbox, landmarks));
    }
  }
  return pts;
}

function depthConstrained(points: Point3[], edges: MeshEdge[]): Point3[] {
  const zVals = points.map((p) => p.z).filter((z): z is number => Number.isFinite(z));
  if (zVals.length < 20) return points;
  const sorted = [...zVals].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const dev = zVals.map((z) => Math.abs(z - median)).sort((a, b) => a - b);
  const mad = Math.max(0.012, dev[Math.floor(dev.length / 2)] || 0.012);
  const adjacency = new Map<number, number[]>();
  for (const e of edges) {
    adjacency.set(e.a, [...(adjacency.get(e.a) ?? []), e.b]);
    adjacency.set(e.b, [...(adjacency.get(e.b) ?? []), e.a]);
  }
  return points.map((p, idx) => {
    if (!Number.isFinite(p.z) || Math.abs((p.z ?? median) - median) <= mad * 4.5) return p;
    const neighbors = (adjacency.get(idx) ?? []).map((i) => points[i]).filter(finitePoint);
    if (!neighbors.length) return { ...p, z: median, confidence: Math.min(p.confidence ?? 1, 0.45) };
    const avg = neighbors.reduce((acc, n) => ({ x: acc.x + n.x, y: acc.y + n.y }), { x: 0, y: 0 });
    return {
      ...p,
      x: avg.x / neighbors.length,
      y: avg.y / neighbors.length,
      z: median + Math.sign((p.z ?? median) - median) * mad * 2,
      confidence: Math.min(p.confidence ?? 1, 0.4),
    };
  });
}

function canonicalEdges(pointCount: number): MeshEdge[] {
  const out: MeshEdge[] = [];
  const seen = new Set<string>();
  const push = (a: number, b: number) => {
    if (a < 0 || b < 0 || a >= pointCount || b >= pointCount || a === b) return;
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    if (!seen.has(key)) { seen.add(key); out.push({ a, b }); }
  };
  const staticSets = [
    FaceLandmarker.FACE_LANDMARKS_TESSELATION,
    FaceLandmarker.FACE_LANDMARKS_FACE_OVAL,
    FaceLandmarker.FACE_LANDMARKS_LEFT_EYE,
    FaceLandmarker.FACE_LANDMARKS_RIGHT_EYE,
    FaceLandmarker.FACE_LANDMARKS_LEFT_EYEBROW,
    FaceLandmarker.FACE_LANDMARKS_RIGHT_EYEBROW,
    FaceLandmarker.FACE_LANDMARKS_LIPS,
  ] as Array<Array<{ start: number; end: number }> | undefined>;
  for (const set of staticSets) {
    for (const c of set ?? []) push(c.start, c.end);
  }
  return out;
}

function fallbackEdges(points: NormalizedPoint[]): MeshEdge[] {
  const tris = triangulate(points);
  const edges: MeshEdge[] = [];
  const seen = new Set<string>();
  const add = (a: number, b: number) => {
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    if (!seen.has(key)) { seen.add(key); edges.push({ a, b }); }
  };
  for (const t of tris) { add(t.a, t.b); add(t.b, t.c); add(t.c, t.a); }
  return edges;
}

function triangulate(points: NormalizedPoint[]): Triangle[] {
  if (points.length < 3) return [];
  const tris: Triangle[] = [];
  const maxDist = 0.105;
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      const dij = dist(points[i], points[j]);
      if (dij > maxDist) continue;
      for (let k = j + 1; k < points.length; k++) {
        const dik = dist(points[i], points[k]);
        const djk = dist(points[j], points[k]);
        if (dik > maxDist || djk > maxDist) continue;
        const maxE = Math.max(dij, dik, djk);
        const minE = Math.min(dij, dik, djk);
        if (minE / maxE < 0.28) continue;
        tris.push({ a: i, b: j, c: k });
      }
    }
  }
  return tris.slice(0, 900);
}

function sanitizePoints(points: Point3[], polygon: NormalizedPoint[], edges: MeshEdge[]): Point3[] {
  const centroid = polyCentroid(polygon);
  const depthSafe = depthConstrained(points, edges);
  return depthSafe.map((p) => clampToPolygon(p, polygon, centroid));
}

export function generateDenseLandmarks(bbox: NormalizedBBox, landmarks: FaceLandmarks): NormalizedPoint[] {
  const polygon = buildFacePolygon(bbox, landmarks);
  const dense = landmarks.dense?.filter(finitePoint) ?? [];
  const base = dense.length >= 100
    ? dense.map((p) => ({ x: clamp01(p.x), y: clamp01(p.y), z: p.z, confidence: p.confidence ?? 1 }))
    : generateFallbackLandmarks(bbox, landmarks);
  const edges = dense.length >= 100 ? canonicalEdges(base.length) : fallbackEdges(base);
  return sanitizePoints(base, polygon, edges);
}

class OneEuroPointFilter {
  private prev?: Point3;
  private prevDx = 0;
  private prevDy = 0;
  private prevDz = 0;
  private prevTime = 0;

  private alpha(cutoff: number, dt: number): number {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / Math.max(1e-3, dt));
  }

  next(point: Point3, confidence: number, now: number): Point3 {
    if (!this.prev) {
      this.prev = point;
      this.prevTime = now;
      return point;
    }
    const dt = Math.max(1 / 90, Math.min(0.2, (now - this.prevTime) / 1000));
    const dx = (point.x - this.prev.x) / dt;
    const dy = (point.y - this.prev.y) / dt;
    const dz = ((point.z ?? 0) - (this.prev.z ?? 0)) / dt;
    const da = this.alpha(1.0, dt);
    this.prevDx += (dx - this.prevDx) * da;
    this.prevDy += (dy - this.prevDy) * da;
    this.prevDz += (dz - this.prevDz) * da;
    const speed = Math.hypot(this.prevDx, this.prevDy) + Math.abs(this.prevDz) * 0.08;
    const minCutoff = 0.55 + Math.max(0, Math.min(1, confidence)) * 0.8;
    const a = this.alpha(minCutoff + speed * 1.8, dt);
    const out = {
      x: this.prev.x + (point.x - this.prev.x) * a,
      y: this.prev.y + (point.y - this.prev.y) * a,
      z: (this.prev.z ?? 0) + ((point.z ?? 0) - (this.prev.z ?? 0)) * a,
      confidence,
    };
    this.prev = out;
    this.prevTime = now;
    return out;
  }
}

interface CachedMesh {
  points: Point3[];
  edges: MeshEdge[];
  polygon: NormalizedPoint[];
  filters: OneEuroPointFilter[];
  lastUpdate: number;
}

const meshCache = new Map<string, CachedMesh>();

function polygonExtent(poly: NormalizedPoint[]) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of poly) {
    minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
  }
  return { w: Math.max(0.001, maxX - minX), h: Math.max(0.001, maxY - minY) };
}

function smoothPolygon(prev: NormalizedPoint[], next: NormalizedPoint[], a = 0.42): NormalizedPoint[] {
  if (prev.length !== next.length) return next;
  return next.map((p, i) => ({
    x: prev[i].x + (p.x - prev[i].x) * a,
    y: prev[i].y + (p.y - prev[i].y) * a,
    z: p.z,
    confidence: p.confidence,
  }));
}

function getCachedMesh(trackId: string, bbox: NormalizedBBox, landmarks: FaceLandmarks): CachedMesh {
  const now = Date.now();
  const polygon = buildFacePolygon(bbox, landmarks);
  const dense = landmarks.dense?.filter(finitePoint) ?? [];
  const base = dense.length >= 100
    ? dense.map((p) => ({ x: clamp01(p.x), y: clamp01(p.y), z: p.z, confidence: p.confidence ?? 1 }))
    : generateFallbackLandmarks(bbox, landmarks);
  const rawEdges = dense.length >= 100 ? canonicalEdges(base.length) : fallbackEdges(base);
  const cached = meshCache.get(trackId);
  const filters = cached && cached.filters.length === base.length
    ? cached.filters
    : base.map(() => new OneEuroPointFilter());
  const smoothedPolygon = cached ? smoothPolygon(cached.polygon, polygon) : polygon;
  const constrainedBefore = sanitizePoints(base, smoothedPolygon, rawEdges);
  const filtered = constrainedBefore.map((p, i) => filters[i].next(p, p.confidence ?? 1, now));
  const points = sanitizePoints(filtered, smoothedPolygon, rawEdges);
  const mesh: CachedMesh = { points, edges: rawEdges, polygon: smoothedPolygon, filters, lastUpdate: now };
  meshCache.set(trackId, mesh);

  for (const [key, item] of meshCache) {
    if (now - item.lastUpdate > 6_000 || meshCache.size > 32) meshCache.delete(key);
  }
  return mesh;
}

function edgeIsRenderable(a: Point3, b: Point3, polygon: NormalizedPoint[], maxEdge: number): boolean {
  if (!pointInPolygon(a, polygon) || !pointInPolygon(b, polygon)) return false;
  if (dist(a, b) > maxEdge) return false;
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  return pointInPolygon(mid, polygon);
}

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
  if (!bbox || bbox.w <= 0 || bbox.h <= 0) return;
  if (!finitePoint(landmarks?.leftEye) || !finitePoint(landmarks?.rightEye) || !finitePoint(landmarks?.noseTip)) return;

  const mesh = getCachedMesh(trackId, bbox, landmarks);
  const extent = polygonExtent(mesh.polygon);
  const maxEdge = Math.max(extent.w, extent.h) * MAX_EDGE_RATIO;

  if (options.showMesh && mesh.edges.length > 0) {
    ctx.strokeStyle = MESH_LINE_COLOR;
    ctx.lineWidth = MESH_LINE_WIDTH;
    ctx.setLineDash([]);
    ctx.beginPath();
    for (const edge of mesh.edges) {
      const A = mesh.points[edge.a];
      const B = mesh.points[edge.b];
      if (!A || !B || !edgeIsRenderable(A, B, mesh.polygon, maxEdge)) continue;
      const pa = mapNormToCanvas(A.x, A.y, vw, vh, mapping);
      const pb = mapNormToCanvas(B.x, B.y, vw, vh, mapping);
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
    }
    ctx.stroke();
  }

  if (options.showLandmarkPoints) {
    ctx.fillStyle = POINT_COLOR;
    for (const pt of mesh.points) {
      if (!pointInPolygon(pt, mesh.polygon)) continue;
      const cp = mapNormToCanvas(pt.x, pt.y, vw, vh, mapping);
      const r = POINT_RADIUS * Math.max(0.55, Math.min(1, pt.confidence ?? 1));
      ctx.beginPath();
      ctx.arc(cp.x, cp.y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}
