/**
 * Global preloader: initializes MediaPipe detector, provider status,
 * and enrolled person count at app startup so the Verification camera
 * starts matching instantly without cold-start delays.
 */
import { FaceDetector, FaceLandmarker, FilesetResolver } from "@mediapipe/tasks-vision";
import { supabase } from "@/integrations/supabase/client";
import { isOfflineMode, API_BASE, getApiHeaders } from "@/lib/offlineMode";
import { SUPABASE_ANON_KEY, functionUrl } from "@/lib/backend";
import { parseEngineInfo, type EngineInfo } from "@/lib/engineInfo";

const FUNC_URL = isOfflineMode
  ? `${API_BASE}/api`
  : functionUrl("verification-api");
const ANON_KEY = SUPABASE_ANON_KEY;

// ─── MediaPipe Detector Singletons ───

// From this server, not the internet: the console runs offline. The engine is
// copied from the installed package at build time (scripts/vendor-mediapipe.mjs);
// the models are committed in public/mediapipe/models.
const MP_BASE = `${import.meta.env.BASE_URL ?? "/"}mediapipe`;
const MP_WASM_URL = `${MP_BASE}/wasm`;
const MP_MODEL_URL = `${MP_BASE}/models/blaze_face_short_range.tflite`;
const MP_FACE_LANDMARKER_URL = `${MP_BASE}/models/face_landmarker.task`;

/**
 * Run one inference on a blank frame so MediaPipe builds its graph and
 * delegate now, during preload, rather than on the camera's first frame —
 * where it landed before, ahead of the first detection the operator waits on.
 * VIDEO mode needs increasing timestamps; the detection hook stamps frames
 * with performance.now(), which is always later than this.
 */
function primeVideoTask(task: { detectForVideo(image: HTMLCanvasElement, timestamp: number): unknown }, name: string): void {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    canvas.getContext("2d")?.fillRect(0, 0, 64, 64);
    const t0 = performance.now();
    task.detectForVideo(canvas, t0);
    console.log(`[Preloader] ${name} primed in ${Math.round(performance.now() - t0)}ms`);
  } catch (e) {
    console.warn(`[Preloader] ${name} priming skipped:`, e);
  }
}

// ─── The camera's first answer goes before browser-model warm-up ───
// Priming a MediaPipe model (building its GPU graph and running the first
// inference) holds the page's main thread in one synchronous stretch:
// measured 1.0 s for the detector and 1.7 s for the landmarker on a software
// renderer, less on a real GPU. When the page is opened straight onto
// Verification, that stretch lands just as the engine answers the camera's
// first frame, and the answer has to wait for it. In the measurement the server
// answered in 0.25 s, but the name appeared after 3.6 s. So while the live
// view is waiting on its first answer, the warm-up waits instead. The engine
// finds the face in the whole frame in the meantime (see FIRST_FRAMES_MS in
// useWebcamRecognition), so nothing needs the browser models yet. Downloads
// and model creation still go ahead; only the priming waits.
let warmupHold: { done: Promise<void>; release: () => void } | null = null;

/**
 * Hold browser-model priming until the returned function is called, or for
 * `maxMs` at most. While one hold is active, a second call shares it.
 * Releasing a hold that has already ended does nothing.
 */
export function holdBrowserModelWarmup(maxMs: number): () => void {
  if (warmupHold) return warmupHold.release;
  let resolve!: () => void;
  const done = new Promise<void>((r) => { resolve = r; });
  const hold = {
    done,
    release: () => {
      clearTimeout(timer);
      if (warmupHold === hold) warmupHold = null;
      resolve();
    },
  };
  const timer = setTimeout(hold.release, maxMs);
  warmupHold = hold;
  return hold.release;
}

/** Resolves once no live view is holding the warm-up back. */
export async function browserModelWarmupMayRun(): Promise<void> {
  while (warmupHold) await warmupHold.done;
}

