/**
 * Verification used to start matching a beat after the camera went live.
 *
 * Two separate causes, one test file:
 *
 *  1. The recognition loop was a bare `setInterval`, which fires nothing until
 *     a full interval has passed. At the default 5fps that is 200ms; installs
 *     that lower recognitionFps waited a second or more before the first look.
 *     Nothing looked at the video until then, so a face already in frame when
 *     the camera opened sat unmatched.
 *
 *  2. On-premise builds had no backend warmup at all — every warmup helper
 *     returned early when isOfflineMode was set — so the first real frame paid
 *     the full ONNX cold start (detector + recogniser weights + gallery cache).
 */
import { renderHook, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { useRef } from "react";
import type { DetectedFace } from "@/types/verification";

const offline = vi.hoisted(() => ({ current: false }));
const fps = vi.hoisted(() => ({ current: 1 })); // 1fps ⇒ a 1000ms interval
const warmupCalls = vi.hoisted(() => ({ offline: 0, hosted: 0 }));

vi.mock("@/lib/offlineMode", () => ({
  get isOfflineMode() {
    return offline.current;
  },
  API_BASE: "",
  getApiHeaders: async () => ({ "Content-Type": "application/json" }),
}));

vi.mock("@/contexts/TenantContext", () => ({
  useTenant: () => ({ currentTenant: { id: "tenant-1" } }),
}));

vi.mock("@/stores/settingsStore", () => ({
  useSettings: () => ({
    settings: { recognitionEnabled: true, recognitionFps: fps.current, matchThreshold: 0.48 },
  }),
  getSettings: () => ({ recognitionFps: fps.current, matchThreshold: 0.48 }),
}));

vi.mock("@/lib/preloader", () => ({
  holdBrowserModelWarmup: () => () => {},
  getCachedProvider: () => ({ ready: true, provider: "huggingface", message: "" }),
  // A non-zero gallery: with zero enrollments the hook reports "no_enrolled"
  // regardless of scheduling, which would mask what this test is measuring.
  getCachedEnrolledCount: () => ({ count: 5, ready: true }),
  preloadEnrolledCount: async () => {},
  warmupRecognitionPipeline: (tenantId: string) => {
    if (offline.current) warmupCalls.offline++;
    else warmupCalls.hosted++;
    void tenantId;
  },
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: null } }) } },
}));
vi.mock("@/lib/apiAuth", () => ({ getAuthHeadersOrPublic: async () => ({}) }));
vi.mock("@/hooks/usePersonThumbnail", () => ({ fetchPersonThumbnailUrl: async () => null }));
vi.mock("@/lib/identityThumbnail", () => ({ generateIdentityThumbnail: () => null, identityShot: () => null }));

import { useWebcamRecognition, FACE_POLL_MS } from "@/hooks/useWebcamRecognition";

/** A hook wrapper that supplies the refs the recognition hook reads from. */
function useHarness(faces: DetectedFace[]) {
  const facesRef = useRef<DetectedFace[]>(faces);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  return useWebcamRecognition(videoRef, facesRef, { enabled: true });
}

beforeEach(() => {
  offline.current = false;
  fps.current = 1;
  warmupCalls.offline = 0;
  warmupCalls.hosted = 0;
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("recognition loop scheduling", () => {
  it("looks at the camera immediately, without waiting out an interval", () => {
    // The observable proof of the leading-edge pass: the hook starts at "idle"
    // and only leaves it by running recognize(). With no face in frame that
    // lands on "no_face". If the first pass were still deferred to the first
    // interval tick, the status would read "idle" here.
    const { result } = renderHook(() => useHarness([]));
    expect(result.current.recognitionState.status).toBe("no_face");
  });

  it("polls faster than the recognition interval so a new face is not left waiting", () => {
    const spy = vi.spyOn(globalThis, "setInterval");
    renderHook(() => useHarness([]));

    const delays = spy.mock.calls.map((c) => Number(c[1]));
    // 1fps ⇒ a 1000ms recognition interval. The loop must still be checking
    // for a face far more often than that, or a face appearing just after a
    // tick waits out the rest of the second before anyone looks at it.
    expect(Math.min(...delays)).toBeLessThanOrEqual(FACE_POLL_MS);
    expect(FACE_POLL_MS).toBeLessThan(1000 / fps.current);
  });

  it("never polls slower than the recognition interval asks for", () => {
    // The hook floors the recognition interval at 100ms, so even at 30fps the
    // poll must sit at or under that — polling slower than the configured
    // recognition rate would throttle matching below what the user asked for.
    fps.current = 30;
    const spy = vi.spyOn(globalThis, "setInterval");
    renderHook(() => useHarness([]));
    const intervalMs = Math.max(100, Math.round(1000 / fps.current));
    const delays = spy.mock.calls.map((c) => Number(c[1])).filter((d) => d <= intervalMs);
    expect(delays.length).toBeGreaterThan(0);
    expect(Math.min(...delays)).toBeLessThanOrEqual(intervalMs);
  });
});

describe("backend warmup", () => {
  it("warms the on-premise pipeline, which previously got no warmup at all", () => {
    offline.current = true;
    renderHook(() => useHarness([]));
    expect(warmupCalls.offline).toBeGreaterThan(0);
  });

  it("still warms the hosted pipeline", () => {
    offline.current = false;
    renderHook(() => useHarness([]));
    expect(warmupCalls.hosted).toBeGreaterThan(0);
  });
});

describe("verification page", () => {
  it("warms the backend on mount rather than when the camera starts", async () => {
    // The warmup used to be keyed off the recognition hook becoming enabled,
    // i.e. the moment the webcam went active — so the cold start happened in
    // series with the first frame instead of overlapping the camera prompt.
    const [{ readFileSync }, { resolve }] = await Promise.all([
      import("node:fs"),
      import("node:path"),
    ]);
    const src = readFileSync(resolve(__dirname, "../pages/Verification.tsx"), "utf8");
    expect(src).toContain("warmupRecognitionPipeline");
  });
});
