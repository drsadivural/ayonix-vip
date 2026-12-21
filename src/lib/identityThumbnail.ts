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
 * resampling.
 *
 * identityShot keeps the same square as a canvas, at up to 480 px: taken
 * when the face is sent to the engine, so the photo an event keeps is of the
 * frame that was matched, and sharp enough to be shown large.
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

/** Where the identity square of a face lies in a frame, in its pixels: the expanded box made square, inside the frame. */
export function identitySquare(
  srcW: number,
  srcH: number,
  bboxNorm: IdentityBBoxNorm,
  options: IdentityThumbnailOptions = {},
): { sx: number; sy: number; ss: number; box: { x: number; y: number; w: number; h: number } } | null {
  if (!srcW || !srcH) return null;
  const box = {
    x: bboxNorm.x * srcW,
    y: bboxNorm.y * srcH,
    w: bboxNorm.w * srcW,
    h: bboxNorm.h * srcH,
  };

  const expanded = expandFaceBox(box, srcW, srcH, options.padX, options.padTop, options.padBottom);
  if (expanded.w <= 4 || expanded.h <= 4) return null;

  // Make the crop square by widening the shorter dimension symmetrically,
  // then keep the square inside the source frame.
  const side = Math.min(Math.max(expanded.w, expanded.h), srcW, srcH);
  const cx = Math.min(Math.max(expanded.x + expanded.w / 2, side / 2), srcW - side / 2);
  const cy = Math.min(Math.max(expanded.y + expanded.h / 2, side / 2), srcH - side / 2);
  return { sx: Math.round(cx - side / 2), sy: Math.round(cy - side / 2), ss: Math.round(side), box };
}

/** The square drawn at `size` px, with high-quality resampling. */
function drawSquare(source: Source, sq: { sx: number; sy: number; ss: number }, size: number): HTMLCanvasElement | null {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  try {
    ctx.drawImage(source, sq.sx, sq.sy, sq.ss, sq.ss, 0, 0, size, size);
  } catch {
    return null;
  }
  return canvas;
}

/** The face's identity square as the frame holds it now, at up to `max` px (never enlarged), as a canvas. */
export function identityShot(source: Source, bboxNorm: IdentityBBoxNorm, max = 480): HTMLCanvasElement | null {
  const { w, h } = getSourceSize(source);
  const sq = identitySquare(w, h, bboxNorm);
  return sq ? drawSquare(source, sq, Math.max(1, Math.min(max, sq.ss))) : null;
}

export function generateIdentityThumbnail(
  source: Source,
  bboxNorm: IdentityBBoxNorm,
  options: IdentityThumbnailOptions = {},
): IdentityThumbnailResult | null {
  const { w: srcW, h: srcH } = getSourceSize(source);
  const sq = identitySquare(srcW, srcH, bboxNorm, options);
  if (!sq) return null;

  const size = options.size ?? 192;
  const canvas = drawSquare(source, sq, size);
  if (!canvas) return null;

  return {
    dataUrl: canvas.toDataURL("image/jpeg", options.quality ?? 0.9),
    meta: {
      thumbnailType: "expanded_face",
      originalBBox: sq.box,
      expandedBBox: { x: sq.sx, y: sq.sy, w: sq.ss, h: sq.ss },
      sourceSize: { width: srcW, height: srcH },
      outputSize: size,
    },
  };
}