// VIDEO mode detector (for live webcam verification)
let detectorPromise: Promise<FaceDetector> | null = null;
let landmarkerPromise: Promise<FaceLandmarker> | null = null;

export function resetDetectorPromise(): void {
  detectorPromise = null;
}

export function getOrCreateDetector(minConfidence = 0.3): Promise<FaceDetector> {
  if (!detectorPromise) {
    detectorPromise = (async () => {
      const vision = await FilesetResolver.forVisionTasks(MP_WASM_URL);
      const detector = await FaceDetector.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: MP_MODEL_URL,
          delegate: "GPU",
        },
        runningMode: "VIDEO",
        minDetectionConfidence: minConfidence,
      });
      console.log("[Preloader] MediaPipe VIDEO detector ready");
      await browserModelWarmupMayRun();
      primeVideoTask(detector, "MediaPipe VIDEO detector");
      return detector;
    })();
  }
  return detectorPromise;
}

export function resetLandmarkerPromise(): void {
  landmarkerPromise = null;
}

export function getOrCreateFaceLandmarker(minConfidence = 0.45): Promise<FaceLandmarker> {
  if (!landmarkerPromise) {
    landmarkerPromise = (async () => {
      const vision = await FilesetResolver.forVisionTasks(MP_WASM_URL);
      const landmarker = await FaceLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: MP_FACE_LANDMARKER_URL,
          delegate: "GPU",
        },
        runningMode: "VIDEO",
        numFaces: 4,
        minFaceDetectionConfidence: minConfidence,
        minFacePresenceConfidence: minConfidence,
        minTrackingConfidence: 0.5,
        outputFaceBlendshapes: false,
        outputFacialTransformationMatrixes: true,
      });
      console.log("[Preloader] MediaPipe FaceLandmarker VIDEO model ready");
      // The detection hook runs the landmarker first on every frame and only
      // falls back to the detector, so this is the model the first face hits.
      await browserModelWarmupMayRun();
      primeVideoTask(landmarker, "MediaPipe FaceLandmarker");
      return landmarker;
    })();
  }
  return landmarkerPromise;
}

// IMAGE mode detector (for enrollment: upload, webcam capture, camera capture, video)
export interface ImageDetectorState {
  detector: FaceDetector | null;
  status: "idle" | "loading" | "loaded" | "error";
  error: string | null;
  backend: string;
}

let _imageDetectorState: ImageDetectorState = { detector: null, status: "idle", error: null, backend: "" };
let _imageDetectorPromise: Promise<FaceDetector> | null = null;

export function getImageDetectorState(): ImageDetectorState {
  return _imageDetectorState;
}

export function getOrCreateImageDetector(minConfidence = 0.2): Promise<FaceDetector> {
  if (_imageDetectorPromise) return _imageDetectorPromise;
  _imageDetectorState = { ..._imageDetectorState, status: "loading", error: null };

  _imageDetectorPromise = (async () => {
    try {
      const vision = await FilesetResolver.forVisionTasks(MP_WASM_URL);
      const detector = await FaceDetector.createFromOptions(vision, {
        baseOptions: { modelAssetPath: MP_MODEL_URL, delegate: "GPU" },
        runningMode: "IMAGE",
        minDetectionConfidence: minConfidence,
      });
      _imageDetectorState = { detector, status: "loaded", error: null, backend: "WebGL/WASM (GPU delegate)" };
      console.log("[Preloader] MediaPipe IMAGE detector ready");
      return detector;
    } catch (gpuErr: any) {
      // Fallback to CPU
      try {
        const vision = await FilesetResolver.forVisionTasks(MP_WASM_URL);
        const detector = await FaceDetector.createFromOptions(vision, {
          baseOptions: { modelAssetPath: MP_MODEL_URL },
          runningMode: "IMAGE",
          minDetectionConfidence: minConfidence,
        });
        _imageDetectorState = { detector, status: "loaded", error: null, backend: "WASM (CPU fallback)" };
        console.log("[Preloader] MediaPipe IMAGE detector ready (CPU fallback)");
        return detector;
      } catch (cpuErr: any) {
        const msg = cpuErr?.message || String(cpuErr);
        _imageDetectorState = { detector: null, status: "error", error: msg, backend: "" };
        _imageDetectorPromise = null; // allow retry
        throw cpuErr;
      }
    }
  })();
  return _imageDetectorPromise;
}

