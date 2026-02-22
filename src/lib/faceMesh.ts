/**
 * Dense facial landmark mesh generator and renderer.
 * Generates ~106 interpolated landmark points from basic face detection data
 * and draws a Delaunay-style triangulated mesh overlay.
 */
import type { NormalizedBBox, FaceLandmarks, NormalizedPoint } from "@/types/verification";
import type { VideoDisplayMapping } from "@/lib/videoCoordMapper";
import { mapNormToCanvas } from "@/lib/videoCoordMapper";

// ─── Dense Landmark Generation ───────────────────────────────────

/**
 * Generate ~106 facial landmark points by interpolating from the bounding box
 * and 5 basic keypoints. Creates a realistic face-shaped point cloud.
 */
export function generateDenseLandmarks(
  bbox: NormalizedBBox,
  landmarks: FaceLandmarks
): NormalizedPoint[] {
  const pts: NormalizedPoint[] = [];
  const cx = bbox.x + bbox.w / 2;
  const cy = bbox.y + bbox.h / 2;

  // ─── Jawline (17 points) ───
  for (let i = 0; i <= 16; i++) {
    const t = i / 16;
    const angle = Math.PI * 0.15 + t * Math.PI * 0.7;
    const rx = bbox.w * 0.48;
    const ry = bbox.h * 0.50;
    pts.push({
      x: cx + Math.cos(angle) * rx * (t < 0.5 ? -1 : 1) * (1 - Math.abs(t - 0.5) * 0.15),
      y: cy + Math.sin(angle) * ry * 0.95 + bbox.h * 0.05,
    });
  }

  // ─── Left eyebrow (5 points) ───
  const leb = landmarks.leftEye;
  for (let i = 0; i < 5; i++) {
    const t = i / 4;
    pts.push({
      x: leb.x - bbox.w * 0.08 + t * bbox.w * 0.16,
      y: leb.y - bbox.h * 0.06 - Math.sin(t * Math.PI) * bbox.h * 0.02,
    });
  }

  // ─── Right eyebrow (5 points) ───
  const reb = landmarks.rightEye;
  for (let i = 0; i < 5; i++) {
    const t = i / 4;
    pts.push({
      x: reb.x - bbox.w * 0.08 + t * bbox.w * 0.16,
      y: reb.y - bbox.h * 0.06 - Math.sin(t * Math.PI) * bbox.h * 0.02,
    });
  }

  // ─── Left eye (6 points) ───
  for (let i = 0; i < 6; i++) {
    const angle = (i / 6) * Math.PI * 2;
    pts.push({
      x: leb.x + Math.cos(angle) * bbox.w * 0.05,
      y: leb.y + Math.sin(angle) * bbox.h * 0.025,
    });
  }

  // ─── Right eye (6 points) ───
  for (let i = 0; i < 6; i++) {
    const angle = (i / 6) * Math.PI * 2;
    pts.push({
      x: reb.x + Math.cos(angle) * bbox.w * 0.05,
      y: reb.y + Math.sin(angle) * bbox.h * 0.025,
    });
  }

  // ─── Nose bridge (4 points) ───
  const nose = landmarks.noseTip;
  const noseBridgeTop = { x: cx, y: (leb.y + reb.y) / 2 + bbox.h * 0.02 };
  for (let i = 0; i < 4; i++) {
    const t = i / 3;
    pts.push({
      x: noseBridgeTop.x + (nose.x - noseBridgeTop.x) * t,
      y: noseBridgeTop.y + (nose.y - noseBridgeTop.y) * t,
    });
  }

  // ─── Nose base (5 points) ───
  for (let i = 0; i < 5; i++) {
    const t = (i - 2) / 2;
    pts.push({
      x: nose.x + t * bbox.w * 0.07,
      y: nose.y + Math.abs(t) * bbox.h * 0.015,
    });
  }

  // ─── Outer lips (12 points) ───
  const ml = landmarks.mouthLeft;
  const mr = landmarks.mouthRight;
  const mouthCx = (ml.x + mr.x) / 2;
  const mouthCy = (ml.y + mr.y) / 2;
  const mouthW = Math.abs(mr.x - ml.x) * 0.55;
  const mouthH = bbox.h * 0.04;
  for (let i = 0; i < 12; i++) {
    const angle = (i / 12) * Math.PI * 2;
    pts.push({
      x: mouthCx + Math.cos(angle) * mouthW,
      y: mouthCy + Math.sin(angle) * mouthH,
    });
  }

  // ─── Inner lips (8 points) ───
  for (let i = 0; i < 8; i++) {
    const angle = (i / 8) * Math.PI * 2;
    pts.push({
      x: mouthCx + Math.cos(angle) * mouthW * 0.6,
      y: mouthCy + Math.sin(angle) * mouthH * 0.5,
    });
  }

  // ─── Forehead fill (10 points) ───
  for (let i = 0; i < 10; i++) {
    const t = i / 9;
    const angle = Math.PI * 0.2 + t * Math.PI * 0.6;
    pts.push({
      x: cx + Math.cos(angle) * bbox.w * 0.38 * (t < 0.5 ? -1 : 1) * (1 - Math.abs(t - 0.5) * 0.3),
      y: bbox.y + bbox.h * 0.08 + Math.sin(t * Math.PI) * bbox.h * 0.04,
    });
  }

  // ─── Cheek fill (8 points) ───
  for (let i = 0; i < 4; i++) {
    const t = (i + 1) / 5;
    // Left cheek
    pts.push({
      x: cx - bbox.w * 0.25 - bbox.w * 0.1 * t,
      y: cy + bbox.h * 0.05 + t * bbox.h * 0.12,
    });
    // Right cheek
    pts.push({
      x: cx + bbox.w * 0.25 + bbox.w * 0.1 * t,
      y: cy + bbox.h * 0.05 + t * bbox.h * 0.12,
    });
  }

  // ─── Mid-face grid fill (12 points) ───
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 4; col++) {
      const t = col / 3;
      const r = (row + 1) / 4;
      pts.push({
        x: cx - bbox.w * 0.2 + t * bbox.w * 0.4,
        y: cy - bbox.h * 0.1 + r * bbox.h * 0.25,
      });
    }
  }

  // ─── Chin area (3 points) ───
  pts.push({ x: cx, y: bbox.y + bbox.h * 0.92 });
  pts.push({ x: cx - bbox.w * 0.08, y: bbox.y + bbox.h * 0.88 });
  pts.push({ x: cx + bbox.w * 0.08, y: bbox.y + bbox.h * 0.88 });

  return pts;
}

