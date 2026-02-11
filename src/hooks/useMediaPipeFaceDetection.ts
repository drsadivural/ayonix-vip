/**
 * Browser-side face detection using MediaPipe Tasks Vision (WASM).
 * Provides real-time bounding boxes and landmarks from webcam or video elements.
 */
import { useRef, useCallback, useEffect, useState } from "react";
import { FaceDetector, FilesetResolver } from "@mediapipe/tasks-vision";
import type { DetectedFace, NormalizedBBox, FaceLandmarks } from "@/types/verification";

interface UseMediaPipeFaceDetectionOptions {
  enabled?: boolean;
  maxFaces?: number;
  minConfidence?: number;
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

  const kp = det.keypoints || [];
  const landmarks: FaceLandmarks = {
    rightEye:  kp[0] ? { x: kp[0].x, y: kp[0].y } : { x: bbox.x + bbox.w * 0.3, y: bbox.y + bbox.h * 0.35 },
    leftEye:   kp[1] ? { x: kp[1].x, y: kp[1].y } : { x: bbox.x + bbox.w * 0.7, y: bbox.y + bbox.h * 0.35 },
    noseTip:   kp[2] ? { x: kp[2].x, y: kp[2].y } : { x: bbox.x + bbox.w * 0.5, y: bbox.y + bbox.h * 0.55 },
    mouthLeft: kp[3] ? { x: kp[3].x, y: kp[3].y } : { x: bbox.x + bbox.w * 0.35, y: bbox.y + bbox.h * 0.75 },
    mouthRight:kp[3] ? { x: kp[3].x + 0.02, y: kp[3].y } : { x: bbox.x + bbox.w * 0.65, y: bbox.y + bbox.h * 0.75 },
  };

  return {
    trackId: `mp_${idx}_${Math.round(bbox.x * 100)}_${Math.round(bbox.y * 100)}`,
    bbox,
    landmarks,
    quality: 0.85,
    recognition: null,
  };
}

export function useMediaPipeFaceDetection(
  videoRef: React.RefObject<HTMLVideoElement | null>,
  options: UseMediaPipeFaceDetectionOptions = {}
) {
  const { enabled = true, maxFaces = 10, minConfidence = 0.5 } = options;
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const facesRef = useRef<DetectedFace[]>([]);
  const detectorRef = useRef<FaceDetector | null>(null);
  const animFrameRef = useRef<number>(0);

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
      const nowMs = performance.now();
      const results = detector.detectForVideo(video, nowMs);
      facesRef.current = (results.detections || [])
        .slice(0, maxFaces)
        .map((d, i) => toDetectedFace(d as any, i, video.videoWidth, video.videoHeight));
    } catch {
      // silently skip frame errors
    }
  }, [videoRef, maxFaces]);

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

  return { facesRef, ready, error };
}
