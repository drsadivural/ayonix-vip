/**
 * The faces found in a video, drawn over it while it plays: a box around each
 * face and, above it, what recognition said (the person and how sure, no
 * match, or still recognising). Boxes are in the video's own pixels and are
 * mapped to the player, which shows the whole frame (object-fit: contain).
 */
import type { VideoDisplayMapping } from "@/lib/videoCoordMapper";
import type { Box } from "@/lib/videoFaceTracks";
import { canvasFont, scaledPx } from "@/lib/typography";

export type FaceTone = "pending" | "match" | "nomatch" | "noface" | "error";

export interface OverlayFace {
  box: Box;
  label: string;
  tone: FaceTone;
  /** A recognised person's category colour (Blacklist, VIP, Employee), if any. */
  color?: string;
}

/** On footage, in both themes: the player is always dark. */
export const TONE_COLORS: Record<FaceTone, string> = {
  pending: "#60A5FA",
  match: "#34D399",
  nomatch: "#FBBF24",
  noface: "#9CA3AF",
  error: "#F87171",
};

const LABEL_PX = 12;

/** A face's box on the player, in its CSS pixels. */
export function toPlayer(box: Box, m: VideoDisplayMapping): Box {
  return {
    x: box.x * m.scale + m.offsetX,
    y: box.y * m.scale + m.offsetY,
    width: box.width * m.scale,
    height: box.height * m.scale,
  };
}

function pill(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/**
 * Draw `faces` on a canvas the size of the player (`width` × `height` CSS
 * pixels; the caller has cleared it and set the device-pixel scale).
 */
export function drawVideoFaces(
  ctx: CanvasRenderingContext2D,
  faces: readonly OverlayFace[],
  m: VideoDisplayMapping,
  width: number,
  height: number,
): void {
  const textPx = scaledPx(LABEL_PX);
  const font = canvasFont(LABEL_PX, "600", '"Inter", sans-serif');
  for (const face of faces) {
    const b = toPlayer(face.box, m);
    const color = face.color ?? TONE_COLORS[face.tone];
    ctx.save();
    ctx.lineWidth = 2;
    ctx.strokeStyle = color;
    ctx.setLineDash(face.tone === "noface" || face.tone === "error" ? [5, 4] : []);
    ctx.strokeRect(b.x, b.y, b.width, b.height);
    ctx.setLineDash([]);

    if (face.label) {
      ctx.font = font;
      const w = ctx.measureText(face.label).width + 14;
      const h = textPx + 8;
      // Above the box, or under it when the box is at the top of the frame.
      const y = b.y - h - 3 >= 0 ? b.y - h - 3 : Math.min(height - h, b.y + b.height + 3);
      const x = Math.max(0, Math.min(b.x, width - w));
      ctx.fillStyle = "rgba(0,0,0,0.72)";
      pill(ctx, x, y, w, h, 4);
      ctx.fill();
      ctx.fillStyle = color;
      ctx.fillRect(x, y + 3, 2, h - 6);
      ctx.fillStyle = "#FFFFFF";
      ctx.textBaseline = "middle";
      ctx.fillText(face.label, x + 8, y + h / 2 + 0.5);
    }
    ctx.restore();
  }
}
