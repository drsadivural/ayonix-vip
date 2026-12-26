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
import { calibratedConfidence, isCalibration, matchFloor, type Calibration } from "@/lib/calibration";
import { occludedSearch } from "@/lib/occludedFaces";
import { engineBox, engineReadThisFace, type PixelBox } from "@/lib/faceAgreement";
import { generateIdentityThumbnail, identityShot } from "@/lib/identityThumbnail";
import { supabase } from "@/integrations/supabase/client";
import { getAuthHeadersOrPublic } from "@/lib/apiAuth";
import {
  alignFaceCrop,
  normalizeLighting,
  EmbeddingStabilizer,
  UnknownCache,
  type UnknownRecord,
} from "@/lib/faceProcessing";
import { holdBrowserModelWarmup, warmupRecognitionPipeline } from "@/lib/preloader";
import { isOfflineMode, API_BASE } from "@/lib/offlineMode";
import { SUPABASE_ANON_KEY, functionUrl } from "@/lib/backend";
import { storeEventPhoto } from "@/lib/eventPhotoStore";

// FUNC_URL and ANON_KEY used for per-face embedding/identify calls.
// In offline mode, route to the local inference server instead of the cloud edge function.
const FUNC_URL = isOfflineMode
  ? `${API_BASE}/api`
  : functionUrl("verification-api");
const ANON_KEY = SUPABASE_ANON_KEY;

/** Cached auth headers — refreshed every 30s instead of every tick */
let cachedAuthHeaders: Record<string, string> | null = null;
let headersCacheTime = 0;
const HEADERS_TTL = 30_000; // 30 seconds

/**
 * The signed-in user's headers, kept for 30 s.
 *
 * Only a signed-in user's headers are kept. This module is loaded early (the
 * Verification page is prefetched while the login page is still showing), and
 * it used to keep whatever it got then — headers without a user — for 30 s:
 * every match request in the first half-minute after signing in was refused
 * (401) and nothing was recognised until the cache ran out.
 */
async function getAuthHeaders(): Promise<Record<string, string>> {
  const now = Date.now();
  if (cachedAuthHeaders && now - headersCacheTime < HEADERS_TTL) {
    return cachedAuthHeaders;
  }
  const headers = await getAuthHeadersOrPublic();
  if (headers.Authorization) {
    cachedAuthHeaders = headers;
    headersCacheTime = now;
  } else {
    cachedAuthHeaders = null;
  }
  return headers;
}

/** Forget the cached headers: the session changed, or the server refused them. */
export function forgetAuthHeaders(): void {
  cachedAuthHeaders = null;
}

// Signing in or out, and token refreshes, take effect on the next request.
supabase.auth.onAuthStateChange?.(() => forgetAuthHeaders());

/** Prime the auth cache at import time so first recognition tick is instant */
getAuthHeaders().catch(() => {});

import { getCachedProvider, getCachedEnrolledCount, preloadEnrolledCount, type InferenceProvider } from "@/lib/preloader";
import type { TrackIdentities } from "@/lib/trackIdentities";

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

/** The crop's side, in face sizes: the face fills about 45% of it. */
export const CROP_FACE_SCALE = 2.2;
/** The face's size in the crop sent to the engine, in pixels. Larger faces are scaled down to it; smaller ones are not enlarged. */
export const CROP_FACE_PX = 160;

export interface CropBox { x: number; y: number; side: number; outSide: number }

/** A face's identity shot is its square already: all of it makes the thumbnail. */
const WHOLE_SHOT = { x: 0, y: 0, w: 1, h: 1 };

/**
 * Where to crop a face from a frame: a square CROP_FACE_SCALE times the face's
 * size around its centre, kept inside the frame, and the size to draw it at.
 *
 * The crop used to be four face-widths wide and at least 320 pixels, which on
 * a webcam frame is the whole frame: the engine then scaled it up to 640x640
 * to look for the face again. This is about a quarter of the pixels to send,
 * encode and search, and it matches the gallery as well (measured: 0.749-0.767
 * against the enrolment photo, vs 0.757 for the whole frame). The engine
 * aligns the face on the landmarks its own detector finds, so the margin only
 * has to keep the whole head in view.
 */
export function faceCropBox(frameW: number, frameH: number, bbox: { x: number; y: number; w: number; h: number }): CropBox | null {
  if (!frameW || !frameH) return null;
  const faceSize = Math.max(bbox.w * frameW, bbox.h * frameH);
  if (!(faceSize > 0)) return null;
  const side = Math.min(Math.round(faceSize * CROP_FACE_SCALE), frameW, frameH);
  const cx = (bbox.x + bbox.w / 2) * frameW;
  const cy = (bbox.y + bbox.h / 2) * frameH;
  const x = Math.round(Math.min(Math.max(cx - side / 2, 0), frameW - side));
  const y = Math.round(Math.min(Math.max(cy - side / 2, 0), frameH - side));
  const outSide = Math.max(1, Math.round(side * Math.min(1, CROP_FACE_PX / faceSize)));
  return { x, y, side, outSide };
}

