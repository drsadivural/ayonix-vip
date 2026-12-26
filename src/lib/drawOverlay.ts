/**
 * High-performance canvas overlay renderer for face detection bounding boxes,
 * landmarks, and labels.  All coordinates go through the video→canvas mapper
 * so they align with the displayed video regardless of object-fit or aspect ratio.
 */
import type { DetectedFace, PersonCategory } from "@/types/verification";
import { CATEGORY_COLORS } from "@/types/verification";
import { computeCoverMapping, mapNormToCanvas, type VideoDisplayMapping } from "@/lib/videoCoordMapper";
import { drawFaceMesh } from "@/lib/faceMesh";
import { canvasFont, scaledPx } from "@/lib/typography";

const BBOX_LINE_WIDTH = 2;
const LANDMARK_RADIUS = 3;
// Design sizes in px; drawn at the app's text scale (lib/typography.ts).
const LABEL_PX = 14;
const CATEGORY_PX = 10;
const MONO_PX = 10;
const labelFont = () => canvasFont(LABEL_PX, "700", '"Inter", sans-serif');
const categoryFont = () => canvasFont(CATEGORY_PX, "700", '"Inter", sans-serif');
const monoFont = () => canvasFont(MONO_PX, "500", '"JetBrains Mono", monospace');

export interface OverlayDebugInfo {
  videoWidth: number;
  videoHeight: number;
  containerWidth: number;
  containerHeight: number;
  mirrored: boolean;
  fps: number;
  inferenceMs: number;
}

/**
 * Main draw call — invoked from rAF loop.
 *
 * @param ctx           Canvas 2D context (canvas sized to container CSS px)
 * @param faces         Detected faces with normalised coords (0..1)
 * @param containerW    Container / canvas CSS width
 * @param containerH    Container / canvas CSS height
 * @param videoWidth    Intrinsic video width (video.videoWidth)
 * @param videoHeight   Intrinsic video height (video.videoHeight)
 * @param flashBlacklist Toggle for blacklist flash effect
 * @param rawFaces      Optional un-smoothed faces for debug overlay
 * @param debug         Optional debug info to render
 */
export function drawFaceOverlays(
  ctx: CanvasRenderingContext2D,
  faces: DetectedFace[],
  containerW: number,
  containerH: number,
  videoWidth: number,
  videoHeight: number,
  flashBlacklist: boolean,
  rawFaces?: DetectedFace[],
  debug?: OverlayDebugInfo | null,
  options?: { showLandmarks?: boolean; showBbox?: boolean; showMesh?: boolean; showLandmarkPoints?: boolean; mirrored?: boolean }
) {
  ctx.clearRect(0, 0, containerW, containerH);
  // A mirrored picture (a webcam shown as a mirror) gets its faces mirrored
  // here, not the canvas: a flipped canvas would show names back to front.
  if (options?.mirrored) {
    faces = faces.map(mirrorFace);
    rawFaces = rawFaces?.map(mirrorFace);
  }

  // Nothing to draw if video dimensions unknown
  if (!videoWidth || !videoHeight) return;

  const mapping = computeCoverMapping(videoWidth, videoHeight, containerW, containerH);

  // ─── Debug overlay (raw dots + info) ───
  if (debug) {
    drawDebugInfo(ctx, debug, mapping);
  }
  if (rawFaces) {
    for (const face of rawFaces) {
      if (!face.validation || face.validation.valid) {
        if (debug) drawRawLandmarks(ctx, face, videoWidth, videoHeight, mapping);
        continue;
      }
      drawRejectedFace(ctx, face, videoWidth, videoHeight, mapping);
    }
  }

  const landmarksOn = options?.showLandmarks ?? true;
  const drawOpts = {
    showLandmarks: landmarksOn,
    showBbox: options?.showBbox ?? true,
    // Mesh and dense points only render when master landmarks toggle is on
    showMesh: landmarksOn && (options?.showMesh ?? true),
    showLandmarkPoints: landmarksOn && (options?.showLandmarkPoints ?? true),
  };
  for (const face of faces) {
    // Draw mesh first (behind bbox/labels)
    if (drawOpts.showMesh || drawOpts.showLandmarkPoints) {
      drawFaceMesh(
        ctx, face.bbox, face.landmarks,
        videoWidth, videoHeight, mapping,
        { showMesh: drawOpts.showMesh, showLandmarkPoints: drawOpts.showLandmarkPoints }
      );
    }
    drawSingleFace(ctx, face, videoWidth, videoHeight, mapping, flashBlacklist, drawOpts);
  }
}

