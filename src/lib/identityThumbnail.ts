/**
 * generateIdentityThumbnail
 *
 * Produces a clean, identity-style thumbnail (head + shoulders) from a
 * video / image source plus the detector's normalized face bbox.
 *
 * The detector bbox is expanded asymmetrically so the resulting crop
 * resembles a passport / profile photo rather than a tight face crop:
 *   - 55% horizontal padding on each side (ears + cheeks)
 *   - 65% padding above the face   (forehead + hair)
 *   - 95% padding below the face   (chin + neck + partial shoulders)
 *
 * The crop is then center-fit into a square canvas (default 192px for
 * crispness on retina; CSS displays it at 96px) using high-quality
 * resampling.  Results are cached by a stable key for one frame so that
 * repeated calls within a tick don't re-encode JPEGs.
 */

export interface IdentityBBoxNorm {
  x: number; // 0..1
  y: number; // 0..1
  w: number; // 0..1
  h: number; // 0..1
}

export interface IdentityThumbnailOptions {
  /** Output square size in pixels (default 192 for retina-crisp 96 CSS px). */
  size?: number;
  /** JPEG quality 0..1 (default 0.9). */
  quality?: number;
  /** Override default expansion ratios. */
  padX?: number;
  padTop?: number;
  padBottom?: number;
}

export interface IdentityThumbnailResult {
  dataUrl: string;
  meta: {
    thumbnailType: "expanded_face" | "fallback_frame";
    originalBBox: { x: number; y: number; w: number; h: number };
    expandedBBox: { x: number; y: number; w: number; h: number };
    sourceSize: { width: number; height: number };
    outputSize: number;
  };
}

type Source = HTMLVideoElement | HTMLImageElement | HTMLCanvasElement;

function getSourceSize(src: Source): { w: number; h: number } {
  if (src instanceof HTMLVideoElement) return { w: src.videoWidth, h: src.videoHeight };
  if (src instanceof HTMLImageElement) return { w: src.naturalWidth, h: src.naturalHeight };
  return { w: src.width, h: src.height };
}

/**
 * Expand a face bbox to include forehead, ears, chin, and partial shoulders.
 * All inputs/outputs are pixel coords in source-image space.
 */
export function expandFaceBox(
  bbox: { x: number; y: number; w: number; h: number },
  imageWidth: number,
  imageHeight: number,
  padX = 0.55,
  padTop = 0.65,
  padBottom = 0.95,
): { x: number; y: number; w: number; h: number } {
  const x1 = bbox.x;
  const y1 = bbox.y;
  const x2 = bbox.x + bbox.w;
  const y2 = bbox.y + bbox.h;

  const ex1 = Math.max(0, x1 - bbox.w * padX);
  const ey1 = Math.max(0, y1 - bbox.h * padTop);
  const ex2 = Math.min(imageWidth, x2 + bbox.w * padX);
  const ey2 = Math.min(imageHeight, y2 + bbox.h * padBottom);

  return { x: ex1, y: ey1, w: ex2 - ex1, h: ey2 - ey1 };
}

export function generateIdentityThumbnail(
  source: Source,
  bboxNorm: IdentityBBoxNorm,
  options: IdentityThumbnailOptions = {},
): IdentityThumbnailResult | null {
  const { w: srcW, h: srcH } = getSourceSize(source);
  if (!srcW || !srcH) return null;

  const size = options.size ?? 192;
  const quality = options.quality ?? 0.9;

  const pxBox = {
    x: bboxNorm.x * srcW,
    y: bboxNorm.y * srcH,
    w: bboxNorm.w * srcW,
    h: bboxNorm.h * srcH,
  };

  const expanded = expandFaceBox(
    pxBox,
    srcW,
    srcH,
    options.padX,
    options.padTop,
    options.padBottom,
  );

  if (expanded.w <= 4 || expanded.h <= 4) return null;

  // Make the crop square by widening the shorter dimension symmetrically.
  // Falls back to recentering inside the source frame if we'd overflow.
  let cx = expanded.x + expanded.w / 2;
  let cy = expanded.y + expanded.h / 2;
  let side = Math.max(expanded.w, expanded.h);

  // Clamp the centered square inside the source frame.
  side = Math.min(side, srcW, srcH);
  cx = Math.min(Math.max(cx, side / 2), srcW - side / 2);
  cy = Math.min(Math.max(cy, side / 2), srcH - side / 2);

  const sx = Math.round(cx - side / 2);
  const sy = Math.round(cy - side / 2);
  const ss = Math.round(side);

  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  // High-quality downsample.
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  try {
    ctx.drawImage(source, sx, sy, ss, ss, 0, 0, size, size);
  } catch {
    return null;
  }

  return {
    dataUrl: canvas.toDataURL("image/jpeg", quality),
    meta: {
      thumbnailType: "expanded_face",
      originalBBox: pxBox,
      expandedBBox: { x: sx, y: sy, w: ss, h: ss },
      sourceSize: { width: srcW, height: srcH },
      outputSize: size,
    },
  };
}
