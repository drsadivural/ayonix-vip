/**
 * Browser-side face detection using MediaPipe Face Detection (WASM).
 * Provides real-time bounding boxes and landmarks from webcam or video elements.
 */
import { useRef, useCallback, useEffect, useState } from "react";
import type { DetectedFace, NormalizedBBox, FaceLandmarks } from "@/types/verification";

// MediaPipe CDN
const MEDIAPIPE_CDN = "https://cdn.jsdelivr.net/npm/@mediapipe/face_detection";
const MEDIAPIPE_UTILS = "https://cdn.jsdelivr.net/npm/@mediapipe/camera_utils";

interface MediaPipeDetection {
  boundingBox: {
    xCenter: number;
    yCenter: number;
    width: number;
    height: number;
  };
  landmarks: Array<{ x: number; y: number; z?: number }>;
}

interface UseMediaPipeFaceDetectionOptions {
  enabled?: boolean;
  maxFaces?: number;
  minConfidence?: number;
}

let faceDetectionModule: any = null;
let cameraUtilsModule: any = null;
let loadingPromise: Promise<void> | null = null;

async function loadMediaPipe() {
  if (faceDetectionModule && cameraUtilsModule) return;
  if (loadingPromise) return loadingPromise;

  loadingPromise = (async () => {
    // Load scripts dynamically
    const loadScript = (src: string) =>
      new Promise<void>((resolve, reject) => {
        if (document.querySelector(`script[src="${src}"]`)) {
          resolve();
          return;
        }
        const s = document.createElement("script");
        s.src = src;
        s.crossOrigin = "anonymous";
        s.onload = () => resolve();
        s.onerror = reject;
        document.head.appendChild(s);
      });

    await loadScript(`${MEDIAPIPE_CDN}/face_detection.js`);
    await loadScript(`${MEDIAPIPE_UTILS}/camera_utils.js`);

    faceDetectionModule = (window as any).FaceDetection;
    cameraUtilsModule = (window as any).Camera;
  })();

  return loadingPromise;
}

function mediaPipeToDetectedFace(det: MediaPipeDetection, idx: number): DetectedFace {
  const bb = det.boundingBox;
  const bbox: NormalizedBBox = {
    x: bb.xCenter - bb.width / 2,
    y: bb.yCenter - bb.height / 2,
    w: bb.width,
    h: bb.height,
  };

  // MediaPipe face detection returns 6 landmarks:
  // 0: right eye, 1: left eye, 2: nose tip, 3: mouth center, 4: right ear, 5: left ear
  const lm = det.landmarks || [];
  const landmarks: FaceLandmarks = {
    rightEye: lm[0] ? { x: lm[0].x, y: lm[0].y } : { x: bbox.x + bbox.w * 0.3, y: bbox.y + bbox.h * 0.35 },
    leftEye: lm[1] ? { x: lm[1].x, y: lm[1].y } : { x: bbox.x + bbox.w * 0.7, y: bbox.y + bbox.h * 0.35 },
    noseTip: lm[2] ? { x: lm[2].x, y: lm[2].y } : { x: bbox.x + bbox.w * 0.5, y: bbox.y + bbox.h * 0.55 },
    mouthLeft: lm[3] ? { x: lm[3].x - 0.02, y: lm[3].y } : { x: bbox.x + bbox.w * 0.35, y: bbox.y + bbox.h * 0.75 },
    mouthRight: lm[3] ? { x: lm[3].x + 0.02, y: lm[3].y } : { x: bbox.x + bbox.w * 0.65, y: bbox.y + bbox.h * 0.75 },
  };

  return {
    trackId: `mp_${idx}_${Math.round(bbox.x * 100)}_${Math.round(bbox.y * 100)}`,
    bbox,
    landmarks,
    quality: 0.85,
    recognition: null, // Recognition happens server-side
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
  const detectorRef = useRef<any>(null);
  const animFrameRef = useRef<number>(0);

  // Initialize MediaPipe
  useEffect(() => {
    if (!enabled) return;

    let cancelled = false;

    (async () => {
      try {
        await loadMediaPipe();
        if (cancelled) return;

        if (!faceDetectionModule) {
          setError("MediaPipe Face Detection not available");
          return;
        }

        const detector = new faceDetectionModule.FaceDetection({
          locateFile: (file: string) => `${MEDIAPIPE_CDN}/${file}`,
        });

        detector.setOptions({
          model: "short",
          minDetectionConfidence: minConfidence,
        });

        detector.onResults((results: any) => {
          if (!results.detections) {
            facesRef.current = [];
            return;
          }
          facesRef.current = results.detections
            .slice(0, maxFaces)
            .map((d: MediaPipeDetection, i: number) => mediaPipeToDetectedFace(d, i));
        });

        await detector.initialize();
        detectorRef.current = detector;
        if (!cancelled) setReady(true);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "Failed to load MediaPipe");
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [enabled, maxFaces, minConfidence]);

  // Process frames
  const processFrame = useCallback(async () => {
    const video = videoRef.current;
    const detector = detectorRef.current;
    if (!video || !detector || video.readyState < 2) return;

    try {
      await detector.send({ image: video });
    } catch {
      // Silently handle frame processing errors
    }
  }, [videoRef]);

  // Animation loop for continuous detection
  useEffect(() => {
    if (!ready || !enabled) return;

    let lastTime = 0;
    const targetInterval = 1000 / 15; // 15 FPS for detection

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
