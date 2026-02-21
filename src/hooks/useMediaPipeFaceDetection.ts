/**
 * Browser-side face detection using MediaPipe Tasks Vision (WASM).
 * Provides real-time bounding boxes and landmarks from webcam or video elements.
 * Includes temporal smoothing for stable overlays.
 */
import { useRef, useCallback, useEffect, useState } from "react";
import { FaceDetector, FilesetResolver } from "@mediapipe/tasks-vision";
import type { DetectedFace, NormalizedBBox, FaceLandmarks } from "@/types/verification";
import { FaceTracker } from "@/lib/faceProcessing";

interface UseMediaPipeFaceDetectionOptions {
  enabled?: boolean;
  maxFaces?: number;
  minConfidence?: number;
  smoothingFactor?: number; // 0 = no smoothing, 1 = full lock
}

let detectorPromise: Promise<FaceDetector> | null = null;

async function getOrCreateDetector(minConfidence: number): Promise<FaceDetector> {
  if (!detectorPromise) {
    detectorPromise = (async () => {
      const vision = await FilesetResolver.forVisionTasks(
        "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/wasm"
      );
      return FaceDetector.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath:
            "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite",
          delegate: "GPU",
        },
        runningMode: "VIDEO",
        minDetectionConfidence: minConfidence,
      });
    })();
  }
  return detectorPromise;
}

// ─── Smoothing helpers ───

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothBBox(prev: NormalizedBBox, curr: NormalizedBBox, t: number): NormalizedBBox {
  return {
    x: lerp(prev.x, curr.x, t),
    y: lerp(prev.y, curr.y, t),
    w: lerp(prev.w, curr.w, t),
    h: lerp(prev.h, curr.h, t),
  };
}

function smoothLandmarks(prev: FaceLandmarks, curr: FaceLandmarks, t: number): FaceLandmarks {
  return {
    leftEye:   { x: lerp(prev.leftEye.x, curr.leftEye.x, t),     y: lerp(prev.leftEye.y, curr.leftEye.y, t) },
    rightEye:  { x: lerp(prev.rightEye.x, curr.rightEye.x, t),    y: lerp(prev.rightEye.y, curr.rightEye.y, t) },
    noseTip:   { x: lerp(prev.noseTip.x, curr.noseTip.x, t),      y: lerp(prev.noseTip.y, curr.noseTip.y, t) },
    mouthLeft: { x: lerp(prev.mouthLeft.x, curr.mouthLeft.x, t),  y: lerp(prev.mouthLeft.y, curr.mouthLeft.y, t) },
    mouthRight:{ x: lerp(prev.mouthRight.x, curr.mouthRight.x, t),y: lerp(prev.mouthRight.y, curr.mouthRight.y, t) },
  };
}

// ─── Convert raw MediaPipe detection → DetectedFace ───

function toDetectedFace(
  det: { boundingBox?: { originX: number; originY: number; width: number; height: number };
         keypoints?: Array<{ x: number; y: number }> },
  idx: number,
  videoW: number,
  videoH: number
): DetectedFace {
  const bb = det.boundingBox!;
  const bbox: NormalizedBBox = {
    x: bb.originX / videoW,
    y: bb.originY / videoH,
    w: bb.width / videoW,
    h: bb.height / videoH,
  };

  // MediaPipe Face Detector keypoints (normalised 0..1):
  // 0=right_eye, 1=left_eye, 2=nose_tip, 3=mouth_center, 4=right_ear, 5=left_ear
  const kp = det.keypoints || [];
  const mouthCenter = kp[3] ? { x: kp[3].x, y: kp[3].y } : { x: bbox.x + bbox.w * 0.5, y: bbox.y + bbox.h * 0.75 };
  // Approximate mouth corners from mouth center using ~8% of bbox width
  const mouthHalfW = bbox.w * 0.08;
  const landmarks: FaceLandmarks = {
    rightEye:  kp[0] ? { x: kp[0].x, y: kp[0].y } : { x: bbox.x + bbox.w * 0.3, y: bbox.y + bbox.h * 0.35 },
    leftEye:   kp[1] ? { x: kp[1].x, y: kp[1].y } : { x: bbox.x + bbox.w * 0.7, y: bbox.y + bbox.h * 0.35 },
    noseTip:   kp[2] ? { x: kp[2].x, y: kp[2].y } : { x: bbox.x + bbox.w * 0.5, y: bbox.y + bbox.h * 0.55 },
    mouthLeft: { x: mouthCenter.x - mouthHalfW, y: mouthCenter.y },
    mouthRight:{ x: mouthCenter.x + mouthHalfW, y: mouthCenter.y },
  };

  // Estimate quality based on bbox size (larger = better) — no pose rejection
  const bboxArea = bbox.w * bbox.h;
  const sizeQuality = Math.min(1.0, bboxArea * 20); // scale up small faces

  return {
    trackId: `mp_${idx}_${Math.round(bbox.x * 100)}_${Math.round(bbox.y * 100)}`,
    bbox,
    landmarks,
    quality: Math.max(0.3, sizeQuality), // minimum 0.3 to avoid rejecting occluded/angled faces
    recognition: null,
  };
}

