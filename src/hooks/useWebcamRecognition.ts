/**
 * Live webcam recognition hook.
 * Processes ALL detected faces per tick: crops, aligns, normalizes,
 * extracts embeddings, and identifies against enrolled persons.
 * Unknown events are deduplicated via 10-min TTL cache.
 */
import { useRef, useCallback, useEffect, useState } from "react";
import type { DetectedFace, PersonCategory, LiveDetection } from "@/types/verification";
import { useTenant } from "@/contexts/TenantContext";
import { useSettings } from "@/stores/settingsStore";
import { fetchPersonThumbnailUrl, peekPersonThumbnailUrl } from "@/hooks/usePersonThumbnail";
import { calibratedConfidence, cosineForConfidence, isCalibration, type Calibration } from "@/lib/calibration";
import { generateIdentityThumbnail } from "@/lib/identityThumbnail";
import { supabase } from "@/integrations/supabase/client";
import { getAuthHeadersOrPublic } from "@/lib/apiAuth";
import {
  alignFaceCrop,
  normalizeLighting,
  estimateHeadPose,
  EmbeddingStabilizer,
  UnknownCache,
  type UnknownRecord,
} from "@/lib/faceProcessing";
import { warmupRecognitionPipeline } from "@/lib/preloader";
import { isOfflineMode, API_BASE } from "@/lib/offlineMode";

// FUNC_URL and ANON_KEY used for per-face embedding/identify calls.
// In offline mode, route to the local inference server instead of the cloud edge function.
const FUNC_URL = isOfflineMode
  ? `${API_BASE}/api`
  : `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/verification-api`;
const ANON_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

/** Cached auth headers — refreshed every 30s instead of every tick */
let cachedAuthHeaders: Record<string, string> | null = null;
let headersCacheTime = 0;
const HEADERS_TTL = 30_000; // 30 seconds

async function getAuthHeaders(): Promise<Record<string, string>> {
  const now = Date.now();
  if (cachedAuthHeaders && now - headersCacheTime < HEADERS_TTL) {
    return cachedAuthHeaders;
  }
  const headers = await getAuthHeadersOrPublic();
  cachedAuthHeaders = headers;
  headersCacheTime = now;
  return headers;
}

/** Prime the auth cache at import time so first recognition tick is instant */
getAuthHeaders().catch(() => {});

import { getCachedProvider, getCachedEnrolledCount, preloadEnrolledCount, type InferenceProvider } from "@/lib/preloader";

export type { InferenceProvider };

export interface RecognitionMatch {
  personId: string;
  name: string;
  category: PersonCategory;
  confidence: number;
  tags: string[];
}

export interface WebcamVerificationDiagnostics {
  sourceType: "WEB_CAMERA" | "IP_CAMERA";
  tenantId: string;
  branchId?: string | null;
  cameraId?: string | null;
  enrollmentCount: number;
  detectionCount: number;
  selectedFaceBox?: unknown;
  landmarksCount: number;
  isMirrored: boolean;
  originalFrameSize: { width: number; height: number };
  canvasFrameSize: { width: number; height: number };
  displaySize?: { width: number; height: number } | null;
  cropSize?: string | null;
  alignedFaceSize?: string | null;
  embeddingLength: number;
  embeddingNorm: number;
  embeddingNaNCount: number;
  matcherCandidateCount: number;
  bestMatchName?: string | null;
  bestMatchScore?: number | null;
  threshold: number;
  detectionThreshold?: number;
  recognitionThreshold?: number;
  verificationThreshold?: number;
  modelName?: string;
  finalDecision: string;
  lastVerificationError?: string | null;
}

export interface RecognitionState {
  status: "idle" | "loading_models" | "no_enrolled" | "no_face" | "recognizing" | "matched" | "unknown" | "error" | "disabled";
  currentMatch: RecognitionMatch | null;
  topMatches: RecognitionMatch[];
  threshold: number;
  lastUpdated: number;
  error?: string;
  enrolledCount: number;
  provider: InferenceProvider;
  providerMessage?: string;
  /** How many faces were processed in the last tick */
  facesProcessed: number;
  lastRecognitionResult?: string;
  diagnostics?: WebcamVerificationDiagnostics;
  debugImages?: {
    capturedFrame?: string;
    selectedFaceCrop?: string;
    alignedFaceCrop?: string;
  };
}

interface IdentifyFrameFacePayload {
  bbox?: number[] | null;
  confidence?: number | null;
  landmarks?: number[][] | null;
}

