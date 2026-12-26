/**
 * The live match path, made fast.
 *
 *  1. The engine gets a tight crop of the face (2.2 face sizes, the face at
 *     most 160 px), not the whole frame, which it used to scale up to 640x640
 *     and search again.
 *  2. The first match does not wait for the browser's face detector to load:
 *     until it reports a face, the engine finds the face in the whole frame.
 *  3. The loop records its own events (a match once per person, an unknown
 *     face once), so it tells the identify function not to write a row for
 *     every frame (log: false).
 *  4. While the camera's first frame is with the engine, the browser's face
 *     models wait to be warmed up: priming them holds the page's main thread,
 *     and the answer would otherwise wait behind it.
 *  5. An event's photo is cut from the frame the engine read, not a later one,
 *     and kept at its own size, sharp when the event is opened large.
 */
import { renderHook, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { useRef } from "react";
import type { DetectedFace } from "@/types/verification";

const inserts = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[] }));
const warmup = vi.hoisted(() => ({ events: [] as string[] }));
// The face's photo (identityShot): a canvas `side` px square when set, its
// taking recorded among the engine calls; none (null) otherwise.
const shots = vi.hoisted(() => ({ side: 0, order: [] as string[], sources: [] as unknown[] }));

vi.mock("@/lib/offlineMode", () => ({ isOfflineMode: false, API_BASE: "" }));
vi.mock("@/contexts/TenantContext", () => ({ useTenant: () => ({ currentTenant: { id: "tenant-1" } }) }));
vi.mock("@/stores/settingsStore", () => ({
  useSettings: () => ({ settings: { recognitionEnabled: true, recognitionFps: 5, matchThreshold: 0.48 } }),
}));
vi.mock("@/lib/preloader", () => ({
  holdBrowserModelWarmup: (maxMs: number) => {
    warmup.events.push(`hold ${maxMs}`);
    return () => warmup.events.push("release");
  },
  getCachedProvider: () => ({ ready: true, provider: "fastapi", message: "" }),
  getCachedEnrolledCount: () => ({ count: 5, ready: true }),
  preloadEnrolledCount: async () => {},
  warmupRecognitionPipeline: () => {},
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getSession: async () => ({ data: { session: null } }) },
    from: () => ({
      insert: (row: Record<string, unknown>) => {
        inserts.rows.push(row);
        return { then: (fn: (r: { error: null }) => void) => fn({ error: null }) };
      },
    }),
    storage: {
      from: () => ({
        upload: async () => ({ error: null }),
        createSignedUrl: async () => ({ data: { signedUrl: "https://x/y.jpg" }, error: null }),
      }),
    },
  },
}));
vi.mock("@/lib/apiAuth", () => ({ getAuthHeadersOrPublic: async () => ({ "Content-Type": "application/json" }) }));
vi.mock("@/hooks/usePersonThumbnail", () => ({
  fetchPersonThumbnailUrl: async () => null,
  peekPersonThumbnailUrl: () => null,
}));
vi.mock("@/lib/identityThumbnail", () => ({
  generateIdentityThumbnail: () => null,
  identityShot: (source: unknown) => {
    if (!shots.side) return null;
    shots.order.push("shot");
    shots.sources.push(source);
    const c = document.createElement("canvas");
    c.width = shots.side;
    c.height = shots.side;
    return c;
  },
}));

import { useWebcamRecognition, faceCropBox, faceInCrop, alignedFaceRead, CROP_FACE_SCALE, CROP_FACE_PX, FIRST_ANSWER_HOLD_MS } from "@/hooks/useWebcamRecognition";
import { TrackIdentities } from "@/lib/trackIdentities";

