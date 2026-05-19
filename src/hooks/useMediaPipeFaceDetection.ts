/**
 * Browser-side face detection using MediaPipe Tasks Vision (WASM).
 * Provides real-time bounding boxes and landmarks from webcam or video elements.
 * Includes temporal smoothing for stable overlays.
 */
import { useRef, useCallback, useEffect, useState } from "react";
import type { FaceDetector, FaceLandmarker } from "@mediapipe/tasks-vision";
import type { DetectedFace, NormalizedBBox, FaceLandmarks } from "@/types/verification";
import { FaceTracker } from "@/lib/faceProcessing";
import { getOrCreateDetector, getOrCreateFaceLandmarker, resetDetectorPromise, resetLandmarkerPromise } from "@/lib/preloader";
import { validateFace, applyNMS } from "@/lib/faceValidation";
import { getSettings } from "@/stores/settingsStore";
import { RoiFlowTracker, shiftBBox, shiftLandmarks } from "@/lib/roiOpticalFlow";
import { FaceLandmarkPipeline } from "@/lib/faceLandmarkPipeline";

type MPNormalizedLandmark = { x: number; y: number; z?: number };

interface UseMediaPipeFaceDetectionOptions {
  enabled?: boolean;
  sourceType?: "WEB_CAMERA" | "IP_CAMERA";
  selectedDeviceId?: string;
  maxFaces?: number;
  minConfidence?: number;
  smoothingFactor?: number; // 0 = no smoothing, 1 = full lock
}

export interface FaceDetectionDiagnostics {
  detectionLoopRunning: boolean;
  lastDetectionTime: number;
  detectionCount: number;
  lastError: string | null;
  sourceType: "WEB_CAMERA" | "IP_CAMERA";
  selectedDeviceId?: string;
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
  const dense = prev.dense && curr.dense && prev.dense.length === curr.dense.length
    ? curr.dense.map((p, i) => ({
        x: lerp(prev.dense![i].x, p.x, t),
        y: lerp(prev.dense![i].y, p.y, t),
        z: p.z == null || prev.dense![i].z == null ? p.z : lerp(prev.dense![i].z!, p.z, t),
        confidence: p.confidence,
      }))
    : curr.dense;
  return {
    leftEye:   { x: lerp(prev.leftEye.x, curr.leftEye.x, t),     y: lerp(prev.leftEye.y, curr.leftEye.y, t) },
    rightEye:  { x: lerp(prev.rightEye.x, curr.rightEye.x, t),    y: lerp(prev.rightEye.y, curr.rightEye.y, t) },
    noseTip:   { x: lerp(prev.noseTip.x, curr.noseTip.x, t),      y: lerp(prev.noseTip.y, curr.noseTip.y, t) },
    mouthLeft: { x: lerp(prev.mouthLeft.x, curr.mouthLeft.x, t),  y: lerp(prev.mouthLeft.y, curr.mouthLeft.y, t) },
    mouthRight:{ x: lerp(prev.mouthRight.x, curr.mouthRight.x, t),y: lerp(prev.mouthRight.y, curr.mouthRight.y, t) },
    dense,
  };
}

const FACE_OVAL_IDX = [10,338,297,332,284,251,389,356,454,323,361,288,397,365,379,378,400,377,152,148,176,149,150,136,172,58,132,93,234,127,162,21,54,103,67,109];

function averageLandmarks(points: Array<MPNormalizedLandmark | undefined>) {
  const valid = points.filter(Boolean) as MPNormalizedLandmark[];
  const n = Math.max(1, valid.length);
  return {
    x: valid.reduce((s, p) => s + p.x, 0) / n,
    y: valid.reduce((s, p) => s + p.y, 0) / n,
    z: valid.reduce((s, p) => s + (p.z ?? 0), 0) / n,
    confidence: 1,
  };
}