function faceFromIdentifyFramePayload(
  payload: IdentifyFrameFacePayload | undefined,
  fallback: DetectedFace | null,
  frameW: number,
  frameH: number,
  trackId: string,
): DetectedFace {
  const bbox = payload?.bbox;
  const safeW = frameW || 1;
  const safeH = frameH || 1;
  const norm = Array.isArray(bbox) && bbox.length >= 4
    ? {
        x: Math.max(0, Math.min(1, Number(bbox[0]) / safeW)),
        y: Math.max(0, Math.min(1, Number(bbox[1]) / safeH)),
        w: Math.max(0, Math.min(1, (Number(bbox[2]) - Number(bbox[0])) / safeW)),
        h: Math.max(0, Math.min(1, (Number(bbox[3]) - Number(bbox[1])) / safeH)),
      }
    : fallback?.bbox ?? { x: 0, y: 0, w: 0, h: 0 };

  const lm = payload?.landmarks;
  const point = (idx: number, fx: number, fy: number) => {
    const p = Array.isArray(lm?.[idx]) ? lm![idx] : null;
    return p && p.length >= 2
      ? { x: Math.max(0, Math.min(1, Number(p[0]) / safeW)), y: Math.max(0, Math.min(1, Number(p[1]) / safeH)) }
      : { x: norm.x + norm.w * fx, y: norm.y + norm.h * fy };
  };

  return {
    trackId,
    bbox: norm,
    landmarks: fallback?.landmarks ?? {
      leftEye: point(0, 0.3, 0.35),
      rightEye: point(1, 0.7, 0.35),
      noseTip: point(2, 0.5, 0.55),
      mouthLeft: point(3, 0.35, 0.75),
      mouthRight: point(4, 0.65, 0.75),
    },
    quality: Number(payload?.confidence ?? fallback?.quality ?? 0),
    recognition: fallback?.recognition ?? null,
    validation: fallback?.validation,
  };
}

/**
 * Attach a person's enrolment photo to a recognition result once it arrives.
 *
 * The photo decorates the result; it is not part of it. Matches are published
 * the moment identify returns and the photo fills in afterwards — waiting for
 * it first held every match back by a database lookup and an image fetch,
 * about 1.5 s on the first sighting of each person.
 */
function attachEnrolmentPhoto(rec: { personId: string; photoUrl?: string }, tenantId: string): void {
  const cached = peekPersonThumbnailUrl(rec.personId);
  if (cached) {
    rec.photoUrl = cached;
    return;
  }
  void fetchPersonThumbnailUrl(tenantId, rec.personId).then((url) => {
    if (url) rec.photoUrl = url;
  });
}

function tagToCategory(tags: string[] | null): PersonCategory {
  if (!tags || tags.length === 0) return "Guest";
  if (tags.includes("VIP")) return "VIP";
  if (tags.includes("Blacklist")) return "Blacklist";
  if (tags.includes("Employee")) return "Employee";
  return "Guest";
}

/**
 * Crop face from video, apply alignment and light normalization.
 * Returns { raw, processed } data URLs.
 */
function cropAndProcessFace(
  video: HTMLVideoElement,
  face: DetectedFace,
): { raw: string | null; processed: string | null } {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return { raw: null, processed: null };

  // Generous padding so the offline detector re-detects the face with the
  // same proportions as enrolled photos (face occupies ~30–40% of the crop,
  // not ~60%). Tight crops produce a different bbox geometry → the offline
  // pipeline's bbox-derived 5-point alignment yields a different embedding
  // and the gallery never matches, regardless of threshold.
  const pad = 1.5;
  const x = Math.max(0, (face.bbox.x - pad * face.bbox.w)) * vw;
  const y = Math.max(0, (face.bbox.y - pad * face.bbox.h)) * vh;
  const w = Math.min(vw - x, face.bbox.w * (1 + 2 * pad) * vw);
  const h = Math.min(vh - y, face.bbox.h * (1 + 2 * pad) * vh);

  // Preserve aspect ratio when upscaling — otherwise small crops get
  // stretched non-uniformly to 160×160 and the embedding is geometrically
  // distorted vs the gallery.
  const minDim = 320;
  let cw = Math.round(w);
  let ch = Math.round(h);
  if (cw < minDim || ch < minDim) {
    const scale = minDim / Math.min(cw, ch);
    cw = Math.round(cw * scale);
    ch = Math.round(ch * scale);
  }

  const rawCanvas = document.createElement("canvas");
  rawCanvas.width = cw;
  rawCanvas.height = ch;
  const rawCtx = rawCanvas.getContext("2d");
  if (!rawCtx) return { raw: null, processed: null };
  rawCtx.drawImage(video, Math.round(x), Math.round(y), Math.round(w), Math.round(h), 0, 0, cw, ch);

  const rawDataUrl = rawCanvas.toDataURL("image/jpeg", 0.92);

  const lm = face.landmarks;
  const leftEyePx = { x: (lm.leftEye.x * vw - x) * (rawCanvas.width / w), y: (lm.leftEye.y * vh - y) * (rawCanvas.height / h) };
  const rightEyePx = { x: (lm.rightEye.x * vw - x) * (rawCanvas.width / w), y: (lm.rightEye.y * vh - y) * (rawCanvas.height / h) };

  const pose = estimateHeadPose(lm.leftEye, lm.rightEye, lm.noseTip, lm.mouthLeft, lm.mouthRight);
  console.log(`[Recognition] Pose: yaw=${pose.yaw.toFixed(1)}° pitch=${pose.pitch.toFixed(1)}° roll=${pose.roll.toFixed(1)}°`);

  let processedCanvas = alignFaceCrop(rawCanvas, leftEyePx, rightEyePx, 160);
  processedCanvas = normalizeLighting(processedCanvas, 0.8);

  const processedDataUrl = processedCanvas.toDataURL("image/jpeg", 0.92);
  return { raw: rawDataUrl, processed: processedDataUrl };
}

