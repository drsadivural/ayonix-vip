/**
 * Browser-side face detection using MediaPipe Tasks Vision (WASM).
 * Provides real-time bounding boxes and landmarks from webcam or video elements.
 *
 * Each pass runs the 478-point face-mesh model, as often as this computer can
 * afford (every camera frame on most; down to four times a second on slow
 * ones), so the 3D landmarks follow the face itself, turns included, rather
 * than being slid along between rare passes. The face detector looks as well
 * twice a second (and whenever the mesh model loses a face) for faces the mesh
 * model does not follow: more than its four, small or far ones, faces turned
 * away. Faces keep their track through brief misses, and one smoothing stage
 * (in the landmark pipeline) steadies them without trailing a moving head.
 *
 * A face's track is its person's (PersonTracker): a person detector looks a
 * few times a second, so a face that comes back on a body followed all along
 * (turned away, looked down, walked behind someone) is that person again,
 * with their name; someone who left and came back is known again by what
 * they wear, and named again once their face is recognised.
 */
import { useRef, useCallback, useEffect, useState } from "react";
import type { FaceDetector, FaceLandmarker, ObjectDetector } from "@mediapipe/tasks-vision";
import type { DetectedFace, NormalizedBBox, FaceLandmarks, FaceValidationResult } from "@/types/verification";
import { FaceTracker } from "@/lib/faceProcessing";
import {
  getOrCreateDetector,
  getOrCreateFaceLandmarker,
  getOrCreateImageDetector,
  getOrCreateImageLandmarker,
  resetDetectorPromise,
  resetLandmarkerPromise,
} from "@/lib/preloader";
import { affordableLevels, detectFacesTiled, landmarksBox, type FaceBox } from "@/lib/tiledFaceDetection";
import { validateFace, applyNMS } from "@/lib/faceValidation";
import { getSettings } from "@/stores/settingsStore";
import { RoiFlowTracker, shiftBBox, shiftLandmarks } from "@/lib/roiOpticalFlow";
import { FaceLandmarkPipeline } from "@/lib/faceLandmarkPipeline";
import {
  LIVE_LEVEL_CHOICES,
  LIVE_LOOK_MS,
  LIVE_MIN_FACE_PX,
  PERSON_EVERY_MS,
  facesMissing,
  facesToHold,
  lookDue,
  passInterval,
  poseFromMatrix,
} from "@/lib/liveFaces";
import { TrackIdentities } from "@/lib/trackIdentities";
import { PersonTracker } from "@/lib/personTracker";
import { lookBelowFace, lookOfBody, personBoxes, snapshotOf, type Snapshot } from "@/lib/personAppearance";

type MPNormalizedLandmark = { x: number; y: number; z?: number };

interface UseMediaPipeFaceDetectionOptions {
  enabled?: boolean;
  sourceType?: "WEB_CAMERA" | "IP_CAMERA";
  selectedDeviceId?: string;
  maxFaces?: number;
  minConfidence?: number;
}