// IMAGE mode face mesh, to confirm a face found only up close in a photo
// (lib/tiledFaceDetection): the backs of heads and patterns the detector
// takes for faces have no face for it to fit.
let _imageLandmarkerPromise: Promise<FaceLandmarker> | null = null;

export function getOrCreateImageLandmarker(): Promise<FaceLandmarker> {
  if (_imageLandmarkerPromise) return _imageLandmarkerPromise;
  const create = async (delegate?: "GPU") => {
    const vision = await FilesetResolver.forVisionTasks(MP_WASM_URL);
    return FaceLandmarker.createFromOptions(vision, {
      baseOptions: { modelAssetPath: MP_FACE_LANDMARKER_URL, ...(delegate ? { delegate } : {}) },
      runningMode: "IMAGE",
      numFaces: 1,
      minFaceDetectionConfidence: 0.3,
      minFacePresenceConfidence: 0.5,
    });
  };
  _imageLandmarkerPromise = create("GPU")
    .catch(() => create())
    .catch((e) => {
      _imageLandmarkerPromise = null; // allow retry
      throw e;
    });
  return _imageLandmarkerPromise;
}

// ─── Provider Status Cache ───

export type InferenceProvider = "huggingface" | "fastapi" | "disabled" | "checking";

interface ProviderCache {
  provider: InferenceProvider;
  message: string;
  ready: boolean;
  /** The recognition engine the server runs, when it says (see engineInfo). */
  engine: EngineInfo | null;
}

const providerCache: ProviderCache = {
  provider: "checking",
  message: "",
  ready: false,
  engine: null,
};

export function getCachedProvider(): ProviderCache {
  return providerCache;
}

let providerStatusLoad: Promise<void> | null = null;

/** The provider status, once the startup check has answered (starting it if need be). */
export async function whenProviderKnown(): Promise<ProviderCache> {
  await preloadProviderStatus();
  return providerCache;
}

function preloadProviderStatus(): Promise<void> {
  providerStatusLoad ??= loadProviderStatus();
  return providerStatusLoad;
}

async function loadProviderStatus(): Promise<void> {
  if (isOfflineMode) {
    // In offline mode, the local server IS the provider
    providerCache.provider = "fastapi";
    providerCache.message = "Local offline inference server";
    try {
      const res = await fetch(`${FUNC_URL}/health`, { headers: await getApiHeaders() });
      if (res.ok) providerCache.engine = parseEngineInfo((await res.json())?.recognition);
    } catch {
      // The engine's name is only shown; recognition does not wait on it.
    }
    providerCache.ready = true;
    console.log("[Preloader] Offline mode — using local inference server");
    return;
  }
  try {
    const res = await fetch(`${FUNC_URL}/provider-status`, {
      headers: { apikey: ANON_KEY },
    });
    const data = await res.json();
    providerCache.provider = data.provider as InferenceProvider;
    providerCache.message = data.message || "";
    providerCache.engine = parseEngineInfo(data.engine);
    providerCache.ready = true;
    console.log(`[Preloader] Provider: ${providerCache.provider} — ${providerCache.message}`);
    // Fire warmup as soon as we know a backend is configured.
    // This pays the cold-start cost up-front so the first verification
    // doesn't take 30–60s waiting for the model to wake.
    if (providerCache.provider !== "disabled") {
      warmupInferenceBackend();
    }
  } catch (e) {
    console.warn("[Preloader] Provider check failed:", e);
    providerCache.provider = "disabled";
    providerCache.message = "Could not reach inference backend.";
    providerCache.ready = true;
  }
}