function captureUnmirroredFrame(video: HTMLVideoElement): string | null {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh || video.readyState < 2) return null;

  const canvas = document.createElement("canvas");
  canvas.width = vw;
  canvas.height = vh;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  // The preview is mirrored in CSS only. drawImage(video) captures the real,
  // unmirrored camera frame, which is the correct orientation for ArcFace.
  ctx.drawImage(video, 0, 0, vw, vh);
  return canvas.toDataURL("image/jpeg", 0.9);
}

/** Upload detected face crop to storage, return public URL */
async function uploadDetectedFace(tenantId: string, faceDataUrl: string): Promise<string | null> {
  try {
    const res = await fetch(faceDataUrl);
    const blob = await res.blob();
    const path = `match-captures/${tenantId}/${Date.now()}_${Math.random().toString(36).slice(2, 8)}.jpg`;
    const { error } = await supabase.storage.from("enrollment-images").upload(path, blob, {
      contentType: "image/jpeg",
    });
    if (error) {
      console.warn("[Recognition] Thumbnail upload failed:", error.message);
      return null;
    }
    const { data: signedData, error: signErr } = await supabase.storage
      .from("enrollment-images")
      .createSignedUrl(path, 600); // 10 min TTL
    if (signErr || !signedData?.signedUrl) return null;
    return signedData.signedUrl;
  } catch {
    return null;
  }
}

// Module-level singletons (survive re-renders, reset on page reload)
const embeddingStabilizer = new EmbeddingStabilizer(8);
const unknownCache = new UnknownCache(10 * 60 * 1000, 0.75);

/**
 * Per-person event cooldown to prevent spamming verification_logs.
 * Key: personId or "unknown_<trackId>", Value: timestamp of last persisted event.
 */
const eventCooldowns = new Map<string, number>();
const EVENT_COOLDOWN_MS = 5000; // 5 seconds between events for same person/track

/**
 * How often the recognition loop checks whether a face has appeared.
 *
 * This is deliberately shorter than the recognition interval and is NOT the
 * identify rate: `recognize()` caps productive passes at `intervalMs` itself.
 * A poll that finds no face costs one array-length check, so the only thing a
 * tighter poll changes is how quickly the *first* face reaches the matcher.
 */
export const FACE_POLL_MS = 50;

function canEmitEvent(key: string): boolean {
  const last = eventCooldowns.get(key);
  const now = Date.now();
  if (last && now - last < EVENT_COOLDOWN_MS) return false;
  eventCooldowns.set(key, now);
  return true;
}

/**
 * Drop detections that carry no recognition.
 *
 * Used in offline mode once a match lands: recognition there can resolve a face
 * a frame or two after it was first recorded as unknown, so the pending
 * unrecognised entries are pruned from the detections list.
 *
 * Note what this does *not* do. Unknown faces stay visible in the UI: they are
 * rendered from `unknownRecordsRef`, which this never touches. And
 * `LiveMatchesPanel` already skips entries without a recognition when it
 * aggregates matches (`if (!rec) continue`), so pruning them changes nothing
 * there either. The observable effect is confined to the detections list and
 * its event-rate counter.
 */
export function pruneUnrecognizedDetections(detections: LiveDetection[]): LiveDetection[] {
  return detections.filter((det) => Boolean(det.face.recognition));
}