/** The face's box in the crop faceCropBox gives for it, in the crop's pixels. */
export function faceInCrop(frameW: number, frameH: number, bbox: { x: number; y: number; w: number; h: number }, box: CropBox): PixelBox {
  const k = box.outSide / box.side;
  return {
    x: (bbox.x * frameW - box.x) * k,
    y: (bbox.y * frameH - box.y) * k,
    width: bbox.w * frameW * k,
    height: bbox.h * frameH * k,
  };
}

/** Size of the aligned crop tried when the engine finds no face in the first. */
const ALIGNED_PX = 160;
/** Where alignFaceCrop puts the eyes in it (faceProcessing: 0.3 and 0.7 across, 0.35 down). */
const ALIGNED_EYES = [
  { x: ALIGNED_PX * 0.3, y: ALIGNED_PX * 0.35 },
  { x: ALIGNED_PX * 0.7, y: ALIGNED_PX * 0.35 },
];

/**
 * Whether the face the engine read in the aligned crop is the one it was
 * aligned on: both eyes, where the alignment put them, inside its box.
 */
export function alignedFaceRead(bbox: unknown): boolean {
  const found = engineBox(bbox);
  if (!found) return true;
  return ALIGNED_EYES.every((e) => e.x >= found.x && e.x <= found.x + found.width && e.y >= found.y && e.y <= found.y + found.height);
}

/**
 * The face crop the engine gets, where the face is in it, and, only if it is
 * needed, the aligned and light-normalised version tried when the engine
 * finds no face in the first.
 */
function cropFace(
  video: HTMLVideoElement,
  face: DetectedFace,
): { raw: string; face: { box: PixelBox; width: number; height: number }; processed: () => string | null } | null {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const box = faceCropBox(vw, vh, face.bbox);
  if (!box) return null;

  const canvas = document.createElement("canvas");
  canvas.width = box.outSide;
  canvas.height = box.outSide;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(video, box.x, box.y, box.side, box.side, 0, 0, box.outSide, box.outSide);

  const k = box.outSide / box.side;
  const lm = face.landmarks;
  const toCrop = (p: { x: number; y: number }) => ({ x: (p.x * vw - box.x) * k, y: (p.y * vh - box.y) * k });

  return {
    raw: canvas.toDataURL("image/jpeg", 0.85),
    face: { box: faceInCrop(vw, vh, face.bbox, box), width: box.outSide, height: box.outSide },
    processed: () => {
      let aligned = alignFaceCrop(canvas, toCrop(lm.leftEye), toCrop(lm.rightEye), ALIGNED_PX);
      aligned = normalizeLighting(aligned, 0.8);
      return aligned.toDataURL("image/jpeg", 0.92);
    },
  };
}

/**
 * The whole frame, at most 640 pixels across, for the engine to find faces
 * in itself: used for the first frames after the camera starts, before the
 * browser's own face detector has reported anything.
 */
function captureFrameForEngine(video: HTMLVideoElement): { image: string; width: number; height: number; canvas: HTMLCanvasElement } | null {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh || video.readyState < 2) return null;
  const k = Math.min(1, 640 / Math.max(vw, vh));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(vw * k);
  canvas.height = Math.round(vh * k);
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  return { image: canvas.toDataURL("image/jpeg", 0.85), width: canvas.width, height: canvas.height, canvas };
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

