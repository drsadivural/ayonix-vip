/**
 * The browser's face models are primed (their GPU graph built, one inference
 * run) in a long synchronous stretch on the main thread. While the live view
 * waits on the camera's first answer, that priming waits, so the answer is not
 * stuck behind it. These tests pin the hold itself: it delays priming and
 * nothing else, it ends when released or after its cap, and a release
 * left over from an earlier hold cannot end a newer one.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mp = vi.hoisted(() => ({ primed: [] as string[] }));

vi.mock("@mediapipe/tasks-vision", () => {
  const task = (name: string) => ({ detectForVideo: () => { mp.primed.push(name); return {}; } });
  return {
    FilesetResolver: { forVisionTasks: async () => ({}) },
    FaceDetector: { createFromOptions: async () => task("detector") },
    FaceLandmarker: { createFromOptions: async () => task("landmarker") },
  };
});
vi.mock("@/integrations/supabase/client", () => ({ supabase: { auth: { getSession: async () => ({ data: { session: null } }) } } }));
vi.mock("@/lib/offlineMode", () => ({ isOfflineMode: false, API_BASE: "", getApiHeaders: () => ({}) }));
vi.mock("@/lib/backend", () => ({ SUPABASE_ANON_KEY: "anon", functionUrl: (n: string) => `https://frs.test/functions/v1/${n}` }));

import {
  holdBrowserModelWarmup, browserModelWarmupMayRun,
  getOrCreateDetector, getOrCreateFaceLandmarker, resetDetectorPromise, resetLandmarkerPromise,
} from "@/lib/preloader";

async function flush() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

beforeEach(() => {
  mp.primed.length = 0;
  resetDetectorPromise();
  resetLandmarkerPromise();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.useFakeTimers();
});
afterEach(() => {
  holdBrowserModelWarmup(0)(); // end any hold a failed test left open
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("holding the browser-model warm-up", () => {
  it("primes at once when nothing holds it", async () => {
    await getOrCreateDetector();
    await getOrCreateFaceLandmarker();
    expect(mp.primed).toEqual(["detector", "landmarker"]);
  });

  it("creates the models but primes neither until the hold is released", async () => {
    const release = holdBrowserModelWarmup(4000);
    let ready = 0;
    getOrCreateDetector().then(() => ready++);
    getOrCreateFaceLandmarker().then(() => ready++);
    await flush();
    expect(mp.primed).toEqual([]);
    expect(ready).toBe(0);
    release();
    await flush();
    expect(mp.primed.sort()).toEqual(["detector", "landmarker"]);
    expect(ready).toBe(2);
  });

  it("ends by itself after its cap, when the engine never answers", async () => {
    holdBrowserModelWarmup(4000);
    let ran = false;
    browserModelWarmupMayRun().then(() => { ran = true; });
    await vi.advanceTimersByTimeAsync(3999);
    expect(ran).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(ran).toBe(true);
  });

  it("shares one hold between two callers", async () => {
    const a = holdBrowserModelWarmup(4000);
    const b = holdBrowserModelWarmup(4000);
    let ran = false;
    browserModelWarmupMayRun().then(() => { ran = true; });
    b();
    await flush();
    expect(ran).toBe(true);
    a(); // already over: nothing happens
  });

  it("does not let a release from an earlier hold end a newer one", async () => {
    const stale = holdBrowserModelWarmup(100);
    await vi.advanceTimersByTimeAsync(100); // the first hold timed out
    const current = holdBrowserModelWarmup(4000);
    let ran = false;
    browserModelWarmupMayRun().then(() => { ran = true; });
    stale();
    await flush();
    expect(ran).toBe(false);
    current();
    await flush();
    expect(ran).toBe(true);
  });
});
