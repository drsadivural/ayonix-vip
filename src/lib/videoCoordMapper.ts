/**
 * Compute the mapping from normalized video coordinates (0..1)
 * to canvas pixel coordinates, accounting for object-fit: cover.
 *
 * With object-fit: cover the browser scales the video to fill the
 * container completely, cropping any overflow.  We replicate that
 * math so overlay coords line up exactly.
 */

export interface VideoDisplayMapping {
  /** Uniform scale applied to the video frame */
  scale: number;
  /** Horizontal offset (negative when cropped on sides) */
  offsetX: number;
  /** Vertical offset (negative when cropped on top/bottom) */
  offsetY: number;
  /** Displayed video width in CSS px */
  displayW: number;
  /** Displayed video height in CSS px */
  displayH: number;
}

/**
 * Compute the cover-fit mapping between intrinsic video size
 * and the container element size.
 */
export function computeCoverMapping(
  videoWidth: number,
  videoHeight: number,
  containerWidth: number,
  containerHeight: number
): VideoDisplayMapping {
  const scaleX = containerWidth / videoWidth;
  const scaleY = containerHeight / videoHeight;
  const scale = Math.max(scaleX, scaleY);

  const displayW = videoWidth * scale;
  const displayH = videoHeight * scale;
  const offsetX = (containerWidth - displayW) / 2;
  const offsetY = (containerHeight - displayH) / 2;

  return { scale, offsetX, offsetY, displayW, displayH };
}

/**
 * The mapping for object-fit: contain — the whole frame shown, scaled down to
 * fit and centred, with bars on the sides or top and bottom.
 */
export function computeContainMapping(
  videoWidth: number,
  videoHeight: number,
  containerWidth: number,
  containerHeight: number
): VideoDisplayMapping {
  const scale = Math.min(containerWidth / videoWidth, containerHeight / videoHeight);
  const displayW = videoWidth * scale;
  const displayH = videoHeight * scale;
  return {
    scale,
    offsetX: (containerWidth - displayW) / 2,
    offsetY: (containerHeight - displayH) / 2,
    displayW,
    displayH,
  };
}

/**
 * Map a normalised coordinate (0..1 in video frame space) to
 * a canvas pixel coordinate that accounts for object-fit: cover.
 */
export function mapNormToCanvas(
  normX: number,
  normY: number,
  videoWidth: number,
  videoHeight: number,
  mapping: VideoDisplayMapping
): { x: number; y: number } {
  return {
    x: normX * videoWidth * mapping.scale + mapping.offsetX,
    y: normY * videoHeight * mapping.scale + mapping.offsetY,
  };
}