/**
 * The face as it appears in the picture flipped left to right: its box and
 * points mirrored, left and right swapped, its turn and tilt reversed.
 */
export function mirrorFace(face: DetectedFace): DetectedFace {
  const pt = <P extends { x: number }>(p: P): P => ({ ...p, x: 1 - p.x });
  const lm = face.landmarks;
  return {
    ...face,
    bbox: { ...face.bbox, x: 1 - face.bbox.x - face.bbox.w },
    landmarks: {
      leftEye: pt(lm.rightEye),
      rightEye: pt(lm.leftEye),
      noseTip: pt(lm.noseTip),
      mouthLeft: pt(lm.mouthRight),
      mouthRight: pt(lm.mouthLeft),
      ...(lm.dense ? { dense: lm.dense.map(pt) } : {}),
    },
    ...(face.pose ? { pose: { ...face.pose, yaw: -face.pose.yaw, roll: -face.pose.roll } } : {}),
  };
}

// ─── Internal helpers ──────────────────────────────────────────

function mapPt(nx: number, ny: number, vw: number, vh: number, m: VideoDisplayMapping) {
  return mapNormToCanvas(nx, ny, vw, vh, m);
}

function drawSingleFace(
  ctx: CanvasRenderingContext2D,
  face: DetectedFace,
  vw: number,
  vh: number,
  m: VideoDisplayMapping,
  flashBlacklist: boolean,
  opts: { showLandmarks: boolean; showBbox: boolean }
) {
  const { bbox, landmarks, recognition } = face;
  const category = recognition?.category ?? "Guest";
  const color = CATEGORY_COLORS[category] || "#999";

  // Map bbox corners
  const topLeft = mapPt(bbox.x, bbox.y, vw, vh, m);
  const bottomRight = mapPt(bbox.x + bbox.w, bbox.y + bbox.h, vw, vh, m);
  const bx = topLeft.x;
  const by = topLeft.y;
  const bw = bottomRight.x - topLeft.x;
  const bh = bottomRight.y - topLeft.y;

  // ─── Blacklist flash effect ───
  if (category === "Blacklist" && flashBlacklist) {
    ctx.save();
    ctx.strokeStyle = "rgba(192,57,43,0.7)";
    ctx.lineWidth = 4;
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(bx - 4, by - 4, bw + 8, bh + 8);
    ctx.restore();
  }

  // ─── Bounding box corners ───
  if (opts.showBbox) {
    ctx.strokeStyle = color;
    ctx.lineWidth = BBOX_LINE_WIDTH;
    ctx.setLineDash([]);
    const cornerLen = Math.min(bw, bh) * 0.2;
    drawCorners(ctx, bx, by, bw, bh, cornerLen);
  }

  // ─── Landmarks ───
  if (opts.showLandmarks) {
    ctx.fillStyle = "rgba(255,255,255,0.9)";
    const pts = [
      landmarks.leftEye,
      landmarks.rightEye,
      landmarks.noseTip,
      landmarks.mouthLeft,
      landmarks.mouthRight,
    ];
    for (const p of pts) {
      const cp = mapPt(p.x, p.y, vw, vh, m);
      ctx.beginPath();
      ctx.arc(cp.x, cp.y, LANDMARK_RADIUS, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // ─── Label ───
  if (recognition) {
    const labelY = by - 8;
    const conf = `${Math.round(recognition.confidence * 100)}%`;
    const name = recognition.name;

    ctx.font = labelFont();
    const nameW = ctx.measureText(name).width;
    ctx.font = categoryFont();
    const catW = ctx.measureText(recognition.category).width;
    const confW = ctx.measureText(conf).width;
    const totalW = nameW + catW + confW + 32;

    // The pill fits the name: 24px tall around 14px text at design size.
    const namePx = scaledPx(LABEL_PX);
    const pillX = bx;
    const pillY = labelY - (namePx + 6);
    ctx.fillStyle = "rgba(0,0,0,0.8)";
    roundRect(ctx, pillX, pillY, totalW, namePx + 10, 4);
    ctx.fill();

    ctx.font = labelFont();
    ctx.fillStyle = "#fff";
    ctx.fillText(name, pillX + 8, labelY - 3);

    ctx.font = categoryFont();
    ctx.fillStyle = color;
    ctx.fillText(recognition.category, pillX + nameW + 16, labelY - 3);

    ctx.fillStyle = "rgba(255,255,255,0.6)";
    ctx.fillText(conf, pillX + nameW + catW + 24, labelY - 3);
  }
}

function drawRawLandmarks(
  ctx: CanvasRenderingContext2D,
  face: DetectedFace,
  vw: number,
  vh: number,
  m: VideoDisplayMapping
) {
  ctx.fillStyle = "rgba(255,100,100,0.6)";
  const pts = [
    face.landmarks.leftEye,
    face.landmarks.rightEye,
    face.landmarks.noseTip,
    face.landmarks.mouthLeft,
    face.landmarks.mouthRight,
  ];
  for (const p of pts) {
    const cp = mapPt(p.x, p.y, vw, vh, m);
    ctx.beginPath();
    ctx.arc(cp.x, cp.y, 2, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawRejectedFace(
  ctx: CanvasRenderingContext2D,
  face: DetectedFace,
  vw: number,
  vh: number,
  m: VideoDisplayMapping,
) {
  if (!face.validation) return;
  const tl = mapPt(face.bbox.x, face.bbox.y, vw, vh, m);
  const br = mapPt(face.bbox.x + face.bbox.w, face.bbox.y + face.bbox.h, vw, vh, m);
  const x = tl.x, y = tl.y, w = br.x - tl.x, h = br.y - tl.y;

  ctx.save();
  ctx.strokeStyle = "rgba(255,80,80,0.8)";
  ctx.lineWidth = 1.5;
  ctx.setLineDash([4, 3]);
  ctx.strokeRect(x, y, w, h);
  ctx.setLineDash([]);

  const reason = face.validation.reason ?? "INVALID";
  const m2 = face.validation.metrics;
  const lines = [
    reason,
    `${Math.round(m2.bboxPxW)}x${Math.round(m2.bboxPxH)} a=${m2.aspect.toFixed(2)}`,
    `yaw=${m2.yaw.toFixed(0)} pitch=${m2.pitch.toFixed(0)} roll=${m2.roll.toFixed(0)}`,
    `blur=${m2.blur.toFixed(0)} br=${m2.brightness.toFixed(0)} c=${m2.contrast.toFixed(0)}`,
  ];
  ctx.font = monoFont();
  ctx.fillStyle = "rgba(0,0,0,0.75)";
  const padX = 4, padY = 3, lh = Math.round(scaledPx(MONO_PX) * 1.2);
  const boxW = Math.max(...lines.map((l) => ctx.measureText(l).width)) + padX * 2;
  const boxH = lines.length * lh + padY * 2;
  ctx.fillRect(x, y - boxH - 2, boxW, boxH);
  ctx.fillStyle = "rgba(255,120,120,0.95)";
  for (let i = 0; i < lines.length; i++) {
    ctx.fillText(lines[i], x + padX, y - boxH + padY + (i + 1) * lh - 3);
  }
  ctx.restore();
}

function drawDebugInfo(
  ctx: CanvasRenderingContext2D,
  info: OverlayDebugInfo,
  mapping: VideoDisplayMapping
) {
  const lines = [
    `Video: ${info.videoWidth}×${info.videoHeight}`,
    `Display: ${info.containerWidth}×${info.containerHeight}`,
    `Scale: ${mapping.scale.toFixed(3)}  Offset: ${mapping.offsetX.toFixed(1)}, ${mapping.offsetY.toFixed(1)}`,
    `object-fit: cover  Mirror: ${info.mirrored ? "ON" : "OFF"}`,
    `FPS: ${info.fps.toFixed(1)}  Inference: ${info.inferenceMs.toFixed(1)}ms`,
  ];

  ctx.save();
  ctx.font = monoFont();
  const lineHeight = Math.round(scaledPx(MONO_PX) * 1.4);
  ctx.fillStyle = "rgba(0,255,120,0.85)";
  ctx.shadowColor = "rgba(0,0,0,0.8)";
  ctx.shadowBlur = 3;
  lines.forEach((line, i) => {
    ctx.fillText(line, 8, 50 + i * lineHeight);
  });
  ctx.restore();
}

// ─── Geometry primitives ──────────────────────────────────────

function drawCorners(
  ctx: CanvasRenderingContext2D,
  x: number, y: number, w: number, h: number, len: number
) {
  ctx.beginPath();
  ctx.moveTo(x, y + len); ctx.lineTo(x, y); ctx.lineTo(x + len, y);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x + w - len, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w, y + len);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x + w, y + h - len); ctx.lineTo(x + w, y + h); ctx.lineTo(x + w - len, y + h);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x + len, y + h); ctx.lineTo(x, y + h); ctx.lineTo(x, y + h - len);
  ctx.stroke();
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number, y: number, w: number, h: number, r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}