// ─── Inference backend warmup ───
// HuggingFace / Cloudflare / Azure inference endpoints scale to zero when idle.
// The first request after idle takes 30–60s; subsequent ones are ~200ms.
// We hit /warmup on app startup and again every 4 minutes to keep it hot.

let warmupInFlight = false;
let warmupTimer: number | null = null;
const WARMUP_INTERVAL_MS = 4 * 60 * 1000; // 4 min — shorter than typical scale-to-zero idle

export function warmupInferenceBackend(): Promise<void> {
  if (isOfflineMode) return Promise.resolve();
  if (warmupInFlight) return Promise.resolve();
  warmupInFlight = true;
  const t0 = performance.now();
  return fetch(`${FUNC_URL}/warmup`, { headers: { apikey: ANON_KEY } })
    .then((r) => r.json())
    .then((data) => {
      const ms = Math.round(performance.now() - t0);
      console.log(`[Preloader] Inference warmup (${data.provider}): ${data.warmed ? "ok" : "skipped"} in ${ms}ms`);
    })
    .catch((e) => console.warn("[Preloader] Warmup failed:", e))
    .finally(() => { warmupInFlight = false; });
}

// ─── Deep warmup: full extract-embedding → identify pipeline ───
// The lightweight /warmup hits the embed endpoint with a tiny no-face JPEG.
// Many providers (HF/CF) shortcut on "no face" and never load the ArcFace
// weights, so the FIRST real verification still pays the cold start.
// Deep warmup posts a synthetic face-like 128×128 image so SCRFD + ArcFace
// fully load, then runs /identify with the result to JIT the Postgres
// identify_face RPC. After this, the first real match is near-instant.

let deepWarmupDone = false;
let deepWarmupInFlight: Promise<void> | null = null;

