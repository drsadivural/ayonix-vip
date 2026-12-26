/**
 * The person detector: MediaPipe's object detector (EfficientDet-Lite0, int8,
 * trained on COCO) asked for people only. It finds people from any side, the
 * back included, which a face detector cannot: what PersonTracker follows a
 * person by while their face is turned away or covered.
 *
 * Served by this server with the face models (public/mediapipe/models, see
 * NOTICE.txt there), never from the internet: the console works offline. It
 * runs on the CPU (the int8 model is made for it), a few times a second.
 * Loaded on first use, in its own chunk: pages without a camera never load it.
 */
import { FilesetResolver, ObjectDetector } from "@mediapipe/tasks-vision";

const MP_BASE = `${import.meta.env.BASE_URL ?? "/"}mediapipe`;
const MODEL_URL = `${MP_BASE}/models/efficientdet_lite0.tflite`;

/** A person at least this sure. */
export const PERSON_MIN_SCORE = 0.35;
/** At most this many people per look. */
export const PERSON_MAX = 8;

const promises: Partial<Record<"VIDEO" | "IMAGE", Promise<ObjectDetector>>> = {};

/** The person detector for live video (VIDEO) or single frames (IMAGE), created once. */
export function getPersonDetector(mode: "VIDEO" | "IMAGE" = "VIDEO"): Promise<ObjectDetector> {
  const existing = promises[mode];
  if (existing) return existing;
  const created = FilesetResolver.forVisionTasks(`${MP_BASE}/wasm`)
    .then((vision) =>
      ObjectDetector.createFromOptions(vision, {
        baseOptions: { modelAssetPath: MODEL_URL },
        runningMode: mode,
        categoryAllowlist: ["person"],
        scoreThreshold: PERSON_MIN_SCORE,
        maxResults: PERSON_MAX,
      }),
    )
    .catch((e) => {
      delete promises[mode]; // a later call tries again
      throw e;
    });
  promises[mode] = created;
  return created;
}