/** A webcam event's metadata: where it was seen, and its photo's storage path (for a new link later). */
function webcamMetadata(trackId: string, photoPath: string | null): Record<string, string> {
  return {
    camera_name: "Local Webcam",
    source: "webcam",
    track_id: trackId,
    ...(photoPath ? { thumbnail_path: photoPath } : {}),
  };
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

/**
 * The longest the browser's face models wait to be warmed up while the camera's
 * first frame is with the engine (see holdBrowserModelWarmup). It only bites
 * when the engine is slow to answer; normally the first answer ends the wait.
 */
export const FIRST_ANSWER_HOLD_MS = 4000;

/**
 * For this long after the camera starts, and until the browser's own face
 * detector reports a face, the engine looks for faces in the whole frame. That
 * detector can take a second or two to load on a fresh page; the first match
 * should not wait for it.
 */
export const FIRST_FRAMES_MS = 5000;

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
  options: {
    enabled?: boolean;
    threshold?: number;
    /**
     * The detection hook's per-track names. With them, a face keeps its name
     * through a few no-matches (a turned head), and a known person turning
     * away is not recorded as an unknown face.
     */
    identities?: TrackIdentities;
  } = {}
) {
  const identities = options.identities;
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
    const provider = cached.ready ? cached.provider : "checking";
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
  const providerRef = useRef<InferenceProvider>(getCachedProvider().ready ? getCachedProvider().provider : "checking");
  const providerMsgRef = useRef<string>(getCachedProvider().message || "");
  const unknownRecordsRef = useRef<UnknownRecord[]>([]);
  // When the current camera session's first frame arrived, and whether the
  // browser's face detector has reported a face since (see FIRST_FRAMES_MS).
  const firstFramesUntilRef = useRef<number | null>(null);
  const browserDetectorSeenRef = useRef(false);
  // Ends this view's hold on the browser-model warm-up (see holdBrowserModelWarmup).
  const releaseWarmupRef = useRef<(() => void) | null>(null);
  const releaseWarmup = useCallback((afterPaint: boolean) => {
    const release = releaseWarmupRef.current;
    if (!release) return;
    releaseWarmupRef.current = null;
    // After the answer's setState, React renders in a task of its own and the
    // browser paints after that. Priming released straight away would run
    // first and hold the name off the screen, so it waits a moment longer.
    if (afterPaint) setTimeout(release, 50);
    else release();
  }, []);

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
    givenFace: DetectedFace | null,
    video: HTMLVideoElement,
  ): Promise<{ detection: LiveDetection | null; match: RecognitionMatch | null; diagnostics?: WebcamVerificationDiagnostics; debugImages?: RecognitionState["debugImages"] }> => {
    if (isOfflineMode) {
      if (!givenFace) return { detection: null, match: null };
      const face = givenFace;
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
      // The face the server read must be the one in the browser's box, not
      // one beside it: else there is no face in the box, and no name for it.
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      const asked = { x: face.bbox.x * vw, y: face.bbox.y * vh, width: face.bbox.w * vw, height: face.bbox.h * vh };
      if (data.face && !engineReadThisFace(asked, data.face.bbox, { width: vw, height: vh })) {
        identities?.forget(face.trackId);
        face.recognition = null;
        return { detection: null, match: null, diagnostics, debugImages: data.debugImages };
      }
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
        face.recognition = identities ? identities.matched(face.trackId, recognition) : recognition;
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

      // A known face turned away keeps its name for a moment, and is no unknown.
      face.recognition = identities?.unmatched(face.trackId, Date.now()) ?? null;
      if (face.recognition) return { detection: null, match: null, diagnostics, debugImages: data.debugImages };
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

    // With a face from the browser's detector, the engine gets a crop of it.
    // Without one (the first frames, before that detector has reported), it
    // gets the whole frame and finds the face itself.
    const crop = givenFace ? cropFace(video, givenFace) : null;
    const wholeFrame = givenFace ? null : captureFrameForEngine(video);
    const rawImage = crop?.raw ?? wholeFrame?.image;
    if (!rawImage) return { detection: null, match: null };
    // The face's photo, cut now from the frame the engine reads: by the time it
    // answers, the person may have moved, or the camera stopped.
    const shot = givenFace ? identityShot(video, givenFace.bbox) : null;

    const trackId = givenFace?.trackId ?? "first-frames";

    // Extract embedding — send the face crop first. If the engine finds no
    // face in it (occlusion, angle), retry with the aligned, light-normalised crop.
    let embedding: number[] | null = null;
    let usedFallback = false;

    const tryExtractEmbedding = async (imageData: string, faceBox?: PixelBox): Promise<{ embedding: number[] | null; noFace: boolean; calibration?: Calibration; occlusion?: unknown; bbox?: number[]; confidence?: number }> => {
      const authHeaders = await getAuthHeaders();
      // Where the face is in the crop: the engine reads that face, not one beside it.
      const face_box = faceBox
        ? [faceBox.x, faceBox.y, faceBox.x + faceBox.width, faceBox.y + faceBox.height].map((v) => Math.round(v * 10) / 10)
        : undefined;
      const res = await fetch(`${FUNC_URL}/extract-embedding`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ image: imageData, ...(face_box ? { face_box } : {}) }),
      });

      if (!res.ok) {
        const errText = await res.text();
        if (res.status === 401) forgetAuthHeaders();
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
      return {
        embedding: data.embedding,
        noFace: false,
        calibration: isCalibration(data.calibration) ? data.calibration : undefined,
        occlusion: data.occlusion,
        bbox: Array.isArray(data.bbox) ? data.bbox : undefined,
        confidence: typeof data.confidence === "number" ? data.confidence : undefined,
      };
    };

    // Attempt 1: the face crop (best for normal conditions), or the whole frame
    const attempt1 = await tryExtractEmbedding(rawImage, crop?.face.box);
    let calibration: Calibration | undefined;
    let occlusion: unknown;
    // The face the engine read is beside the browser's box, not in it: the box
    // is not on a face (a pattern, the shelf beside someone's head), and the
    // name of the person beside it must not come back for it. The track loses
    // any name it had at once.
    if (attempt1.embedding && crop && !engineReadThisFace(crop.face.box, attempt1.bbox, crop.face)) {
      console.log(`[Recognition] The face read is beside track ${trackId}'s box, not in it: no face there`);
      if (identities && givenFace) identities.forget(trackId);
      if (givenFace) givenFace.recognition = null;
      return { detection: null, match: null };
    }
    if (attempt1.embedding) {
      embedding = attempt1.embedding;
      calibration = attempt1.calibration;
      occlusion = attempt1.occlusion;
    } else if (attempt1.noFace && crop) {
      // Attempt 2: aligned + normalized crop (better for occlusion, angle, expressions)
      console.log(`[Recognition] Raw crop no-face for track ${trackId}, retrying with processed crop`);
      const processedImage = crop.processed();
      const attempt2 = processedImage ? await tryExtractEmbedding(processedImage) : { embedding: null, noFace: true };
      // Read on the face it was aligned on, or not at all.
      if (attempt2.embedding && alignedFaceRead(attempt2.bbox)) {
        embedding = attempt2.embedding;
        calibration = attempt2.calibration;
        occlusion = "occlusion" in attempt2 ? attempt2.occlusion : undefined;
        usedFallback = true;
        console.log(`[Recognition] Fallback processed crop succeeded for track ${trackId}`);
      }
    }

    if (!embedding) {
      console.log(`[Recognition] No embedding for track ${trackId} (both attempts failed)`);
      // No face in the box: as a no-match, a name held for a turned head
      // lasts a few tries, not for as long as the box is followed.
      if (identities && givenFace) givenFace.recognition = identities.unmatched(trackId, Date.now());
      return { detection: null, match: null };
    }

    if (usedFallback) {
      console.log(`[Recognition] Using fallback embedding for track ${trackId}`);
    }

    // The face: the browser detector's, or the one the engine found in the whole frame.
    const face: DetectedFace = givenFace
      ?? faceFromIdentifyFramePayload({ bbox: attempt1.bbox, confidence: attempt1.confidence }, null,
        wholeFrame!.width, wholeFrame!.height, trackId);
    // A clean identity photo (head and shoulders) for the UI and the event;
    // the crop sent to the engine is tight, and does not look like a profile
    // photo. Without the browser's face, it is cut from the frame sent whole.
    const faceShot = shot ?? (wholeFrame ? identityShot(wholeFrame.canvas, face.bbox) : null);
    const identityThumb =
      (faceShot && generateIdentityThumbnail(faceShot, WHOLE_SHOT)?.dataUrl) || rawImage;
    // An event keeps the photo at its own size (up to 480 px, not the list's
    // 192): sharp when the event is opened large.
    const eventPhoto = () => faceShot?.toDataURL("image/jpeg", 0.9) || identityThumb;

    // Multi-frame embedding stabilisation is for engines that report a raw
    // cosine. A calibrated engine's numbers describe this exact probe:
    // averaging it with earlier frames would score a different vector against
    // this one's calibration. The first frame is never averaged either way.
    if (!calibration) embedding = embeddingStabilizer.add(trackId, embedding);

    // The hosted matcher compares raw cosines. With a calibrated engine the
    // threshold is a confidence, so send the cosine this probe needs to reach
    // it — exact per probe, and never below the engine's own 1:1 gate (see
    // matchFloor) — and read the results back as confidence.
    const matcherThreshold = calibration ? matchFloor(calibration, threshold) : threshold;
    // A face in a mask (or with a visor or cap across the eyes) is also
    // matched against masked and visor-cut versions of the enrolment photos.
    const occluded = calibration ? occludedSearch(calibration, occlusion, matcherThreshold) : null;
    const asConfidence = (cosine: number) => (calibration ? calibratedConfidence(calibration, cosine) : cosine);

    // Identify against enrolled persons
    const identHeaders = await getAuthHeaders();
    const identRes = await fetch(`${FUNC_URL}/identify`, {
      method: "POST",
      headers: identHeaders,
      // log: false — this loop records events itself: a match once per person
      // (cooldown, with a photo), an unknown face once. The function would
      // otherwise write a row for every frame.
      body: JSON.stringify({ tenant_id: tenantId, embedding, threshold: matcherThreshold, limit: 3, log: false, ...(occluded ?? {}) }),
    });

    if (!identRes.ok) {
      if (identRes.status === 401) forgetAuthHeaders();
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
      face.recognition = identities && givenFace ? identities.matched(trackId, recognition) : recognition;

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
        // The photo as the devices keep theirs: its path, and a link for 30 days.
        storeEventPhoto(tenantId, eventPhoto()).then((photo) => {
          supabase
            .from("verification_logs")
            .insert({
              tenant_id: tenantId,
              person_id: currentMatch.personId,
              camera_id: null,
              confidence: currentMatch.confidence,
              matched: true,
              mode: "identify",
              thumbnail_url: photo.url,
              metadata: webcamMetadata(trackId, photo.path),
            })
            .then(({ error: logErr }) => {
              if (logErr) console.warn("[Recognition] Failed to persist match event:", logErr.message);
            });
        });
      }

      console.log(`[Recognition] MATCH: ${currentMatch.name} (${(currentMatch.confidence * 100).toFixed(1)}%) | Track: ${trackId}`);
      return { detection: det, match: currentMatch };
    } else {
      // NO_MATCH. A known face turned away (or blurred, or in shadow) keeps its
      // name for a moment, and is not recorded as an unknown face.
      face.recognition = identities && givenFace ? identities.unmatched(trackId, Date.now()) : null;
      if (face.recognition) {
        console.log(`[Recognition] NO_MATCH, still ${face.recognition.name} | Track: ${trackId}`);
        return { detection: null, match: null };
      }
      // Deduplicate via cache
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
        // One event per unknown face (the cache merges repeat sightings for
        // 10 minutes), as the dashboard's "unknown today" counts them.
        if (!isOfflineMode && canEmitEvent(`unknown_${unkRecord.key}`)) {
          // With its photo, as a match: Event History shows the face.
          storeEventPhoto(tenantId, eventPhoto()).then((photo) => {
            supabase
              .from("verification_logs")
              .insert({
                tenant_id: tenantId,
                person_id: null,
                camera_id: null,
                confidence: 0,
                matched: false,
                mode: "identify",
                thumbnail_url: photo.url,
                metadata: webcamMetadata(trackId, photo.path),
              })
              .then(({ error: logErr }) => {
                if (logErr) console.warn("[Recognition] Failed to persist unknown event:", logErr.message);
              });
          });
        }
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
  }, [tenantId, threshold, identities]);

  const recognize = useCallback(async () => {
    if (busyRef.current || !enabled || !tenantId) return;
    if (providerRef.current === "disabled") return;

    const now = performance.now();
    if (now - lastCallRef.current < intervalMs) return;

    const faces = facesRef.current;
    const video = videoRef.current;
    const live = !!video && video.readyState >= 2;
    if (!live) {
      firstFramesUntilRef.current = null;
      browserDetectorSeenRef.current = false;
      releaseWarmup(false);
    } else if (firstFramesUntilRef.current === null) {
      firstFramesUntilRef.current = now + FIRST_FRAMES_MS;
      if (!faces.length) releaseWarmupRef.current = holdBrowserModelWarmup(FIRST_ANSWER_HOLD_MS);
    }
    if (faces.length) {
      browserDetectorSeenRef.current = true;
      releaseWarmup(false); // the browser models are working already
    }
    const engineFindsFaces = live && !faces.length && !browserDetectorSeenRef.current
      && firstFramesUntilRef.current !== null && now < firstFramesUntilRef.current;

    if ((!faces.length && !engineFindsFaces) || !video || !live) {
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
      // `null`: no face from the browser yet, the engine looks in the whole frame.
      const sortedFaces: (DetectedFace | null)[] = engineFindsFaces
        ? [null]
        : [...faces].sort((a, b) => (b.bbox.w * b.bbox.h) - (a.bbox.w * a.bbox.h));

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
      // The first answer is in (a match, unknown or an error): the browser
      // models can warm up now.
      releaseWarmup(true);
    }
  }, [enabled, tenantId, facesRef, videoRef, threshold, intervalMs, processSingleFace, releaseWarmup]);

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
    return () => {
      clearInterval(iv);
      releaseWarmup(false);
    };
  }, [enabled, recognize, intervalMs, releaseWarmup]);

  return { recognitionState: state, detectionsRef, unknownRecordsRef };
}
