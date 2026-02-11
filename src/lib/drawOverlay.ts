/**
 * High-performance canvas overlay renderer for face detection bounding boxes,
 * landmarks, and labels. Called from rAF loop — no React state involved.
 */
import type { DetectedFace, PersonCategory } from "@/types/verification";
import { CATEGORY_COLORS } from "@/types/verification";

const BBOX_LINE_WIDTH = 2;
const LANDMARK_RADIUS = 3;
const LABEL_FONT = '600 11px "Inter", sans-serif';
const CATEGORY_FONT = '700 9px "Inter", sans-serif';

export function drawFaceOverlays(
  ctx: CanvasRenderingContext2D,
  faces: DetectedFace[],
  width: number,
  height: number,
  flashBlacklist: boolean
) {
  ctx.clearRect(0, 0, width, height);

  for (const face of faces) {
    const { bbox, landmarks, recognition } = face;
    const category = recognition?.category ?? "Guest";
    const color = CATEGORY_COLORS[category] || "#999";

    const bx = bbox.x * width;
    const by = bbox.y * height;
    const bw = bbox.w * width;
    const bh = bbox.h * height;

    // ─── Blacklist flash effect ───
    if (category === "Blacklist" && flashBlacklist) {
      ctx.save();
      ctx.strokeStyle = "rgba(192,57,43,0.7)";
      ctx.lineWidth = 4;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(bx - 4, by - 4, bw + 8, bh + 8);
      ctx.restore();
    }

    // ─── Bounding box ───
    ctx.strokeStyle = color;
    ctx.lineWidth = BBOX_LINE_WIDTH;
    ctx.setLineDash([]);

    // Corner bracket style
    const cornerLen = Math.min(bw, bh) * 0.2;
    drawCorners(ctx, bx, by, bw, bh, cornerLen);

    // ─── Landmarks ───
    ctx.fillStyle = "rgba(255,255,255,0.9)";
    const pts = [
      landmarks.leftEye,
      landmarks.rightEye,
      landmarks.noseTip,
      landmarks.mouthLeft,
      landmarks.mouthRight,
    ];
    for (const p of pts) {
      ctx.beginPath();
      ctx.arc(p.x * width, p.y * height, LANDMARK_RADIUS, 0, Math.PI * 2);
      ctx.fill();
    }

    // ─── Label ───
    if (recognition) {
      const labelY = by - 8;
      const conf = `${Math.round(recognition.confidence * 100)}%`;
      const name = recognition.name;
      
      // Measure
      ctx.font = LABEL_FONT;
      const nameW = ctx.measureText(name).width;
      ctx.font = CATEGORY_FONT;
      const catW = ctx.measureText(recognition.category).width;
      const confW = ctx.measureText(conf).width;
      const totalW = nameW + catW + confW + 28;

      // Background pill
      const pillX = bx;
      const pillY = labelY - 16;
      ctx.fillStyle = "rgba(0,0,0,0.75)";
      roundRect(ctx, pillX, pillY, totalW, 20, 3);
      ctx.fill();

      // Name
      ctx.font = LABEL_FONT;
      ctx.fillStyle = "#e5e5e5";
      ctx.fillText(name, pillX + 6, labelY - 2);

      // Category badge
      ctx.font = CATEGORY_FONT;
      ctx.fillStyle = color;
      ctx.fillText(recognition.category, pillX + nameW + 12, labelY - 2);

      // Confidence
      ctx.fillStyle = "rgba(255,255,255,0.5)";
      ctx.fillText(conf, pillX + nameW + catW + 20, labelY - 2);
    }
  }
}

function drawCorners(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  len: number
) {
  // Top-left
  ctx.beginPath();
  ctx.moveTo(x, y + len);
  ctx.lineTo(x, y);
  ctx.lineTo(x + len, y);
  ctx.stroke();
  // Top-right
  ctx.beginPath();
  ctx.moveTo(x + w - len, y);
  ctx.lineTo(x + w, y);
  ctx.lineTo(x + w, y + len);
  ctx.stroke();
  // Bottom-right
  ctx.beginPath();
  ctx.moveTo(x + w, y + h - len);
  ctx.lineTo(x + w, y + h);
  ctx.lineTo(x + w - len, y + h);
  ctx.stroke();
  // Bottom-left
  ctx.beginPath();
  ctx.moveTo(x + len, y + h);
  ctx.lineTo(x, y + h);
  ctx.lineTo(x, y + h - len);
  ctx.stroke();
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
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
