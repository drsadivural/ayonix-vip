/**
 * Measuring a stored photo in the browser: the photo is drawn to a canvas,
 * the console's own face detector finds the faces, and lib/faceQuality says
 * what it sees. Nothing leaves the browser but the finished report.
 */
import { getOrCreateImageDetector } from "@/lib/preloader";
import { facesOf, measurePhoto, toGray, type Detection, type QualityReport } from "@/lib/faceQuality";

/** The longest side the photo is measured at. */
const MAX_SIDE = 1600;

export async function measureStoredPhoto(url: string, template: boolean | null): Promise<QualityReport> {
  const blob = await (await fetch(url)).blob();
  const bitmap = await createImageBitmap(blob);
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("no canvas");
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  const detector = await getOrCreateImageDetector();
  const found = detector.detect(canvas) as { detections?: Detection[] };
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return measurePhoto(toGray(pixels.data, canvas.width, canvas.height), facesOf(found.detections, canvas.width, canvas.height), template, new Date(), scale);
}