export function useWebcamRecognition(
  videoRef: React.RefObject<HTMLVideoElement | null>,
  facesRef: React.MutableRefObject<DetectedFace[]>,
  options: { enabled?: boolean; threshold?: number } = {}
) {
  const { settings } = useSettings();
  const enabled = settings.recognitionEnabled && (options.enabled !== false);
  const threshold = settings.matchThreshold;
  const intervalMs = Math.max(100, Math.round(1000 / settings.recognitionFps));
  const { currentTenant } = useTenant();
  // In offline mode the local SQLite gallery and RTSP/IP-camera pipeline use
  // the fixed "default" tenant. Always use it for webcam too; otherwise a
  // restored/cloud tenant id can make the webcam see enrollments=0 while IP
  // cameras continue matching correctly.
  const tenantId = isOfflineMode ? "default" : (currentTenant?.id ?? "");

  const [state, setState] = useState<RecognitionState>(() => {
    // Use preloaded provider + enrolled data for instant start
    const cached = getCachedProvider();
    const enrolledData = getCachedEnrolledCount(tenantId);
    const provider = cached.ready ? cached.provider : "huggingface";
    return {
      status: provider === "disabled" ? "disabled" : "idle",
      currentMatch: null,
      topMatches: [],
      threshold,
      lastUpdated: 0,
      enrolledCount: enrolledData.ready ? enrolledData.count : 0,
      provider,
      providerMessage: cached.ready ? cached.message : undefined,
      facesProcessed: 0,
    };
  });

  // Kick a warmup whenever recognition becomes enabled — handles the case
  // where the user opens Verification after the inference backend has gone
  // cold. Fire-and-forget; subsequent recognition calls land on a hot worker.
  //
  // Verification.tsx also warms on page mount, which is the one that actually
  // hides the cold start: it overlaps model loading with the camera permission
  // prompt and stream negotiation. This one is the backstop for tiles mounted
  // some other way, and for a backend that went cold while the page sat open.
  useEffect(() => {
    if (enabled) warmupRecognitionPipeline(tenantId);
  }, [enabled, tenantId]);

  const busyRef = useRef(false);
  // -Infinity, not 0: the rate gate below compares against performance.now(),
  // and seeding it with 0 means the very first pass is gated whenever the
  // clock is still near zero. Starting "infinitely long ago" says what is
  // meant — no pass has happened yet, so the next one is never too soon.
  const lastCallRef = useRef(-Infinity);
  const detectionsRef = useRef<LiveDetection[]>([]);
  const providerRef = useRef<InferenceProvider>(getCachedProvider().ready ? getCachedProvider().provider : "huggingface");
  const providerMsgRef = useRef<string>(getCachedProvider().message || "");
  const unknownRecordsRef = useRef<UnknownRecord[]>([]);

  // Sync with preloaded cache; if not ready yet, do a quick background fetch
  useEffect(() => {
    if (!tenantId || !enabled) return;

    const cached = getCachedProvider();
    if (cached.ready) {
      providerRef.current = cached.provider;
      providerMsgRef.current = cached.message;
      if (cached.provider === "disabled") {
        setState((s) => ({ ...s, provider: cached.provider, providerMessage: cached.message, status: "disabled" }));
      } else {
        setState((s) => ({ ...s, provider: cached.provider, providerMessage: cached.message }));
      }
    } else {
      // Fallback: fetch if preloader hasn't finished yet
      fetch(`${FUNC_URL}/provider-status`, { headers: { apikey: ANON_KEY } })
        .then((r) => r.json())
        .then((data) => {
          const p = data.provider as InferenceProvider;
          providerRef.current = p;
          providerMsgRef.current = data.message || "";
          if (p === "disabled") {
            setState((s) => ({ ...s, provider: p, providerMessage: data.message, status: "disabled" }));
          } else {
            setState((s) => ({ ...s, provider: p, providerMessage: data.message }));
          }
        })
        .catch(() => {
          providerRef.current = "disabled";
          setState((s) => ({ ...s, provider: "disabled", status: "disabled" }));
        });
    }

    const enrolledData = getCachedEnrolledCount(tenantId);
    if (enrolledData.ready) {
      setState((s) => ({
        ...s,
        enrolledCount: enrolledData.count,
        status: s.provider === "disabled" ? "disabled" : enrolledData.count === 0 ? "no_enrolled" : s.status === "idle" ? "idle" : s.status,
      }));
    } else {
      preloadEnrolledCount(tenantId).then(() => {
        const data = getCachedEnrolledCount(tenantId);
        setState((s) => ({
          ...s,
          enrolledCount: data.count,
          status: s.provider === "disabled" ? "disabled" : data.count === 0 ? "no_enrolled" : s.status === "idle" ? "idle" : s.status,
        }));
      });
    }

    // Periodically refresh the enrolled count so freshly-added persons
    // unblock recognition without requiring a page reload. The IP-camera
    // path (server-side WebSocket) always sees the latest gallery; the
    // webcam path must poll because it gates on a client-side cache.
    const refresh = () => {
      preloadEnrolledCount(tenantId).then(() => {
        const d = getCachedEnrolledCount(tenantId);
        setState((s) => {
          if (s.enrolledCount === d.count) return s;
          const nextStatus =
            s.provider === "disabled" ? "disabled"
            : d.count === 0 ? "no_enrolled"
            : s.status === "no_enrolled" ? "idle"
            : s.status;
          console.log(`[Recognition] enrolledCount refresh tenant=${tenantId} count=${d.count}`);
          return { ...s, enrolledCount: d.count, status: nextStatus };
        });
      });
    };
    const iv = setInterval(refresh, 15_000);
    return () => clearInterval(iv);
  }, [tenantId, enabled]);

  /**
   * Process a single face: extract embedding, identify, persist event.
   * Returns the LiveDetection created (or null).
   */
  const processSingleFace = useCallback(async (
    face: DetectedFace,
    video: HTMLVideoElement,
  ): Promise<{ detection: LiveDetection | null; match: RecognitionMatch | null; diagnostics?: WebcamVerificationDiagnostics; debugImages?: RecognitionState["debugImages"] }> => {
    if (isOfflineMode) {
      const frameImage = captureUnmirroredFrame(video);
      if (!frameImage) return { detection: null, match: null };

      const headers = await getAuthHeaders();
      const res = await fetch(`${FUNC_URL}/identify-frame`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          sourceType: "WEB_CAMERA",
          tenant_id: tenantId,
          camera_id: null,
          // Offline IP-camera matching uses the backend recognition threshold.
          // Do the same for webcam frames so stale browser settings cannot make
          // webcam verification stricter than the working RTSP/IP pipeline.
          frameImage,
          isMirrored: true,
          mirrorPreviewOnly: true,
          originalFrameSize: { width: video.videoWidth, height: video.videoHeight },
          displaySize: { width: video.clientWidth || video.videoWidth, height: video.clientHeight || video.videoHeight },
          detectedFaceBox: face.bbox,
        }),
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(errText || "Recognition service error");
      }

      const data = await res.json();
      const diagnostics = data.diagnostics as WebcamVerificationDiagnostics | undefined;
      const top = data.top_match;
      const backendFace = faceFromIdentifyFramePayload(data.face, face, video.videoWidth, video.videoHeight, face.trackId);
      // Build a clean identity-style thumbnail (head + shoulders) from the
      // live video frame using the detector bbox.  Falls back to the raw
      // tight crop the backend returned only if expansion fails.
      const identityThumb =
        generateIdentityThumbnail(video, backendFace.bbox)?.dataUrl ||
        generateIdentityThumbnail(video, face.bbox)?.dataUrl ||
        data.debugImages?.selectedFaceCrop ||
        frameImage;
      const currentMatch: RecognitionMatch | null = top
        ? {
            personId: top.person_id,
            name: top.display_name,
            category: tagToCategory(top.tags),
            confidence: top.confidence,
            tags: top.tags || [],
          }
        : null;

      if (diagnostics) {
        setState((s) => ({
          ...s,
          enrolledCount: diagnostics.enrollmentCount,
          threshold: diagnostics.threshold,
          diagnostics,
          debugImages: data.debugImages,
        }));
      }

      if (currentMatch) {
        const recognition: { personId: string; name: string; category: PersonCategory; confidence: number; photoUrl?: string } = {
          personId: currentMatch.personId,
          name: currentMatch.name,
          category: currentMatch.category,
          confidence: currentMatch.confidence,
        };
        attachEnrolmentPhoto(recognition, tenantId);
        face.recognition = recognition;
        backendFace.recognition = recognition;
        const det: LiveDetection = {
          id: `webcam_${Date.now()}_${face.trackId}`,
          trackId: face.trackId,
          cameraId: "webcam",
          cameraName: "Local Webcam",
          face: backendFace,
          timestamp: Date.now(),
          detectedFaceThumbnail: identityThumb,
        };
        detectionsRef.current = [det, ...detectionsRef.current].slice(0, 100);
        return { detection: det, match: currentMatch, diagnostics, debugImages: data.debugImages };
      }

      face.recognition = null;
      if (diagnostics?.embeddingLength && diagnostics.embeddingLength > 0) {
        const det: LiveDetection = {
          id: `unknown_${Date.now()}_${face.trackId}`,
          trackId: face.trackId,
          cameraId: "webcam",
          cameraName: "Local Webcam",
          face: { ...face },
          timestamp: Date.now(),
          detectedFaceThumbnail: identityThumb,
        };
        detectionsRef.current = [det, ...detectionsRef.current].slice(0, 100);
      }
      return { detection: null, match: null, diagnostics, debugImages: data.debugImages };
    }

    const { raw: rawImage, processed: processedImage } = cropAndProcessFace(video, face);
    if (!rawImage || !processedImage) return { detection: null, match: null };
    // Build a clean identity thumbnail (head + shoulders) for UI display.
    // The raw embedding crop above is intentionally tight for ArcFace; the
    // UI thumbnail must look like a proper profile photo, not a face crop.
    const identityThumb =
      generateIdentityThumbnail(video, face.bbox)?.dataUrl || rawImage;

    const trackId = face.trackId;

    // Extract embedding — send RAW crop first (with generous padding).
    // If raw crop fails (no face detected under occlusion/angle), retry with processed crop.
    let embedding: number[] | null = null;
    let usedFallback = false;

    const tryExtractEmbedding = async (imageData: string): Promise<{ embedding: number[] | null; noFace: boolean; calibration?: Calibration }> => {
      const authHeaders = await getAuthHeaders();
      const res = await fetch(`${FUNC_URL}/extract-embedding`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ image: imageData }),
      });

      if (!res.ok) {
        const errText = await res.text();
        console.warn(`[Recognition] Embedding extraction failed for track ${trackId}:`, errText);
        if (res.status === 503) {
          providerRef.current = "disabled";
          setState((s) => ({ ...s, status: "disabled", provider: "disabled", providerMessage: "Inference backend not configured." }));
        }
        return { embedding: null, noFace: false };
      }

      const data = await res.json();
      if (!data.embedding || !Array.isArray(data.embedding)) {
        return { embedding: null, noFace: !!data.no_face };
      }
      return { embedding: data.embedding, noFace: false, calibration: isCalibration(data.calibration) ? data.calibration : undefined };
    };

    // Attempt 1: raw crop (best for normal conditions)
    const attempt1 = await tryExtractEmbedding(rawImage);
    let calibration: Calibration | undefined;
    if (attempt1.embedding) {
      embedding = attempt1.embedding;
      calibration = attempt1.calibration;
    } else if (attempt1.noFace && processedImage) {
      // Attempt 2: aligned + normalized crop (better for occlusion, angle, expressions)
      console.log(`[Recognition] Raw crop no-face for track ${trackId}, retrying with processed crop`);
      const attempt2 = await tryExtractEmbedding(processedImage);
      if (attempt2.embedding) {
        embedding = attempt2.embedding;
        calibration = attempt2.calibration;
        usedFallback = true;
        console.log(`[Recognition] Fallback processed crop succeeded for track ${trackId}`);
      }
    }

    if (!embedding) {
      console.log(`[Recognition] No embedding for track ${trackId} (both attempts failed)`);
      return { detection: null, match: null };
    }

    if (usedFallback) {
      console.log(`[Recognition] Using fallback embedding for track ${trackId}`);
    }

    // Multi-frame embedding stabilisation is for engines that report a raw
    // cosine. A calibrated engine's numbers describe this exact probe:
    // averaging it with earlier frames would score a different vector against
    // this one's calibration. The first frame is never averaged either way.
    if (!calibration) embedding = embeddingStabilizer.add(trackId, embedding);

    // The hosted matcher compares raw cosines. With a calibrated engine the
    // threshold is a confidence, so send the cosine this probe needs to reach
    // it — exact per probe — and read the results back as confidence.
    const matcherThreshold = calibration ? cosineForConfidence(calibration, threshold) : threshold;
    const asConfidence = (cosine: number) => (calibration ? calibratedConfidence(calibration, cosine) : cosine);

    // Identify against enrolled persons
    const identHeaders = await getAuthHeaders();
    const identRes = await fetch(`${FUNC_URL}/identify`, {
      method: "POST",
      headers: identHeaders,
      body: JSON.stringify({ tenant_id: tenantId, embedding, threshold: matcherThreshold, limit: 3 }),
    });

    if (!identRes.ok) {
      console.warn(`[Recognition] Identify API error for track ${trackId}`);
      return { detection: null, match: null };
    }

    const { matches, top_match } = await identRes.json();

    const currentMatch: RecognitionMatch | null = top_match
      ? {
          personId: top_match.person_id,
          name: top_match.display_name,
          category: tagToCategory(top_match.tags),
          confidence: asConfidence(top_match.confidence),
          tags: top_match.tags || [],
        }
      : null;

    if (currentMatch) {
      // MATCH — create detection event
      const recognition: { personId: string; name: string; category: PersonCategory; confidence: number; photoUrl?: string } = {
        personId: currentMatch.personId,
        name: currentMatch.name,
        category: currentMatch.category,
        confidence: currentMatch.confidence,
      };
      attachEnrolmentPhoto(recognition, tenantId);
      face.recognition = recognition;

      const det: LiveDetection = {
        id: `webcam_${Date.now()}_${trackId}`,
        trackId,
        cameraId: "webcam",
        cameraName: "Local Webcam",
        face: { ...face },
        timestamp: Date.now(),
        detectedFaceThumbnail: identityThumb,
      };

      detectionsRef.current = [det, ...detectionsRef.current].slice(0, 100);

      // Persist match event (fire-and-forget) with cooldown
      if (canEmitEvent(currentMatch.personId) && !isOfflineMode) {
        uploadDetectedFace(tenantId, identityThumb).then((thumbUrl) => {
          supabase
            .from("verification_logs")
            .insert({
              tenant_id: tenantId,
              person_id: currentMatch.personId,
              camera_id: null,
              confidence: currentMatch.confidence,
              matched: true,
              mode: "identify",
              thumbnail_url: thumbUrl,
              metadata: { camera_name: "Local Webcam", source: "webcam", track_id: trackId },
            })
            .then(({ error: logErr }) => {
              if (logErr) console.warn("[Recognition] Failed to persist match event:", logErr.message);
            });
        });
      }

      console.log(`[Recognition] MATCH: ${currentMatch.name} (${(currentMatch.confidence * 100).toFixed(1)}%) | Track: ${trackId}`);
      return { detection: det, match: currentMatch };
    } else {
      // NO_MATCH — deduplicate via cache
      face.recognition = null;
      const unkRecord = unknownCache.addOrMerge(trackId, embedding, identityThumb, "webcam", "Local Webcam");

      if (unkRecord.count === 1) {
        const det: LiveDetection = {
          id: `unknown_${unkRecord.key}`,
          trackId,
          cameraId: "webcam",
          cameraName: "Local Webcam",
          face: { ...face },
          timestamp: Date.now(),
          detectedFaceThumbnail: identityThumb,
        };
        detectionsRef.current = [det, ...detectionsRef.current].slice(0, 100);
      } else {
        const existingIdx = detectionsRef.current.findIndex((d) => d.id === `unknown_${unkRecord.key}`);
        if (existingIdx >= 0) {
          const updated = { ...detectionsRef.current[existingIdx] };
          updated.timestamp = Date.now();
          updated.detectedFaceThumbnail = identityThumb;
          detectionsRef.current.splice(existingIdx, 1);
          detectionsRef.current.unshift(updated);
        }
      }

      unknownRecordsRef.current = unknownCache.getAll();
      console.log(`[Recognition] NO_MATCH | Track: ${trackId} (dedup count=${unkRecord.count})`);
      return { detection: null, match: null };
    }
  }, [tenantId, threshold]);

  const recognize = useCallback(async () => {
    if (busyRef.current || !enabled || !tenantId) return;
    if (providerRef.current === "disabled") return;

    const now = performance.now();
    if (now - lastCallRef.current < intervalMs) return;

    const faces = facesRef.current;
    const video = videoRef.current;

    if (!faces.length || !video || video.readyState < 2) {
      setState((s) => (s.status !== "no_face" && s.status !== "disabled" && s.status !== "no_enrolled" ? { ...s, status: s.enrolledCount === 0 ? "no_enrolled" : "no_face", currentMatch: null, topMatches: [], facesProcessed: 0 } : s));
      return;
    }

    // NOTE: do NOT gate on a cached enrolledCount==0 here. The cache may be
    // stale (e.g. enrollments were added after the page loaded) which would
    // permanently suppress recognition even though the IP-camera path keeps
    // matching against the same gallery. Always attempt identify; if the
    // backend returns no matches AND we explicitly confirm count==0, we
    // surface "Detection only — no enrollments in database" below.

    busyRef.current = true;
    lastCallRef.current = now;
    setState((s) => ({ ...s, status: "recognizing" }));

    try {
      // Process every emitted face, sorted by area (largest first) only for stable UI ordering.
      const sortedFaces = [...faces]
        .sort((a, b) => (b.bbox.w * b.bbox.h) - (a.bbox.w * a.bbox.h));

      console.log(`[Recognition] Processing ${sortedFaces.length} face(s) this tick`);

      // Process every face, but do it sequentially so CPU-only offline installs
      // don't run several ONNX detection/recognition passes at the same time.
      const results: Array<PromiseSettledResult<Awaited<ReturnType<typeof processSingleFace>>>> = [];
      for (const face of sortedFaces) {
        try {
          results.push({ status: "fulfilled", value: await processSingleFace(face, video) });
        } catch (reason) {
          results.push({ status: "rejected", reason });
        }
      }

      // Determine overall state from results
      let bestMatch: RecognitionMatch | null = null;
      const allMatches: RecognitionMatch[] = [];
      let processedCount = 0;
      let attemptedCount = 0;
      let errorCount = 0;
      let latestDiagnostics: WebcamVerificationDiagnostics | undefined;
      let latestDebugImages: RecognitionState["debugImages"] | undefined;

      for (const r of results) {
        attemptedCount++;
        if (r.status === "fulfilled" && r.value) {
          processedCount++;
          latestDiagnostics = r.value.diagnostics ?? latestDiagnostics;
          latestDebugImages = r.value.debugImages ?? latestDebugImages;
          if (r.value.match) {
            allMatches.push(r.value.match);
            if (!bestMatch || r.value.match.confidence > bestMatch.confidence) {
              bestMatch = r.value.match;
            }
          }
        } else if (r.status === "rejected") {
          errorCount++;
        }
      }

      // Determine final status:
      // - matched: at least one match found
      // - unknown: faces processed but no match (or embedding failed → treat as unknown)
      // - error: every attempt threw
      // If we attempted identify but got nothing back AND our cached
      // enrolledCount is 0, surface "no_enrolled" (and trigger a refresh).
      // This avoids the stuck "Detection only" state when the cache was
      // stale, while still showing the correct empty-DB message when it's
      // truly empty.
      const diagnosticCount = latestDiagnostics?.enrollmentCount;
      const cachedCount = diagnosticCount ?? getCachedEnrolledCount(tenantId).count;
      const nextStatus: RecognitionState["status"] =
        bestMatch ? "matched"
        : attemptedCount > 0 && errorCount === attemptedCount ? "error"
        : latestDiagnostics?.finalDecision === "Face detected, but embedding failed" ? "error"
        : attemptedCount > 0 && cachedCount === 0 ? "no_enrolled"
        : attemptedCount > 0 ? "unknown"
        : "no_face";

      if (!bestMatch && attemptedCount > 0) {
        // Refresh enrolled count opportunistically so we recover from a
        // stale 0 the moment a person is enrolled.
        preloadEnrolledCount(tenantId).then(() => {
          const d = getCachedEnrolledCount(tenantId);
          setState((s) => (s.enrolledCount === d.count ? s : { ...s, enrolledCount: d.count }));
        });
      }

      if (isOfflineMode && bestMatch) {
        // Offline recognition can resolve a face a frame or two after it was
        // first recorded as unknown, so once a match lands, the still-pending
        // unrecognised entries are pruned from the detections list.
        //
        // This originally read
        //   `det.face.recognition || det.face.recognition?.personId === matchedPersonId`
        // where the second operand is unreachable — it is only evaluated when
        // `recognition` is falsy, and `?.personId` is then always `undefined`
        // against a `personId` typed `string`. `matchedPersonId` never affected
        // the result. See F15 in docs/SYSTEM_AUDIT.md for why the apparently
        // obvious repair (adding `!` and keeping the comparison) would be
        // wrong: it would drop *other* people's matches whenever someone was
        // identified, emptying the live matches panel in any multi-person
        // scene. The dead comparison is removed rather than revived.
        detectionsRef.current = pruneUnrecognizedDetections(detectionsRef.current);
      }

      setState((s) => ({
        status: nextStatus,
        currentMatch: bestMatch,
        topMatches: allMatches.sort((a, b) => b.confidence - a.confidence).slice(0, 5),
        threshold,
        lastUpdated: Date.now(),
        enrolledCount: diagnosticCount ?? s.enrolledCount,
        provider: s.provider,
        providerMessage: s.providerMessage,
        facesProcessed: sortedFaces.length,
        lastRecognitionResult: bestMatch
          ? `${bestMatch.name} ${(bestMatch.confidence * 100).toFixed(1)}%`
          : nextStatus === "unknown"
            ? "Unknown"
            : nextStatus,
        diagnostics: latestDiagnostics ?? s.diagnostics,
        debugImages: latestDebugImages ?? s.debugImages,
        error: nextStatus === "error" ? (latestDiagnostics?.lastVerificationError || latestDiagnostics?.finalDecision || "Embedding extraction failed for all faces") : undefined,
      }));
    } catch (e) {
      console.error("[Recognition] Error:", e);
      setState((s) => ({ ...s, status: "error", error: e instanceof Error ? e.message : "Recognition failed" }));
    } finally {
      busyRef.current = false;
    }
  }, [enabled, tenantId, facesRef, videoRef, threshold, intervalMs, processSingleFace]);

  // Recognition loop.
  //
  // Two things here exist to make matching start the instant the camera is
  // live rather than a beat later:
  //
  //  1. A leading-edge call. `setInterval` alone fires nothing until a full
  //     interval has elapsed, so the very first identify was always deferred —
  //     by 200ms at the default 5fps, and by a full second or more on installs
  //     that lower recognitionFps.
  //
  //  2. Polling faster than the recognition interval. The loop used to tick on
  //     the interval only, so a face appearing just after a tick waited out the
  //     remainder of that interval before anyone looked at it. `recognize()`
  //     rate-limits its own *productive* passes to `intervalMs` (see the
  //     lastCallRef guard), so polling more often does not increase the
  //     identify rate — a poll with no face on screen returns immediately after
  //     a length check. What it buys is that the first face is picked up within
  //     FACE_POLL_MS instead of within intervalMs.
  useEffect(() => {
    if (!enabled) return;
    recognize();
    const iv = setInterval(recognize, Math.min(intervalMs, FACE_POLL_MS));
    return () => clearInterval(iv);
  }, [enabled, recognize, intervalMs]);

  return { recognitionState: state, detectionsRef, unknownRecordsRef };
}