function denseToDetectedFace(denseLm: MPNormalizedLandmark[], idx: number): DetectedFace {
  const dense = denseLm.map((p) => ({ x: p.x, y: p.y, z: p.z, confidence: 1 }));
  const silhouette = FACE_OVAL_IDX.map((i) => dense[i]).filter(Boolean);
  const source = silhouette.length >= 12 ? silhouette : dense;
  const xs = source.map((p) => p.x);
  const ys = source.map((p) => p.y);
  const minX = Math.max(0, Math.min(...xs));
  const minY = Math.max(0, Math.min(...ys));
  const maxX = Math.min(1, Math.max(...xs));
  const maxY = Math.min(1, Math.max(...ys));
  const left = averageLandmarks([denseLm[33], denseLm[133], denseLm[159], denseLm[145]]);
  const right = averageLandmarks([denseLm[362], denseLm[263], denseLm[386], denseLm[374]]);
  const [leftEye, rightEye] = left.x <= right.x ? [left, right] : [right, left];

  return {
    trackId: `mp_mesh_${idx}_${Math.round(minX * 1000)}_${Math.round(minY * 1000)}`,
    bbox: { x: minX, y: minY, w: Math.max(0, maxX - minX), h: Math.max(0, maxY - minY) },
    landmarks: {
      leftEye,
      rightEye,
      noseTip: dense[1] ?? averageLandmarks([denseLm[4], denseLm[5]]),
      mouthLeft: dense[61] ?? averageLandmarks([denseLm[57], denseLm[78]]),
      mouthRight: dense[291] ?? averageLandmarks([denseLm[287], denseLm[308]]),
      dense,
    },
    quality: Math.min(1, Math.max(0.45, (maxX - minX) * (maxY - minY) * 18)),
    recognition: null,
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
  const { enabled = true, sourceType = "WEB_CAMERA", selectedDeviceId, maxFaces = 10, minConfidence = 0.3, smoothingFactor = 0.45 } = options;
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [diagnostics, setDiagnostics] = useState<FaceDetectionDiagnostics>({
    detectionLoopRunning: false,
    lastDetectionTime: 0,
    detectionCount: 0,
    lastError: null,
    sourceType,
    selectedDeviceId,
  });
  const facesRef = useRef<DetectedFace[]>([]);        // smoothed
  const rawFacesRef = useRef<DetectedFace[]>([]);      // ALL raw detections + validation info (for debug overlay)
  const prevFacesRef = useRef<DetectedFace[]>([]);     // previous smoothed frame
  const detectorRef = useRef<FaceDetector | null>(null);
  const landmarkerRef = useRef<FaceLandmarker | null>(null);
  const trackerRef = useRef(new FaceTracker());
  const flowRef = useRef(new RoiFlowTracker());
  const pipelineRef = useRef(new FaceLandmarkPipeline());
  const animFrameRef = useRef<number>(0);
  const lastDetectRef = useRef<number>(0);
  const inferenceTimeRef = useRef<number>(0);
  const fpsCounterRef = useRef({ frames: 0, lastTime: performance.now(), fps: 0 });
  const diagRef = useRef({ lastLog: 0, frames: 0, rawTotal: 0, keptTotal: 0, rejReasons: new Map<string, number>() });
  const runningRef = useRef(false);
  const statsRef = useRef({ lastDetectionTime: 0, detectionCount: 0, lastError: null as string | null });
  // Temporal stability: per-trackId consecutive valid / invalid counters
  const stabilityRef = useRef<Map<string, { validStreak: number; invalidStreak: number; emitted: boolean }>>(new Map());

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout>;

    const init = (attempt = 1) => {
      getOrCreateDetector(minConfidence)
        .then((detector) => {
          if (cancelled) return;
          detectorRef.current = detector;
          getOrCreateFaceLandmarker(Math.max(0.45, minConfidence))
            .then((landmarker) => {
              if (!cancelled) landmarkerRef.current = landmarker;
            })
            .catch((e) => {
              resetLandmarkerPromise();
              console.warn("[MediaPipe] FaceLandmarker unavailable; using detector fallback:", e);
            });
          setReady(true);
          setError(null);
        })
        .catch((e) => {
          if (cancelled) return;
          const msg = e instanceof Error ? e.message : "Failed to load MediaPipe";
          console.warn(`[MediaPipe] Init attempt ${attempt} failed:`, msg);
          if (attempt < 3) {
            // Reset the singleton so next attempt re-creates
            resetDetectorPromise();
            retryTimer = setTimeout(() => init(attempt + 1), 2000 * attempt);
          } else {
            setError(msg);
          }
        });
    };

    init();
    return () => { cancelled = true; clearTimeout(retryTimer); };
  }, [enabled, minConfidence]);

  const runFaceDetectionOnce = useCallback(() => {
    if (runningRef.current) return;
    const video = videoRef.current;
    const detector = detectorRef.current;
    if (!video || !detector || video.readyState < 2) return;

    try {
      runningRef.current = true;
      const t0 = performance.now();
      const denseResults = landmarkerRef.current?.detectForVideo(video, t0);
      const results = denseResults?.faceLandmarks?.length ? null : detector.detectForVideo(video, t0);
      lastDetectRef.current = t0;
      inferenceTimeRef.current = performance.now() - t0;
      const settings = getSettings();

      const raw = denseResults?.faceLandmarks?.length
        ? denseResults.faceLandmarks
            .slice(0, Math.min(maxFaces, settings.maxFaces))
            .map((lm, i) => denseToDetectedFace(lm, i))
        : (results?.detections || [])
            .slice(0, Math.min(maxFaces, settings.maxFaces))
            .map((d, i) => toDetectedFace(d, i, video.videoWidth, video.videoHeight));

      // Assign stable trackIds via IoU tracker
      const trackIds = trackerRef.current.update(raw);
      for (let i = 0; i < raw.length; i++) {
        raw[i].trackId = trackIds[i];
      }

      // ─── Strict validation pipeline ───
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      const annotated: DetectedFace[] = raw.map((f) => ({
        ...f,
        validation: validateFace(f, video, vw, vh, settings),
      }));
      rawFacesRef.current = annotated; // includes rejected items for debug overlay

      // ─── Production gating ───
      // By default (strictValidation=false), emit faces using the same
      // permissive policy as IP camera frames: detector confidence + minimum
      // face size already applied by toDetectedFace + validateFace size check.
      // The full pose/quality/temporal pipeline runs to populate `validation`
      // metadata for the debug overlay, but does NOT gate emission.
      let candidates: DetectedFace[];
      if (settings.strictValidation) {
        const stab = stabilityRef.current;
        const seen = new Set<string>();
        const stableValid: DetectedFace[] = [];
        for (const f of annotated) {
          seen.add(f.trackId);
          const entry = stab.get(f.trackId) ?? { validStreak: 0, invalidStreak: 0, emitted: false };
          if (f.validation?.valid) {
            entry.validStreak += 1;
            entry.invalidStreak = 0;
            if (entry.validStreak >= settings.consecutiveFramesRequired) entry.emitted = true;
          } else {
            entry.invalidStreak += 1;
            entry.validStreak = 0;
            if (entry.invalidStreak >= settings.invalidFramesToDrop) entry.emitted = false;
          }
          stab.set(f.trackId, entry);
          if (entry.emitted && f.validation?.valid) stableValid.push(f);
        }
        for (const id of Array.from(stab.keys())) {
          if (!seen.has(id)) stab.delete(id);
        }
        candidates = stableValid;
      } else {
        // Production webcam mode must behave like the IP/ONVIF live pipeline:
        // the detector output is the source of truth for live boxes, tracking,
        // landmarks/mesh, and recognition. Validation metadata is still kept
        // only for the optional debug overlay, not for gating production draw.
        candidates = annotated;
      }

      // ─── NMS over candidate faces ───
      let kept = applyNMS(candidates, settings.nmsIou);

      // Mark NMS losers in raw debug list
      const keptIds = new Set(kept.map((f) => f.trackId));
      for (const f of annotated) {
        if (f.validation?.valid && !keptIds.has(f.trackId)) {
          f.validation = { ...f.validation, valid: false, reason: "DUPLICATE_FACE" };
        }
      }

      if (settings.strictValidation) {
        const stab = stabilityRef.current;
        for (const f of annotated) {
          const entry = stab.get(f.trackId);
          if (entry && !entry.emitted && f.validation?.valid) {
            f.validation = { ...f.validation, valid: false, reason: "TEMPORAL_VALIDATION_FAILED" };
          }
        }
      }

      // Verification mode: largest valid face only
      if (settings.verificationLargestOnly && kept.length > 1) {
        kept = [kept.reduce((a, b) => (a.bbox.w * a.bbox.h >= b.bbox.w * b.bbox.h ? a : b))];
      }

      // ─── Hierarchical landmark pipeline ───
      // Stage 1+2: validate 5 primary anchors (geometry, symmetry, proportions)
      // Stage 3:   weak-perspective pose estimation from validated anchors
      // Stage 4+5: dense mesh adopted ONLY after N consecutive valid frames,
      //            then hard-clamped to the convex hull of the canonical face oval
      // Stage 6:   per-landmark One-Euro temporal smoothing (sub-pixel, jitter-free)
      const pipelineNow = performance.now();
      const piped: DetectedFace[] = [];
      const aliveIds = new Set<string>();
      for (const f of kept) {
        aliveIds.add(f.trackId);
        const out = pipelineRef.current.process(f, pipelineNow);
        if (out) piped.push(out);
      }
      pipelineRef.current.prune(aliveIds);
      kept = piped;

      // ─── Temporal smoothing on kept faces ───
      const prev = prevFacesRef.current;
      const t = 1 - smoothingFactor;
      const smoothed: DetectedFace[] = kept.map((face) => {
        const match = prev.find((p) => p.trackId === face.trackId);
        if (!match) return face;
        return {
          ...face,
          bbox: smoothBBox(match.bbox, face.bbox, t),
          landmarks: smoothLandmarks(match.landmarks, face.landmarks, t),
        };
      });

      facesRef.current = smoothed;
      prevFacesRef.current = smoothed;
      // Re-seed optical-flow templates from the freshly-detected faces so
      // intermediate frames can refine bbox/landmarks via translation tracking
      // instead of waiting for the next detector pass.
      flowRef.current.seed(video, smoothed);
      statsRef.current.lastDetectionTime = Date.now();
      statsRef.current.detectionCount += smoothed.length;
      statsRef.current.lastError = null;
      setError(null);

      // FPS counter
      const counter = fpsCounterRef.current;
      counter.frames++;
      const elapsed = t0 - counter.lastTime;
      if (elapsed >= 1000) {
        counter.fps = (counter.frames / elapsed) * 1000;
        counter.frames = 0;
        counter.lastTime = t0;
      }

      // ─── Diagnostic logging (every ~3s) ───
      const d = diagRef.current;
      d.frames += 1;
      d.rawTotal += raw.length;
      d.keptTotal += smoothed.length;
      for (const f of annotated) {
        if (!f.validation?.valid && f.validation?.reason) {
          d.rejReasons.set(f.validation.reason, (d.rejReasons.get(f.validation.reason) ?? 0) + 1);
        }
      }
      if (t0 - d.lastLog >= 3000) {
        const top = Array.from(d.rejReasons.entries()).sort((a, b) => b[1] - a[1]).slice(0, 3);
        console.info(
          "[FaceDetect]",
          {
            video: `${video.videoWidth}x${video.videoHeight}`,
            detectFps: Math.round(counter.fps),
            framesSampled: d.frames,
            rawDetections: d.rawTotal,
            emittedFaces: d.keptTotal,
            topRejections: Object.fromEntries(top),
            inferenceMs: Math.round(inferenceTimeRef.current),
          },
        );
        d.lastLog = t0;
        d.frames = 0; d.rawTotal = 0; d.keptTotal = 0; d.rejReasons.clear();
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Face detection failed";
      statsRef.current.lastError = msg;
      setError(msg);
    } finally {
      runningRef.current = false;
    }
  }, [videoRef, maxFaces, smoothingFactor]);

  useEffect(() => {
    if (!ready || !enabled) return;

    let lastTime = 0;
    const targetInterval = 250;

    const loop = (time: number) => {
      if (time - lastTime >= targetInterval) {
        lastTime = time;
        runFaceDetectionOnce();
      } else {
        // Between heavy detection passes, refine current faces via NCC
        // optical-flow translation so overlays follow head motion smoothly.
        const video = videoRef.current;
        if (video && video.readyState >= 2 && facesRef.current.length > 0) {
          const deltas = flowRef.current.track(video);
          if (deltas.size > 0) {
            const updated = facesRef.current.map((f) => {
              const d = deltas.get(f.trackId);
              if (!d || (d.dx === 0 && d.dy === 0)) return f;
              return {
                ...f,
                bbox: shiftBBox(f.bbox, d.dx, d.dy),
                landmarks: shiftLandmarks(f.landmarks, d.dx, d.dy),
              };
            });
            facesRef.current = updated;
            prevFacesRef.current = updated;
          }
        }
      }
      animFrameRef.current = requestAnimationFrame(loop);
    };

    setDiagnostics((d) => ({ ...d, detectionLoopRunning: true, sourceType, selectedDeviceId }));
    animFrameRef.current = requestAnimationFrame(loop);
    const stability = stabilityRef.current;
    return () => {
      cancelAnimationFrame(animFrameRef.current);
      facesRef.current = [];
      rawFacesRef.current = [];
      prevFacesRef.current = [];
      stability.clear();
      flowRef.current.clear();
      pipelineRef.current.clear();
      setDiagnostics((d) => ({ ...d, detectionLoopRunning: false }));
    };
  }, [ready, enabled, runFaceDetectionOnce, sourceType, selectedDeviceId]);

  useEffect(() => {
    if (!enabled) return;
    const iv = setInterval(() => {
      const stats = statsRef.current;
      setDiagnostics({
        detectionLoopRunning: ready && enabled,
        lastDetectionTime: stats.lastDetectionTime,
        detectionCount: stats.detectionCount,
        lastError: stats.lastError,
        sourceType,
        selectedDeviceId,
      });
    }, 500);
    return () => clearInterval(iv);
  }, [ready, enabled, sourceType, selectedDeviceId]);

  return {
    facesRef,
    rawFacesRef,
    ready,
    error,
    inferenceTimeRef,
    fpsRef: fpsCounterRef,
    diagnostics,
    runFaceDetectionOnce,
  };
}
