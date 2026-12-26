/**
 * Capture frame: the picture a camera tile shows now, saved as a PNG.
 *
 * A tile shows its camera in a <video> (the webcam), an <img> (MJPEG and
 * relayed frames) or a <canvas>; the first one with a picture is drawn as it
 * is, without the face boxes drawn over it.
 */

/** The picture a tile shows, as a canvas, or null when it shows none yet. */
export function frameOf(tile: Element | null): HTMLCanvasElement | null {
  if (!tile) return null;
  const sources: Array<{ el: CanvasImageSource; w: number; h: number }> = [];
  tile.querySelectorAll("video").forEach((v) => {
    if (v.videoWidth > 0 && v.videoHeight > 0) sources.push({ el: v, w: v.videoWidth, h: v.videoHeight });
  });
  tile.querySelectorAll("img").forEach((i) => {
    if (i.complete && i.naturalWidth > 0) sources.push({ el: i, w: i.naturalWidth, h: i.naturalHeight });
  });
  const pick = sources[0];
  if (!pick) return null;
  const c = document.createElement("canvas");
  c.width = pick.w;
  c.height = pick.h;
  const g = c.getContext("2d");
  if (!g) return null;
  try {
    g.drawImage(pick.el, 0, 0, c.width, c.height);
  } catch {
    return null;
  }
  return c;
}

/** A file name for a frame of `camera` at `at`: camera-2026-12-26-18-14-53.png */
export function frameFileName(camera: string, at: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const slug = camera.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "camera";
  return `${slug}-${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())}-${p(at.getHours())}-${p(at.getMinutes())}-${p(at.getSeconds())}.png`;
}

/** Save the tile's picture; false when it has none to save (or the browser refuses it). */
export function captureFrame(tile: Element | null, camera: string, at = new Date()): boolean {
  const c = frameOf(tile);
  if (!c) return false;
  let url: string;
  try {
    url = c.toDataURL("image/png");
  } catch {
    // A picture from another origin without CORS taints the canvas.
    return false;
  }
  const a = document.createElement("a");
  a.href = url;
  a.download = frameFileName(camera, at);
  document.body.appendChild(a);
  a.click();
  a.remove();
  return true;
}
