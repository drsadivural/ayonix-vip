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
  const top = bbox.y;
  const bot = bbox.y + bbox.h;
  const left = bbox.x;
  const right = bbox.x + bbox.w;

  const le = landmarks.leftEye;
  const re = landmarks.rightEye;
  const nose = landmarks.noseTip;
  const ml = landmarks.mouthLeft;
  const mr = landmarks.mouthRight;
  const mouthCx = (ml.x + mr.x) / 2;
  const mouthCy = (ml.y + mr.y) / 2;

  // ─── Face contour / jawline (21 points) ───
  // Full oval from left temple → jaw → chin → jaw → right temple
  const contourPts: NormalizedPoint[] = [];
  for (let i = 0; i <= 20; i++) {
    const t = i / 20; // 0=left temple, 0.5=chin, 1=right temple
    // Parametric face oval: wider at temples/cheeks, narrow at chin
    const angle = Math.PI * 0.5 + t * Math.PI; // 90° → 270° (bottom half of ellipse = jaw)
    const faceW = bbox.w * 0.50;
    const faceH = bbox.h * 0.48;
    // Shift center down since jaw is lower half of face
    const contourCy = top + bbox.h * 0.45;
    const px = cx - Math.cos(angle) * faceW;
    const py = contourCy + Math.sin(angle) * faceH;
    contourPts.push({ x: px, y: py });
  }
  pts.push(...contourPts);

  // ─── Forehead contour (11 points) ───
  // Arc across top of face connecting temples
  for (let i = 0; i <= 10; i++) {
    const t = i / 10;
    const foreheadW = bbox.w * 0.46;
    const px = cx - foreheadW + t * foreheadW * 2;
    // Slight arch
    const archHeight = Math.sin(t * Math.PI) * bbox.h * 0.06;
    const py = top + bbox.h * 0.04 + archHeight;
    pts.push({ x: px, y: py });
  }

  // ─── Second forehead row (9 points) ───
  for (let i = 0; i <= 8; i++) {
    const t = i / 8;
    const w = bbox.w * 0.42;
    pts.push({
      x: cx - w + t * w * 2,
      y: top + bbox.h * 0.14 + Math.sin(t * Math.PI) * bbox.h * 0.03,
    });
  }

  // ─── Left eyebrow (5 points) ───
  const lebCx = le.x;
  const lebCy = le.y - bbox.h * 0.055;
  for (let i = 0; i < 5; i++) {
    const t = (i - 2) / 2;
    pts.push({
      x: lebCx + t * bbox.w * 0.10,
      y: lebCy - Math.cos(t * Math.PI * 0.5) * bbox.h * 0.015,
    });
  }

  // ─── Right eyebrow (5 points) ───
  const rebCx = re.x;
  const rebCy = re.y - bbox.h * 0.055;
  for (let i = 0; i < 5; i++) {
    const t = (i - 2) / 2;
    pts.push({
      x: rebCx + t * bbox.w * 0.10,
      y: rebCy - Math.cos(t * Math.PI * 0.5) * bbox.h * 0.015,
    });
  }

  // ─── Left eye (6 points) ───
  for (let i = 0; i < 6; i++) {
    const angle = (i / 6) * Math.PI * 2;
    pts.push({
      x: le.x + Math.cos(angle) * bbox.w * 0.055,
      y: le.y + Math.sin(angle) * bbox.h * 0.028,
    });
  }

  // ─── Right eye (6 points) ───
  for (let i = 0; i < 6; i++) {
    const angle = (i / 6) * Math.PI * 2;
    pts.push({
      x: re.x + Math.cos(angle) * bbox.w * 0.055,
      y: re.y + Math.sin(angle) * bbox.h * 0.028,
    });
  }

  // ─── Nose bridge (6 points) ───
  // Bridge runs from between eyes down to nose tip
  const bridgeTopY = (le.y + re.y) / 2;
  for (let i = 0; i < 6; i++) {
    const t = i / 5;
    // Slight S-curve for natural bridge shape
    const xOff = Math.sin(t * Math.PI) * bbox.w * 0.008;
    pts.push({
      x: cx + xOff + (nose.x - cx) * t * 0.3,
      y: bridgeTopY + (nose.y - bridgeTopY) * t,
    });
  }

  // ─── Nose wings / base (9 points) ───
  const noseW = bbox.w * 0.11;
  // Bottom arc of nose
  for (let i = 0; i < 9; i++) {
    const t = (i - 4) / 4; // -1 to 1
    const arc = Math.sqrt(1 - t * t); // semicircle
    pts.push({
      x: nose.x + t * noseW,
      y: nose.y + (1 - arc) * bbox.h * 0.025 + bbox.h * 0.008,
    });
  }

  // ─── Nose sides (6 points) ── along nose ridge edges
  for (let i = 0; i < 3; i++) {
    const t = i / 2; // 0, 0.5, 1
    const ny = bridgeTopY + bbox.h * 0.08 + t * (nose.y - bridgeTopY - bbox.h * 0.08);
    const spread = 0.02 + t * 0.04; // widens toward tip
    pts.push({ x: nose.x - bbox.w * spread, y: ny });
    pts.push({ x: nose.x + bbox.w * spread, y: ny });
  }

  // ─── Outer lips (14 points) ───
  // Half-width and half-height derived from actual mouth corner positions
  const lipHalfW = Math.abs(mr.x - ml.x) * 0.50;
  const lipH = bbox.h * 0.032;
  // Upper lip contour (Cupid's bow shape)
  for (let i = 0; i <= 6; i++) {
    const t = i / 6; // 0=left, 1=right
    const x = ml.x + (mr.x - ml.x) * t;
    // Cupid's bow: dip at center, peaks at 1/3 and 2/3
    const bow = -Math.sin(t * Math.PI) * lipH * 0.6
                + Math.sin(t * Math.PI * 2) * lipH * 0.2;
    pts.push({ x, y: mouthCy + bow });
  }
  // Lower lip contour
  for (let i = 0; i <= 6; i++) {
    const t = i / 6;
    const x = ml.x + (mr.x - ml.x) * t;
    const curve = Math.sin(t * Math.PI) * lipH * 0.8;
    pts.push({ x, y: mouthCy + curve });
  }

  // ─── Inner lips (8 points) ───
  const innerW = lipHalfW * 0.6;
  const innerH = lipH * 0.35;
  for (let i = 0; i < 8; i++) {
    const angle = (i / 8) * Math.PI * 2;
    pts.push({
      x: mouthCx + Math.cos(angle) * innerW,
      y: mouthCy + Math.sin(angle) * innerH,
    });
  }

  // ─── Mouth corners + anchor points ───
  pts.push({ x: ml.x, y: ml.y });
  pts.push({ x: mr.x, y: mr.y });
  pts.push({ x: mouthCx, y: mouthCy - lipH * 0.5 });
  pts.push({ x: mouthCx, y: mouthCy + lipH * 0.7 });

  // ─── Cheek fill rows (12 points) ───
  for (let row = 0; row < 3; row++) {
    const ry = le.y + bbox.h * 0.08 + row * bbox.h * 0.09;
    const rowW = bbox.w * (0.42 - row * 0.03);
    for (let col = 0; col < 4; col++) {
      const t = col / 3;
      pts.push({ x: cx - rowW + t * rowW * 2, y: ry });
    }
  }

  // ─── Under-eye / upper cheek (4 points) ───
  pts.push({ x: le.x, y: le.y + bbox.h * 0.04 });
  pts.push({ x: re.x, y: re.y + bbox.h * 0.04 });
  pts.push({ x: le.x - bbox.w * 0.06, y: le.y + bbox.h * 0.06 });
  pts.push({ x: re.x + bbox.w * 0.06, y: re.y + bbox.h * 0.06 });

  // ─── Chin area (5 points) ───
  const chinY = bot - bbox.h * 0.06;
  pts.push({ x: cx, y: chinY });
  pts.push({ x: cx - bbox.w * 0.06, y: chinY - bbox.h * 0.03 });
  pts.push({ x: cx + bbox.w * 0.06, y: chinY - bbox.h * 0.03 });
  pts.push({ x: cx - bbox.w * 0.12, y: chinY - bbox.h * 0.06 });
  pts.push({ x: cx + bbox.w * 0.12, y: chinY - bbox.h * 0.06 });

  // ─── Temple fill (4 points) ───
  pts.push({ x: left + bbox.w * 0.08, y: le.y - bbox.h * 0.02 });
  pts.push({ x: right - bbox.w * 0.08, y: re.y - bbox.h * 0.02 });
  pts.push({ x: left + bbox.w * 0.06, y: le.y + bbox.h * 0.06 });
  pts.push({ x: right - bbox.w * 0.06, y: re.y + bbox.h * 0.06 });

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