// ─── Delaunay Triangulation (simple sweep) ───────────────────────

interface Triangle {
  a: number;
  b: number;
  c: number;
}

/**
 * Simple Delaunay-like triangulation using sorted point sweep.
 * Not a true Delaunay but produces a visually convincing facial mesh.
 */
export function triangulate(points: NormalizedPoint[]): Triangle[] {
  if (points.length < 3) return [];

  const n = points.length;
  const indices = Array.from({ length: n }, (_, i) => i);
  indices.sort((a, b) => points[a].x - points[b].x || points[a].y - points[b].y);

  const triangles: Triangle[] = [];
  const maxDist = 0.15; // max edge length (normalized) to avoid long edges

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const dij = dist(points[indices[i]], points[indices[j]]);
      if (dij > maxDist) continue;

      for (let k = j + 1; k < n; k++) {
        const dik = dist(points[indices[i]], points[indices[k]]);
        const djk = dist(points[indices[j]], points[indices[k]]);
        if (dik > maxDist || djk > maxDist) continue;

        // Skip very thin triangles
        const maxEdge = Math.max(dij, dik, djk);
        const minEdge = Math.min(dij, dik, djk);
        if (minEdge / maxEdge < 0.15) continue;

        triangles.push({ a: indices[i], b: indices[j], c: indices[k] });
      }
    }
  }

  return triangles;
}

function dist(a: NormalizedPoint, b: NormalizedPoint): number {
  return Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2);
}

// ─── Mesh Cache ──────────────────────────────────────────────────

interface CachedMesh {
  points: NormalizedPoint[];
  triangles: Triangle[];
  bboxKey: string;
}

const meshCache = new Map<string, CachedMesh>();

function bboxKey(bbox: NormalizedBBox): string {
  return `${bbox.x.toFixed(2)}_${bbox.y.toFixed(2)}_${bbox.w.toFixed(2)}_${bbox.h.toFixed(2)}`;
}

function getCachedMesh(
  trackId: string,
  bbox: NormalizedBBox,
  landmarks: FaceLandmarks
): CachedMesh {
  const key = bboxKey(bbox);
  const cached = meshCache.get(trackId);
  // Reuse triangulation if bbox hasn't moved much
  if (cached && cached.bboxKey === key) {
    return cached;
  }

  const points = generateDenseLandmarks(bbox, landmarks);
  const triangles = triangulate(points);
  const mesh: CachedMesh = { points, triangles, bboxKey: key };
  meshCache.set(trackId, mesh);

  // Limit cache size
  if (meshCache.size > 20) {
    const first = meshCache.keys().next().value;
    if (first) meshCache.delete(first);
  }

  return mesh;
}

// ─── Drawing ─────────────────────────────────────────────────────

const MESH_LINE_COLOR = "rgba(138, 43, 226, 0.45)"; // purple
const MESH_LINE_WIDTH = 0.8;
const POINT_COLOR = "rgba(255, 165, 0, 0.9)"; // orange
const POINT_RADIUS = 2.5;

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
  const mesh = getCachedMesh(trackId, bbox, landmarks);

  // ─── Draw mesh triangles ───
  if (options.showMesh && mesh.triangles.length > 0) {
    ctx.strokeStyle = MESH_LINE_COLOR;
    ctx.lineWidth = MESH_LINE_WIDTH;
    ctx.setLineDash([]);

    ctx.beginPath();
    for (const tri of mesh.triangles) {
      const pa = mapNormToCanvas(mesh.points[tri.a].x, mesh.points[tri.a].y, vw, vh, mapping);
      const pb = mapNormToCanvas(mesh.points[tri.b].x, mesh.points[tri.b].y, vw, vh, mapping);
      const pc = mapNormToCanvas(mesh.points[tri.c].x, mesh.points[tri.c].y, vw, vh, mapping);

      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.lineTo(pc.x, pc.y);
      ctx.lineTo(pa.x, pa.y);
    }
    ctx.stroke();
  }

  // ─── Draw landmark points ───
  if (options.showLandmarkPoints) {
    ctx.fillStyle = POINT_COLOR;
    for (const pt of mesh.points) {
      const cp = mapNormToCanvas(pt.x, pt.y, vw, vh, mapping);
      ctx.beginPath();
      ctx.arc(cp.x, cp.y, POINT_RADIUS, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}