// jsdom has no canvas: record what would have been drawn and encoded.
const drawn: { w: number; h: number }[] = [];
beforeEach(() => {
  drawn.length = 0;
  inserts.rows.length = 0;
  warmup.events.length = 0;
  Object.assign(shots, { side: 0, order: [], sources: [] });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    return { drawImage: () => {}, getImageData: () => ({ data: new Uint8ClampedArray(4) }), putImageData: () => {} } as unknown as CanvasRenderingContext2D;
  } as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockImplementation(function (this: HTMLCanvasElement) {
    drawn.push({ w: this.width, h: this.height });
    return `data:image/jpeg;base64,${this.width}x${this.height}`;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function liveVideo(): HTMLVideoElement {
  const v = document.createElement("video");
  Object.defineProperty(v, "videoWidth", { value: 640 });
  Object.defineProperty(v, "videoHeight", { value: 480 });
  Object.defineProperty(v, "readyState", { value: 4 });
  return v;
}

const face: DetectedFace = {
  trackId: "t1",
  bbox: { x: 0.4, y: 0.3, w: 0.2, h: 0.3 },   // 128 x 144 px in a 640x480 frame
  landmarks: {
    leftEye: { x: 0.45, y: 0.4 }, rightEye: { x: 0.55, y: 0.4 }, noseTip: { x: 0.5, y: 0.47 },
    mouthLeft: { x: 0.46, y: 0.53 }, mouthRight: { x: 0.54, y: 0.53 },
  },
  quality: 0.9,
  recognition: null,
} as DetectedFace;

type Call = { path: string; body: Record<string, unknown> };
/**
 * The functions, as the engine answers: it reads the face where it was told
 * the face is (`face_box`), or, for a whole frame, where the face is in it;
 * `readsBeside` is a box elsewhere in the picture, the face it reads instead.
 */
function stubBackend(match: boolean, personId = "p1", readsBeside?: number[]) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url, "https://frs.test").pathname.replace(/.*verification-api/, "");
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    calls.push({ path, body });
    shots.order.push(path);
    const bbox = readsBeside ?? (Array.isArray(body.face_box) ? body.face_box : [200, 120, 330, 270]);
    const json = path === "/extract-embedding"
      ? { embedding: new Array(512).fill(0.044), no_face: false, bbox, confidence: 0.9, model_version: "arcface-v1.0" }
      : match
        ? { matches: [{ person_id: personId, display_name: "Ana", tags: ["Employee"], confidence: 0.77 }], top_match: { person_id: personId, display_name: "Ana", tags: ["Employee"], confidence: 0.77 } }
        : { matches: [], top_match: null };
    return new Response(JSON.stringify(json), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  return calls;
}

function useHarness(faces: DetectedFace[], video: HTMLVideoElement, identities?: TrackIdentities) {
  const facesRef = useRef<DetectedFace[]>(faces);
  const videoRef = useRef<HTMLVideoElement | null>(video);
  return useWebcamRecognition(videoRef, facesRef, { enabled: true, identities });
}

async function settle() {
  for (let i = 0; i < 20; i++) await act(async () => { await Promise.resolve(); });
}

/** Several passes of the loop (5 fps: one every 200 ms). */
async function runFor(ms: number) {
  await act(async () => { await new Promise((r) => setTimeout(r, ms)); });
  await settle();
}

describe("the crop the engine gets", () => {
  it("is a square about the face, the face at most 160 px, inside the frame", () => {
    const box = faceCropBox(640, 480, face.bbox)!;
    const faceSize = Math.max(0.2 * 640, 0.3 * 480);   // 144
    expect(box.side).toBe(Math.round(faceSize * CROP_FACE_SCALE));
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.side).toBeLessThanOrEqual(640);
    expect(box.y + box.side).toBeLessThanOrEqual(480);
    expect(box.outSide).toBe(box.side);                 // a 144 px face is not enlarged
  });

  it("scales a large face down to CROP_FACE_PX, and keeps the crop inside the frame at the edge", () => {
    const big = faceCropBox(1280, 720, { x: 0.8, y: 0.1, w: 0.3, h: 0.5 })!;   // 384 x 360 px, off the right edge
    expect(big.outSide).toBe(Math.round(big.side * (CROP_FACE_PX / 384)));
    expect(big.x + big.side).toBeLessThanOrEqual(1280);
    expect(big.side).toBeLessThanOrEqual(720);
  });

  it("refuses an empty frame or face", () => {
    expect(faceCropBox(0, 480, face.bbox)).toBeNull();
    expect(faceCropBox(640, 480, { x: 0, y: 0, w: 0, h: 0 })).toBeNull();
  });
});

describe("a box that is not on a face", () => {
  it("knows where the face is in its crop", () => {
    const box = faceCropBox(640, 480, face.bbox)!;
    const inCrop = faceInCrop(640, 480, face.bbox, box);
    expect(inCrop.x).toBeCloseTo(0.4 * 640 - box.x);
    expect(inCrop.y).toBeCloseTo(0.3 * 480 - box.y);
    expect(inCrop.width).toBeCloseTo(128);
    expect(inCrop.height).toBeCloseTo(144);
  });

  it("gets no name when the face the engine read is beside it, and its track loses the name it had", async () => {
    const identities = new TrackIdentities();
    identities.matched("t1", { personId: "p-beside", name: "Ana", category: "Employee", confidence: 0.99 } as never);
    // The engine reads a face in the corner of the crop: someone beside the box.
    const calls = stubBackend(true, "p-beside", [0, 0, 60, 60]);
    const { result } = renderHook(() => useHarness([{ ...face }], liveVideo(), identities));
    await runFor(250);
    const extract = calls.find((c) => c.path === "/extract-embedding")!;
    // Told where the face is.
    expect(extract.body.face_box).toHaveLength(4);
    // Nobody is looked up for the box, nothing is recorded, and the name is gone.
    expect(calls.filter((c) => c.path === "/identify")).toHaveLength(0);
    expect(inserts.rows).toHaveLength(0);
    expect(identities.get("t1")).toBeNull();
    expect(result.current.recognitionState.currentMatch).toBeNull();
  });

  it("is read in the aligned crop only on the face it was aligned on", () => {
    // The aligned crop puts the eyes at 48,56 and 112,56 of 160 pixels.
    expect(alignedFaceRead([20, 10, 140, 150])).toBe(true);
    expect(alignedFaceRead([100, 0, 160, 60])).toBe(false);
    expect(alignedFaceRead(undefined)).toBe(true);
  });
});

describe("the live loop", () => {
  it("matches the first frame without waiting for the browser's face detector", async () => {
    const calls = stubBackend(true);
    const { result } = renderHook(() => useHarness([], liveVideo()));
    await settle();
    const extract = calls.find((c) => c.path === "/extract-embedding");
    expect(extract, "the whole frame went to the engine").toBeTruthy();
    expect(String(extract!.body.image)).toContain("640x480");
    expect(result.current.recognitionState.status).toBe("matched");
    expect(result.current.recognitionState.currentMatch?.name).toBe("Ana");
  });

  it("sends a small face crop once the browser reports a face, and asks the function not to log the frame", async () => {
    const calls = stubBackend(true);
    renderHook(() => useHarness([face], liveVideo()));
    await settle();
    const extract = calls.find((c) => c.path === "/extract-embedding")!;
    const [w, h] = String(extract.body.image).split(",")[1].split("x").map(Number);
    expect(w).toBe(h);
    expect(w).toBeLessThanOrEqual(Math.round(144 * CROP_FACE_SCALE));
    const identify = calls.find((c) => c.path === "/identify")!;
    expect(identify.body.log).toBe(false);
  });

  it("records a match once, not every frame", async () => {
    // A person of its own: the 5 s per-person cooldown is module state, and
    // the tests above have just matched "p1".
    const calls = stubBackend(true, "p-once");
    renderHook(() => useHarness([face], liveVideo()));
    await runFor(900);
    expect(calls.filter((c) => c.path === "/identify").length).toBeGreaterThan(2);
    const matched = inserts.rows.filter((r) => r.matched === true);
    expect(matched).toHaveLength(1);
  });

  it("keeps the browser models' warm-up back until the first answer is on screen", async () => {
    stubBackend(true);
    const { result } = renderHook(() => useHarness([], liveVideo()));
    await settle();
    expect(result.current.recognitionState.currentMatch?.name).toBe("Ana");
    // Held when the camera went live; the answer is in, but React has yet
    // to paint it, so the hold lasts a moment longer.
    expect(warmup.events).toEqual([`hold ${FIRST_ANSWER_HOLD_MS}`]);
    await runFor(80);
    expect(warmup.events).toEqual([`hold ${FIRST_ANSWER_HOLD_MS}`, "release"]);
    await runFor(450); // later passes neither hold nor release again
    expect(warmup.events).toEqual([`hold ${FIRST_ANSWER_HOLD_MS}`, "release"]);
  });

  it("does not hold the warm-up when the browser already reports a face", async () => {
    stubBackend(true);
    renderHook(() => useHarness([face], liveVideo()));
    await runFor(250);
    expect(warmup.events).toEqual([]);
  });

  it("lets the warm-up go when the view closes before the engine answers", async () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
    const { unmount } = renderHook(() => useHarness([], liveVideo()));
    await settle();
    expect(warmup.events).toEqual([`hold ${FIRST_ANSWER_HOLD_MS}`]);
    unmount();
    expect(warmup.events).toEqual([`hold ${FIRST_ANSWER_HOLD_MS}`, "release"]);
  });

  it("cuts the event's photo from the frame the engine reads, and keeps it at its own size", async () => {
    shots.side = 300;
    const calls = stubBackend(true, "p-shot");
    renderHook(() => useHarness([face], liveVideo()));
    await runFor(250);
    // Taken from the video before the face went to the engine, not when it answered.
    expect(shots.sources[0]).toBeInstanceOf(HTMLVideoElement);
    expect(shots.order.indexOf("shot")).toBeGreaterThanOrEqual(0);
    expect(shots.order.indexOf("shot")).toBeLessThan(shots.order.indexOf("/extract-embedding"));
    // The event keeps the shot at its own size, not the 192 px list thumbnail.
    expect(inserts.rows.filter((r) => r.matched === true)).toHaveLength(1);
    expect(calls.filter((c) => c.path.endsWith("base64,300x300"))).toHaveLength(1);
  });

  it("without the browser's face, cuts the photo from the frame it sent whole", async () => {
    shots.side = 200;
    stubBackend(true, "p-frame");
    renderHook(() => useHarness([], liveVideo()));
    await runFor(100);
    const source = shots.sources[0] as HTMLCanvasElement;
    expect(source).toBeInstanceOf(HTMLCanvasElement);
    expect([source.width, source.height]).toEqual([640, 480]);
  });

  it("records an unknown face once", async () => {
    stubBackend(false);
    const { result } = renderHook(() => useHarness([face], liveVideo()));
    await runFor(900);
    expect(result.current.recognitionState.status).toBe("unknown");
    const unknown = inserts.rows.filter((r) => r.matched === false);
    expect(unknown).toHaveLength(1);
    expect(unknown[0].person_id).toBeNull();
  });
});