function buildSyntheticFaceDataUrl(): string | null {
  try {
    const c = document.createElement("canvas");
    c.width = 128;
    c.height = 128;
    const ctx = c.getContext("2d");
    if (!ctx) return null;
    // Skin background
    ctx.fillStyle = "#d8b48a";
    ctx.fillRect(0, 0, 128, 128);
    // Face oval shading
    const grad = ctx.createRadialGradient(64, 70, 10, 64, 70, 64);
    grad.addColorStop(0, "#e9c6a0");
    grad.addColorStop(1, "#a07a55");
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.ellipse(64, 70, 46, 58, 0, 0, Math.PI * 2);
    ctx.fill();
    // Eyes
    ctx.fillStyle = "#ffffff";
    ctx.beginPath(); ctx.ellipse(46, 60, 8, 5, 0, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.ellipse(82, 60, 8, 5, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#1b1b1b";
    ctx.beginPath(); ctx.arc(46, 60, 3, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(82, 60, 3, 0, Math.PI * 2); ctx.fill();
    // Brows
    ctx.strokeStyle = "#3a2a1a"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(38, 50); ctx.lineTo(54, 48); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(74, 48); ctx.lineTo(90, 50); ctx.stroke();
    // Nose
    ctx.strokeStyle = "#7a5a3a"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(64, 65); ctx.lineTo(60, 82); ctx.lineTo(68, 82); ctx.stroke();
    // Mouth
    ctx.strokeStyle = "#7a2a2a"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(64, 95, 10, 0.1, Math.PI - 0.1); ctx.stroke();
    return c.toDataURL("image/jpeg", 0.85);
  } catch {
    return null;
  }
}

export function deepWarmupPipeline(): Promise<void> {
  if (isOfflineMode) return Promise.resolve();
  if (deepWarmupDone) return Promise.resolve();
  if (deepWarmupInFlight) return deepWarmupInFlight;

  deepWarmupInFlight = (async () => {
    const t0 = performance.now();
    try {
      const image = buildSyntheticFaceDataUrl();
      if (!image) return;
      // /extract-embedding requires a valid JWT. If the user is not signed in
      // yet (e.g. on the /login screen), skip the deep warmup — it will fire
      // again after auth settles via preloadTenantData().
      const { data: { session } } = await supabase.auth.getSession().catch(() => ({ data: { session: null } } as any));
      if (!session?.access_token) {
        deepWarmupInFlight = null;
        return;
      }
      const embedHeaders: Record<string, string> = {
        "Content-Type": "application/json",
        apikey: ANON_KEY,
        Authorization: `Bearer ${session.access_token}`,
      };

      const embedRes = await fetch(`${FUNC_URL}/extract-embedding`, {
        method: "POST",
        headers: embedHeaders,
        body: JSON.stringify({ image }),
      });
      let embedding: number[] | null = null;
      if (embedRes.ok) {
        const data = await embedRes.json().catch(() => null);
        if (data && Array.isArray(data.embedding)) embedding = data.embedding;
      }

      const ms = Math.round(performance.now() - t0);
      console.log(`[Preloader] Deep pipeline warmup done in ${ms}ms (embedding=${embedding ? "ok" : "none"})`);
      deepWarmupDone = true;
    } catch (e) {
      console.warn("[Preloader] Deep warmup failed:", e);
    } finally {
      deepWarmupInFlight = null;
    }
  })();
  return deepWarmupInFlight;
}

/** Start a background timer that re-warms the inference backend periodically. */
export function startWarmupKeepAlive(): void {
  if (isOfflineMode) return;
  if (warmupTimer != null) return;
  warmupTimer = setInterval(() => {
    if (providerCache.ready && providerCache.provider !== "disabled") {
      warmupInferenceBackend();
    }
  }, WARMUP_INTERVAL_MS) as unknown as number;
}

// ─── Enrolled Count Cache ───

interface EnrolledCache {
  count: number;
  ready: boolean;
}

const enrolledCaches = new Map<string, EnrolledCache>();

export function getCachedEnrolledCount(tenantId: string): EnrolledCache {
  return enrolledCaches.get(tenantId) || { count: 0, ready: false };
}

export async function preloadEnrolledCount(tenantId: string): Promise<void> {
  if (!tenantId) return;
  try {
    if (isOfflineMode) {
      const res = await fetch(`${FUNC_URL}/enrolled-count?tenant_id=${tenantId}`);
      const data = await res.json();
      const count = data.count ?? 0;
      enrolledCaches.set(tenantId, { count, ready: true });
    } else {
      // A count, not a list: /persons/search returns at most 20 people, so the
      // count read 20 for any larger gallery, and it downloaded them every 15 s.
      const { count, error } = await supabase
        .from("persons")
        .select("id", { count: "exact", head: true })
        .eq("tenant_id", tenantId)
        .eq("status", "enrolled");
      if (error) throw error;
      enrolledCaches.set(tenantId, { count: count ?? 0, ready: true });
    }
    console.log(`[Preloader] ${enrolledCaches.get(tenantId)?.count} enrolled persons for tenant ${tenantId}`);
  } catch {
    enrolledCaches.set(tenantId, { count: 0, ready: true });
  }
}

// ─── Master Preload ───

let preloadStarted = false;

/**
 * Call once at app startup. Kicks off MediaPipe model download,
 * provider status check, etc. in parallel. Does NOT block rendering.
 */
export function startPreload(): void {
  if (preloadStarted) return;
  preloadStarted = true;
  console.log("[Preloader] Starting global preload…");

  // Fire and forget — all run in parallel
  getOrCreateDetector(0.3).catch((e) =>
    console.warn("[Preloader] MediaPipe preload failed:", e)
  );
  getOrCreateFaceLandmarker(0.45).catch((e) =>
    console.warn("[Preloader] FaceLandmarker preload failed:", e)
  );
  preloadProviderStatus();
  // On-premise builds have no sign-in — the app starting is the session
  // starting — so everything the camera's first match depends on is warmed
  // here: the engine, and the gallery count the status line shows.
  if (isOfflineMode) {
    warmupOfflinePipeline("default");
    preloadEnrolledCount("default");
  }
  prefetchVerificationPage();
  startWarmupKeepAlive();
  // Kick lightweight warmup immediately (don't wait for provider-status).
  warmupInferenceBackend();
  // Schedule deep warmup shortly after — this fully primes detect+embed+RPC
  // so the very first user match is near-instant.
  setTimeout(() => { deepWarmupPipeline(); }, 1500);
}

/**
 * Download the Verification page's code ahead of the first visit, when the
 * browser is idle. It is the heaviest page (the camera tile, the detection
 * overlay, the recognition loop), and opening it otherwise waits on that.
 */
let verificationPrefetched = false;
export function prefetchVerificationPage(): void {
  if (verificationPrefetched || typeof window === "undefined") return;
  verificationPrefetched = true;
  const load = () => {
    import("@/pages/Verification").catch(() => {
      verificationPrefetched = false; // a later call may retry
    });
  };
  if ("requestIdleCallback" in window) window.requestIdleCallback(load, { timeout: 3000 });
  else setTimeout(load, 1500);
}

/**
 * Preload tenant-specific data (enrolled count). Call when tenant is known.
 */
export function preloadTenantData(tenantId: string): void {
  if (!tenantId || enrolledCaches.has(tenantId)) return;
  preloadEnrolledCount(tenantId);
  warmupIdentifyRpc(tenantId);
  // Retry deep pipeline warmup now that auth is available.
  deepWarmupPipeline();
}

// ─── Postgres identify_face RPC warmup ───
// The first /identify call after Postgres goes idle re-plans the SECURITY
// DEFINER function and reads the gallery's pages back into memory. Fire a
// dummy /identify with a random unit vector and an impossible threshold, so
// the search runs end to end over the gallery and returns nothing. (A zero
// vector no longer works: identify_face refuses it before reading anything.)
// log: false, so it leaves no event behind.

const identifyWarmupDone = new Set<string>();

export function warmupIdentifyRpc(tenantId: string): Promise<void> {
  if (isOfflineMode) return Promise.resolve();
  if (!tenantId || identifyWarmupDone.has(tenantId)) return Promise.resolve();
  identifyWarmupDone.add(tenantId);

  return (async () => {
    const t0 = performance.now();
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) {
        // Not authenticated yet — allow a retry on the next call.
        identifyWarmupDone.delete(tenantId);
        return;
      }
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        apikey: ANON_KEY,
        Authorization: `Bearer ${session.access_token}`,
      };
      // Threshold 1.01: no cosine reaches it, so nothing matches.
      const raw = Array.from({ length: 512 }, () => Math.random() - 0.5);
      const norm = Math.hypot(...raw);
      const embedding = raw.map((v) => v / norm);
      const res = await fetch(`${FUNC_URL}/identify`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          tenant_id: tenantId,
          embedding,
          threshold: 1.01,
          limit: 1,
          log: false,
        }),
      });
      const ms = Math.round(performance.now() - t0);
      if (!res.ok) {
        // 401/403 means we should retry once auth settles
        if (res.status === 401 || res.status === 403) {
          identifyWarmupDone.delete(tenantId);
        }
        console.warn(`[Preloader] identify_face warmup ${res.status} in ${ms}ms`);
        return;
      }
      console.log(`[Preloader] identify_face RPC warmed in ${ms}ms`);
    } catch (e) {
      identifyWarmupDone.delete(tenantId);
      console.warn("[Preloader] identify_face warmup failed:", e);
    }
  })();
}

