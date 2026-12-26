/**
 * Face mesh renderer: the face-mesh model's own 478 landmarks, drawn as lines
 * and points over the live video.
 *
 * Only real landmarks are drawn. A face without them (one only the detector
 * found, or one from a camera gateway, which sends five points) shows its box
 * and five points, drawn by the overlay. This used to fill such faces with a
 * mesh made up from those five points, a guess at where a face's features
 * would be, which floated off the face whenever the head turned or tilted.
 *
 * The points arrive smoothed and held inside the face outline by the landmark
 * pipeline. As a last guard here, a line is skipped when either end lies
 * outside the face outline or when it is longer than any line of a face.
 */
import { FaceLandmarker } from "@mediapipe/tasks-vision";
import type { NormalizedBBox, FaceLandmarks, NormalizedPoint } from "@/types/verification";
import type { VideoDisplayMapping } from "@/lib/videoCoordMapper";
import { mapNormToCanvas } from "@/lib/videoCoordMapper";

// MediaPipe canonical face-oval order: the face's outline.
const FACE_OVAL = [
  10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288,
  397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136,
  172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109,
];

/** Fewer points than this is not the face-mesh model's topology. */
export const MIN_MESH_POINTS = 100;
/** Longest line drawn, as a share of the face's larger side. */
const MAX_EDGE_RATIO = 0.22;
/** The outline grown by 3% around its centre, so points on it count as inside. */
const OUTLINE_SLACK = 1.03;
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

function convexHull(points: NormalizedPoint[]): NormalizedPoint[] {
  const pts = points.filter(finitePoint).slice().sort((a, b) => a.x - b.x || a.y - b.y);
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

/** The face's outline from its own mesh, grown a little around its centre. */
function faceOutline(points: NormalizedPoint[]): NormalizedPoint[] {
  const oval = FACE_OVAL.map((i) => points[i]).filter(finitePoint);
  const outline = oval.length >= 24 ? oval : convexHull(points);
  let cx = 0;
  let cy = 0;
  for (const p of outline) { cx += p.x; cy += p.y; }
  cx /= outline.length || 1;
  cy /= outline.length || 1;
  return outline.map((p) => ({ x: cx + (p.x - cx) * OUTLINE_SLACK, y: cy + (p.y - cy) * OUTLINE_SLACK }));
}

let edgeCache: { count: number; edges: Array<[number, number]> } | null = null;

/** The mesh model's lines (tessellation, outline, eyes, brows, lips), each once. */
function meshEdges(count: number): Array<[number, number]> {
  if (edgeCache?.count === count) return edgeCache.edges;
  const edges: Array<[number, number]> = [];
  const seen = new Set<number>();
  const sets = [
    FaceLandmarker.FACE_LANDMARKS_TESSELATION,
    FaceLandmarker.FACE_LANDMARKS_FACE_OVAL,
    FaceLandmarker.FACE_LANDMARKS_LEFT_EYE,
    FaceLandmarker.FACE_LANDMARKS_RIGHT_EYE,
    FaceLandmarker.FACE_LANDMARKS_LEFT_EYEBROW,
    FaceLandmarker.FACE_LANDMARKS_RIGHT_EYEBROW,
    FaceLandmarker.FACE_LANDMARKS_LIPS,
  ] as Array<Array<{ start: number; end: number }> | undefined>;
  for (const set of sets) {
    for (const { start, end } of set ?? []) {
      if (start === end || start < 0 || end < 0 || start >= count || end >= count) continue;
      const key = start < end ? start * count + end : end * count + start;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push([start, end]);
    }
  }
  edgeCache = { count, edges };
  return edges;
}

export interface RenderableMesh {
  points: NormalizedPoint[];
  /** Per point: inside the face outline, so drawn. */
  inside: boolean[];
  /** Lines with both ends inside and no longer than a face allows. */
  edges: Array<[number, number]>;
}

/**
 * What of a face's mesh may be drawn, or null when the face has no mesh
 * (fewer than the mesh model's points): nothing is then made up for it.
 */
export function renderableMesh(landmarks: FaceLandmarks | undefined): RenderableMesh | null {
  const points = landmarks?.dense;
  if (!points || points.length < MIN_MESH_POINTS) return null;
  const outline = faceOutline(points);
  if (outline.length < 3) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of outline) {
    minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
  }
  const maxEdge = Math.max(maxX - minX, maxY - minY) * MAX_EDGE_RATIO;
  const inside = points.map((p) => pointInPolygon(p, outline));
  const edges = meshEdges(points.length).filter(([a, b]) =>
    inside[a] && inside[b] && Math.hypot(points[a].x - points[b].x, points[a].y - points[b].y) <= maxEdge,
  );
  return { points, inside, edges };
}

export function drawFaceMesh(
  ctx: CanvasRenderingContext2D,
  bbox: NormalizedBBox,
  landmarks: FaceLandmarks,
  vw: number,
  vh: number,
  mapping: VideoDisplayMapping,
  options: { showMesh: boolean; showLandmarkPoints: boolean }
) {
  if (!bbox || bbox.w <= 0 || bbox.h <= 0) return;
  const mesh = renderableMesh(landmarks);
  if (!mesh) return;

  if (options.showMesh && mesh.edges.length > 0) {
    ctx.strokeStyle = MESH_LINE_COLOR;
    ctx.lineWidth = MESH_LINE_WIDTH;
    ctx.setLineDash([]);
    ctx.beginPath();
    for (const [a, b] of mesh.edges) {
      const pa = mapNormToCanvas(mesh.points[a].x, mesh.points[a].y, vw, vh, mapping);
      const pb = mapNormToCanvas(mesh.points[b].x, mesh.points[b].y, vw, vh, mapping);
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
    }
    ctx.stroke();
  }

  if (options.showLandmarkPoints) {
    ctx.fillStyle = POINT_COLOR;
    for (let i = 0; i < mesh.points.length; i++) {
      if (!mesh.inside[i]) continue;
      const pt = mesh.points[i];
      const cp = mapNormToCanvas(pt.x, pt.y, vw, vh, mapping);
      const r = POINT_RADIUS * Math.max(0.55, Math.min(1, pt.confidence ?? 1));
      ctx.beginPath();
      ctx.arc(cp.x, cp.y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}