export interface FaceDetectionDiagnostics {
  detectionLoopRunning: boolean;
  lastDetectionTime: number;
  detectionCount: number;
  lastError: string | null;
  sourceType: "WEB_CAMERA" | "IP_CAMERA";
  selectedDeviceId?: string;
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

/** A face the tiled look found (in the frame's pixels), as a detected face. */
function fromFaceBox(f: FaceBox, idx: number, vw: number, vh: number): DetectedFace {
  return toDetectedFace(
    {
      boundingBox: { originX: f.x, originY: f.y, width: f.width, height: f.height },
      keypoints: f.keypoints?.map((k) => ({ x: k.x / vw, y: k.y / vh })),
    },
    idx,
    vw,
    vh,
  );
}

export function useMediaPipeFaceDetection(
  videoRef: React.RefObject<HTMLVideoElement | null>,
  options: UseMediaPipeFaceDetectionOptions = {}
) {
  const { enabled = true, sourceType = "WEB_CAMERA", selectedDeviceId, maxFaces = 10, minConfidence = 0.3 } = options;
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
  const detectorRef = useRef<FaceDetector | null>(null);
  const landmarkerRef = useRef<FaceLandmarker | null>(null);
  /**
   * The look for faces the mesh model does not follow: a still-image detector
   * over the frame and closer views of it, and a still-image face mesh that
   * every face it finds must pass (a box on a wall or between two people is
   * never shown). Loaded in the background; until then the video detector looks.
   */
  const wideDetectorRef = useRef<FaceDetector | null>(null);
  const checkMeshRef = useRef<FaceLandmarker | null>(null);
  const frameRef = useRef<HTMLCanvasElement | null>(null);
  /** What one view of a look costs here (smoothed), which sets how closely a look can look. */
  const msPerViewRef = useRef<number>(0);
  const looksRef = useRef<number>(0);
  const trackerRef = useRef(new FaceTracker());
  const flowRef = useRef(new RoiFlowTracker());
  const pipelineRef = useRef(new FaceLandmarkPipeline());
  const animFrameRef = useRef<number>(0);
  const lastDetectRef = useRef<number>(0);
  const inferenceTimeRef = useRef<number>(0);
  /** What a pass costs on this computer (smoothed), which sets how often passes run. */
  const passMsRef = useRef<number>(0);
  /** When the detector last looked, and how many faces the mesh model followed then. */
  const detectorAtRef = useRef<number>(0);
  const meshCountRef = useRef<number>(0);
  /** Per track: when a pass last found it, and whether the mesh model was following it. */
  const lastSeenRef = useRef(new Map<string, number>());
  const meshTracksRef = useRef(new Set<string>());
  /** Validation (for the debug overlay) is refreshed a few times a second, not on every pass. */
  const validatedAtRef = useRef<number>(0);
  const validationsRef = useRef(new Map<string, FaceValidationResult>());
  /** Each track's name from recognition, held between its answers (see TrackIdentities). */
  const identitiesRef = useRef(new TrackIdentities());
  /** People, not just faces: a face's track is its person's (see PersonTracker). */
  const personDetectorRef = useRef<ObjectDetector | null>(null);
  const personTrackerRef = useRef(new PersonTracker());
  const personAtRef = useRef<number>(0);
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
          // The still-image detector and face check, for small and far-off faces.
          getOrCreateImageDetector(0.3)
            .then((d) => {
              if (!cancelled) wideDetectorRef.current = d;
            })
            .catch((e) => console.warn("[MediaPipe] still-image detector unavailable; small faces are not looked for:", e));
          getOrCreateImageLandmarker()
            .then((m) => {
              if (!cancelled) checkMeshRef.current = m;
            })
            .catch((e) => console.warn("[MediaPipe] face check unavailable; only sure detections are shown:", e));
          // The person detector, in its own chunk; without it, faces are still
          // followed, and people found again by face position and looks.
          import("@/lib/personDetector")
            .then(({ getPersonDetector }) => getPersonDetector("VIDEO"))
            .then((d) => {
              if (!cancelled) personDetectorRef.current = d;
            })
            .catch((e) => console.warn("[MediaPipe] person detector unavailable; following faces without bodies:", e));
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
      const settings = getSettings();
      const limit = Math.min(maxFaces, settings.maxFaces);
      const vw = video.videoWidth;
      const vh = video.videoHeight;

      // The face-mesh model: 478 points and a 3D head pose per face.
      const mesh = landmarkerRef.current?.detectForVideo(video, t0);
      const meshFaces = (mesh?.faceLandmarks ?? []).slice(0, limit).map((lm, i) => {
        const face = denseToDetectedFace(lm, i);
        const pose = poseFromMatrix(mesh?.facialTransformationMatrixes?.[i]);
        return pose ? { ...face, pose } : face;
      });

      // The detector, for faces the mesh model does not follow: small and
      // far-off ones. It looks twice a second, and soon after the mesh model
      // loses a face; in between, the faces it found are held and moved with
      // the picture. It looks at the whole frame and closer views of it, as
      // closely as this computer affords, and every face it finds must pass
      // the face check, so nothing but a face gets a box.
      const meshLost = meshFaces.length < meshCountRef.current;
      meshCountRef.current = meshFaces.length;
      let detectorFaces: DetectedFace[] = [];
      if (lookDue(t0, detectorAtRef.current, meshLost)) {
        detectorAtRef.current = t0;
        const wide = wideDetectorRef.current;
        const frame = wide && vw > 0 && vh > 0 ? (frameRef.current ??= document.createElement("canvas")) : null;
        const fctx = frame?.getContext("2d");
        if (wide && frame && fctx) {
          if (frame.width !== vw || frame.height !== vh) {
            frame.width = vw;
            frame.height = vh;
          }
          fctx.drawImage(video, 0, 0, vw, vh);
          const check = checkMeshRef.current;
          const findFace = check ? (crop: HTMLCanvasElement) => landmarksBox(check.detect(crop).faceLandmarks[0]) : undefined;
          const levels = affordableLevels(vw, vh, msPerViewRef.current, LIVE_LOOK_MS, LIVE_LEVEL_CHOICES);
          const { faces: found, views, ms } = detectFacesTiled(frame, wide, {
            findFace,
            levels,
            confirmAll: true,
            minFace: LIVE_MIN_FACE_PX,
          });
          // The first look warms the models up; its time says nothing.
          if (looksRef.current++ > 0) {
            const perView = ms / Math.max(1, views);
            msPerViewRef.current = msPerViewRef.current ? msPerViewRef.current * 0.7 + perView * 0.3 : perView;
          }
          detectorFaces = found.slice(0, limit).map((f, i) => fromFaceBox(f, i, vw, vh));
        } else {
          // Until the still-image models load: the video detector, its sure faces only.
          const results = detector.detectForVideo(video, t0);
          detectorFaces = (results?.detections || [])
            .filter((d) => (d.categories?.[0]?.score ?? 0) >= 0.7)
            .slice(0, limit)
            .map((d, i) => toDetectedFace(d, i, vw, vh));
        }
      }
      const raw = [...meshFaces, ...facesMissing(detectorFaces, meshFaces)].slice(0, limit);
      lastDetectRef.current = t0;

      // Stable face tracks, by motion-predicted matching...
      const faceKeys = trackerRef.current.update(raw, t0);
      // ...and stable people: a face's track is its person's. The person
      // detector looks a few times a second; looks (what people wear) are
      // read from a small copy of the frame, when it looks and for faces
      // new to the tracker.
      const people = personTrackerRef.current;
      let snap: Snapshot | null = null;
      const personDetector = personDetectorRef.current;
      if (personDetector && t0 - personAtRef.current >= PERSON_EVERY_MS) {
        personAtRef.current = t0;
        try {
          const boxes = personBoxes(personDetector.detectForVideo(video, t0), vw, vh);
          snap = snapshotOf(video, vw, vh);
          people.bodies(boxes.map((box) => ({ box, look: snap ? lookOfBody(snap, box) : null })), t0);
        } catch (e) {
          console.warn("[MediaPipe] person detection failed:", e);
        }
      }
      if (!snap && faceKeys.some((k) => !people.has(k))) snap = snapshotOf(video, vw, vh);
      const links = people.faces(
        raw.map((f, i) => ({ key: faceKeys[i], box: f.bbox, look: snap ? lookBelowFace(snap, f.bbox) : null })),
        t0,
      );
      const meshTracks = meshTracksRef.current;
      for (let i = 0; i < raw.length; i++) {
        const id = links[i].personId;
        raw[i].trackId = id;
        if (links[i].kind !== "same") {
          // Back after a while, maybe elsewhere: its smoothing starts afresh.
          pipelineRef.current.forget(id);
          // Found again only by looks: the name waits for the face.
          if (links[i].kind === "look") identitiesRef.current.suspend(id);
        }
        lastSeenRef.current.set(id, t0);
        if (i < meshFaces.length) meshTracks.add(id);
        else meshTracks.delete(id);
      }

      // ─── Strict validation pipeline ───
      // Metadata for the debug overlay (and the gate in strict mode). Its
      // crop sampling costs a read-back per face, so outside strict mode it is
      // refreshed five times a second and reused by track in between.
      const validateNow = settings.strictValidation || t0 - validatedAtRef.current >= 200;
      if (validateNow) {
        validatedAtRef.current = t0;
        validationsRef.current.clear();
      }
      const annotated: DetectedFace[] = raw.map((f) => {
        const validation = validateNow ? validateFace(f, video, vw, vh, settings) : validationsRef.current.get(f.trackId);
        if (validateNow) validationsRef.current.set(f.trackId, validation!);
        return validation ? { ...f, validation } : f;
      });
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
      // Stage 3:   head pose (the mesh model's own, else from the anchors)
      // Stage 4+5: dense mesh adopted ONLY after N consecutive valid frames,
      //            then hard-clamped to the convex hull of the canonical face oval
      // Stage 6:   per-landmark One-Euro temporal smoothing (the only smoothing)
      const piped: DetectedFace[] = [];
      for (const f of kept) {
        const out = pipelineRef.current.process(f, t0);
        if (out) piped.push(out);
      }

      // Faces this pass missed but that were here a moment ago stay, moved
      // with the picture: a mesh face through a quick turn, a detector-only
      // face until the detector looks again.
      const held = facesToHold(facesRef.current, piped, lastSeenRef.current, meshTracks, t0);
      let shown = piped;
      if (held.length > 0) {
        const deltas = flowRef.current.track(video);
        shown = piped.concat(
          held.slice(0, Math.max(0, limit - piped.length)).map((f) => {
            const d = deltas.get(f.trackId);
            if (!d || (d.dx === 0 && d.dy === 0)) return f;
            return { ...f, bbox: shiftBBox(f.bbox, d.dx, d.dy), landmarks: shiftLandmarks(f.landmarks, d.dx, d.dy) };
          }),
        );
      }

      // Forget tracks that are gone for good.
      const alive = new Set(shown.map((f) => f.trackId));
      for (const [id, seen] of lastSeenRef.current) {
        if (!alive.has(id) && t0 - seen > 2000) {
          lastSeenRef.current.delete(id);
          meshTracks.delete(id);
        }
      }
      // People in sight by their body keep their name while their face is away.
      const followed = new Set(lastSeenRef.current.keys());
      for (const id of people.inSight(t0)) followed.add(id);
      pipelineRef.current.prune(followed);
      identitiesRef.current.retain(followed);

      // Each face carries its track's name from recognition, pass to pass.
      facesRef.current = shown.map((f) => {
        const recognition = identitiesRef.current.get(f.trackId);
        return recognition === f.recognition ? f : { ...f, recognition };
      });
      // Re-seed optical-flow templates from this pass's faces so frames
      // between passes (on slower computers) and held faces follow the picture.
      flowRef.current.seed(video, facesRef.current);
      statsRef.current.lastDetectionTime = Date.now();
      statsRef.current.detectionCount += shown.length;
      statsRef.current.lastError = null;
      setError(null);

      const passMs = performance.now() - t0;
      inferenceTimeRef.current = passMs;
      passMsRef.current = passMsRef.current > 0 ? passMsRef.current * 0.8 + passMs * 0.2 : passMs;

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
      d.keptTotal += shown.length;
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
  }, [videoRef, maxFaces]);

  useEffect(() => {
    if (!ready || !enabled) return;

    let lastTime = 0;

    const loop = (time: number) => {
      // A few ms early is fine: on a 60 Hz display a 33 ms pass then lands on
      // every second animation frame rather than every third.
      const interval = passInterval(passMsRef.current);
      if (time - lastTime >= interval - 4) {
        lastTime = time;
        runFaceDetectionOnce();
      } else if (interval > 50) {
        // On a computer that cannot pass every frame, refine current faces
        // between passes via NCC optical-flow translation so overlays follow
        // head motion smoothly.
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
          }
        }
      }
      animFrameRef.current = requestAnimationFrame(loop);
    };

    setDiagnostics((d) => ({ ...d, detectionLoopRunning: true, sourceType, selectedDeviceId }));
    animFrameRef.current = requestAnimationFrame(loop);
    const stability = stabilityRef.current;
    const lastSeen = lastSeenRef.current;
    const meshTracks = meshTracksRef.current;
    const validations = validationsRef.current;
    const identities = identitiesRef.current;
    const people = personTrackerRef.current;
    return () => {
      cancelAnimationFrame(animFrameRef.current);
      facesRef.current = [];
      rawFacesRef.current = [];
      stability.clear();
      lastSeen.clear();
      meshTracks.clear();
      validations.clear();
      identities.clear();
      people.clear();
      personAtRef.current = 0;
      meshCountRef.current = 0;
      passMsRef.current = 0;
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
    identities: identitiesRef.current,
    ready,
    error,
    inferenceTimeRef,
    fpsRef: fpsCounterRef,
    diagnostics,
    runFaceDetectionOnce,
  };
}