// ─── Offline (on-premise) pipeline warmup ───
//
// Every warmup above short-circuits in offline mode, which left the on-prem
// build with no warmup at all: the first webcam frame paid the full ONNX cold
// start (SCRFD detector + ArcFace weights + the gallery embedding cache), and
// that is the multi-second gap between "camera is live" and "first match".
//
// This posts one synthetic face through /identify-frame — the exact endpoint
// the webcam path uses — so the models and the gallery cache are already
// resident by the time a real face arrives. identify-frame is read-only: it
// detects, embeds and searches, but writes no events, so warming it leaves no
// trace in the event history.

let offlineWarmupDone = false;
let offlineWarmupInFlight: Promise<void> | null = null;

/**
 * "ready" once the inference server reports a resident recogniser that is up,
 * waiting while it starts; "starting" if it is still loading when the wait
 * runs out (a cold boot can take minutes on a slow disk); "other" for an
 * engine that loads on first use, or a server that does not say.
 */
async function waitForResidentEngine(timeoutMs = 60_000): Promise<"ready" | "starting" | "other"> {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    try {
      const res = await fetch(`${FUNC_URL}/health`, { headers: await getApiHeaders() });
      if (!res.ok) return "other";
      const recognition = (await res.json())?.recognition;
      if (recognition?.engine !== "ayonix") return "other";
      if (recognition.state === "ready") return "ready";
      if (recognition.state !== "starting") return "other";
    } catch {
      return "other";
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return "starting";
}

export function warmupOfflinePipeline(tenantId = "default"): Promise<void> {
  if (!isOfflineMode) return Promise.resolve();
  if (offlineWarmupDone) return Promise.resolve();
  if (offlineWarmupInFlight) return offlineWarmupInFlight;

  offlineWarmupInFlight = (async () => {
    const t0 = performance.now();
    try {
      // The Ayonix engine is loaded by the server when it starts and stays
      // resident, so warming it means confirming it is up — never pushing a
      // synthetic face through it. That costs a second or more of engine
      // time producing nothing, and the engine is one shared resource: an
      // operator who opens the camera meanwhile has their first real face
      // queued behind it, which is what made the first match slow to appear.
      const engine = await waitForResidentEngine();
      if (engine === "ready") {
        offlineWarmupDone = true;
        console.log(`[Preloader] Recognition engine ready (resident) — confirmed in ${Math.round(performance.now() - t0)}ms`);
        return;
      }
      if (engine === "starting") {
        // It is loading itself and will be up without our help; a synthetic
        // face now would only queue behind it. Not marked done, so the next
        // warm-up (opening Verification, starting the camera) checks again.
        console.log("[Preloader] Recognition engine still starting — not warming it");
        return;
      }

      // ArcFace, or a server too old to report its engine: its ONNX sessions
      // load on first use, so one real pass through the pipeline warms them.
      const frameImage = buildSyntheticFaceDataUrl();
      if (!frameImage) return;
      const res = await fetch(`${FUNC_URL}/identify-frame`, {
        method: "POST",
        headers: await getApiHeaders(),
        body: JSON.stringify({
          sourceType: "WEB_CAMERA",
          tenant_id: tenantId,
          camera_id: null,
          frameImage,
          isMirrored: false,
          mirrorPreviewOnly: true,
          originalFrameSize: { width: 128, height: 128 },
          displaySize: { width: 128, height: 128 },
        }),
      });
      const ms = Math.round(performance.now() - t0);
      if (!res.ok) {
        console.warn(`[Preloader] Offline pipeline warmup ${res.status} in ${ms}ms`);
        return;
      }
      offlineWarmupDone = true;
      console.log(`[Preloader] Offline recognition pipeline warmed in ${ms}ms`);
    } catch (e) {
      console.warn("[Preloader] Offline pipeline warmup failed:", e);
    } finally {
      offlineWarmupInFlight = null;
    }
  })();
  return offlineWarmupInFlight;
}

/**
 * Warm whichever recognition backend this build talks to.
 *
 * Call this as early as the user's intent is clear (opening Verification) —
 * not when the camera turns on — so the cold start overlaps with the camera
 * permission prompt and stream negotiation instead of delaying the first match.
 */
export function warmupRecognitionPipeline(tenantId: string): void {
  if (isOfflineMode) {
    warmupOfflinePipeline(tenantId || "default");
    return;
  }
  warmupInferenceBackend();
  deepWarmupPipeline();
  if (tenantId) warmupIdentifyRpc(tenantId);
}
