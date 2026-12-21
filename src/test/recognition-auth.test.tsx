/**
 * Matching right after signing in.
 *
 * The Verification page is prefetched while the login page is still showing,
 * and the recognition loop cached the request headers it got then, without a
 * user, for 30 seconds. Every match request in the first half-minute after
 * signing in was refused (401), so opening Verification straight after login
 * recognised nobody for up to 30 seconds.
 *
 * A module of its own: the header cache is module state, and this has to
 * start from the moment the module is loaded signed out.
 */
import { renderHook, act } from "@testing-library/react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { useRef } from "react";
import type { DetectedFace } from "@/types/verification";

const session = vi.hoisted(() => ({ token: null as string | null, listeners: [] as (() => void)[] }));

vi.mock("@/lib/offlineMode", () => ({ isOfflineMode: false, API_BASE: "" }));
vi.mock("@/contexts/TenantContext", () => ({ useTenant: () => ({ currentTenant: { id: "tenant-1" } }) }));
vi.mock("@/stores/settingsStore", () => ({
  useSettings: () => ({ settings: { recognitionEnabled: true, recognitionFps: 5, matchThreshold: 0.48 } }),
}));
vi.mock("@/lib/preloader", () => ({
  holdBrowserModelWarmup: () => () => {},
  getCachedProvider: () => ({ ready: true, provider: "fastapi", message: "" }),
  getCachedEnrolledCount: () => ({ count: 5, ready: true }),
  preloadEnrolledCount: async () => {},
  warmupRecognitionPipeline: () => {},
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: session.token ? { access_token: session.token } : null } }),
      onAuthStateChange: (fn: () => void) => { session.listeners.push(fn); return { data: { subscription: { unsubscribe() {} } } }; },
    },
    from: () => ({ insert: () => ({ then: (f: (r: { error: null }) => void) => f({ error: null }) }) }),
    storage: { from: () => ({ upload: async () => ({ error: null }), createSignedUrl: async () => ({ data: null, error: null }) }) },
  },
}));
vi.mock("@/lib/apiAuth", () => ({
  getAuthHeadersOrPublic: async () => (session.token
    ? { "Content-Type": "application/json", apikey: "anon", Authorization: `Bearer ${session.token}` }
    : { "Content-Type": "application/json", apikey: "anon" }),
}));
vi.mock("@/hooks/usePersonThumbnail", () => ({ fetchPersonThumbnailUrl: async () => null, peekPersonThumbnailUrl: () => null }));
vi.mock("@/lib/identityThumbnail", () => ({ generateIdentityThumbnail: () => null, identityShot: () => null }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("right after signing in", () => {
  it("the first match request already carries the user's token", async () => {
    // Loaded while signed out, as the prefetch on the login page does.
    const { useWebcamRecognition } = await import("@/hooks/useWebcamRecognition");
    await act(async () => { await Promise.resolve(); });

    // Then the user signs in.
    session.token = "user-token";
    session.listeners.forEach((l) => l());

    const sent: (string | null)[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      sent.push(new Headers(init?.headers).get("Authorization"));
      return new Response(JSON.stringify({ no_face: true, embedding: null }), { status: 200 });
    }));
    // jsdom has no canvas: a context that accepts every call.
    const ctx2d = new Proxy({}, {
      get: (_t, key) => key === "getImageData"
        ? () => ({ data: new Uint8ClampedArray(160 * 160 * 4), width: 160, height: 160 })
        : () => {},
      set: () => true,
    });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => ctx2d) as never);
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/jpeg;base64,AAAA");
    const video = document.createElement("video");
    Object.defineProperty(video, "videoWidth", { value: 640 });
    Object.defineProperty(video, "videoHeight", { value: 480 });
    Object.defineProperty(video, "readyState", { value: 4 });

    const face = {
      trackId: "t1", bbox: { x: 0.4, y: 0.3, w: 0.2, h: 0.3 }, quality: 0.9, recognition: null,
      landmarks: { leftEye: { x: 0.45, y: 0.4 }, rightEye: { x: 0.55, y: 0.4 }, noseTip: { x: 0.5, y: 0.47 }, mouthLeft: { x: 0.46, y: 0.53 }, mouthRight: { x: 0.54, y: 0.53 } },
    } as DetectedFace;
    renderHook(() => {
      const facesRef = useRef<DetectedFace[]>([face]);
      const videoRef = useRef<HTMLVideoElement | null>(video);
      return useWebcamRecognition(videoRef, facesRef, { enabled: true });
    });
    for (let i = 0; i < 20; i++) await act(async () => { await Promise.resolve(); });

    expect(sent.length).toBeGreaterThan(0);
    expect(sent[0]).toBe("Bearer user-token");
  });
});