export function useMediaPipeFaceDetection(
  videoRef: React.RefObject<HTMLVideoElement | null>,
  options: UseMediaPipeFaceDetectionOptions = {}
) {
  const { enabled = true, maxFaces = 10, minConfidence = 0.3, smoothingFactor = 0.45 } = options;
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const facesRef = useRef<DetectedFace[]>([]);        // smoothed
  const rawFacesRef = useRef<DetectedFace[]>([]);      // un-smoothed (for debug)
  const prevFacesRef = useRef<DetectedFace[]>([]);     // previous smoothed frame
  const detectorRef = useRef<FaceDetector | null>(null);
  const trackerRef = useRef(new FaceTracker());
  const animFrameRef = useRef<number>(0);
  const lastDetectRef = useRef<number>(0);
  const inferenceTimeRef = useRef<number>(0);
  const fpsCounterRef = useRef({ frames: 0, lastTime: performance.now(), fps: 0 });

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;

    getOrCreateDetector(minConfidence)
      .then((detector) => {
        if (cancelled) return;
        detectorRef.current = detector;
        setReady(true);
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : "Failed to load MediaPipe");
      });

    return () => { cancelled = true; };
  }, [enabled, minConfidence]);

  const processFrame = useCallback(() => {
    const video = videoRef.current;
    const detector = detectorRef.current;
    if (!video || !detector || video.readyState < 2) return;

    try {
      const t0 = performance.now();
      const results = detector.detectForVideo(video, t0);
      inferenceTimeRef.current = performance.now() - t0;

      const raw = (results.detections || [])
        .slice(0, maxFaces)
        .map((d, i) => toDetectedFace(d as any, i, video.videoWidth, video.videoHeight));

      // Assign stable trackIds via IoU tracker
      const trackIds = trackerRef.current.update(raw);
      for (let i = 0; i < raw.length; i++) {
        raw[i].trackId = trackIds[i];
      }

      rawFacesRef.current = raw;

      // ─── Temporal smoothing ───
      const prev = prevFacesRef.current;
      const t = 1 - smoothingFactor; // higher = snappier

      const smoothed: DetectedFace[] = raw.map((face, i) => {
        const match = prev[i]; // simple index-based matching (works for small N)
        if (!match) return face;
        return {
          ...face,
          bbox: smoothBBox(match.bbox, face.bbox, t),
          landmarks: smoothLandmarks(match.landmarks, face.landmarks, t),
        };
      });

      facesRef.current = smoothed;
      prevFacesRef.current = smoothed;

      // FPS counter
      const counter = fpsCounterRef.current;
      counter.frames++;
      const elapsed = t0 - counter.lastTime;
      if (elapsed >= 1000) {
        counter.fps = (counter.frames / elapsed) * 1000;
        counter.frames = 0;
        counter.lastTime = t0;
      }
    } catch {
      // silently skip frame errors
    }
  }, [videoRef, maxFaces, smoothingFactor]);

  useEffect(() => {
    if (!ready || !enabled) return;

    let lastTime = 0;
    const targetInterval = 1000 / 15;

    const loop = (time: number) => {
      if (time - lastTime >= targetInterval) {
        lastTime = time;
        processFrame();
      }
      animFrameRef.current = requestAnimationFrame(loop);
    };

    animFrameRef.current = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(animFrameRef.current);
  }, [ready, enabled, processFrame]);

  return {
    facesRef,
    rawFacesRef,
    ready,
    error,
    inferenceTimeRef,
    fpsRef: fpsCounterRef,
  };
}
