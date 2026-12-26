/**
 * The video check finds every face in a frame, follows each, and recognises
 * each once.
 *
 * Reported: "only one face is detected in the video". Two people in the same
 * frame were merged into one result (an 8×8 picture hash took them for one
 * face), the same person a second later was listed again, and the browser's
 * detector only ever looked at the whole frame, where faces a few metres from
 * the camera are too small for it.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/contexts/I18nContext";
import type { FaceBox } from "@/lib/tiledFaceDetection";

const detection = vi.hoisted(() => ({ next: [] as FaceBox[], levels: [] as number[][], crowd: true, sides: [] as number[] }));
const recognise = vi.hoisted(() => vi.fn());

vi.mock("@/lib/offlineMode", () => ({ isOfflineMode: false }));
vi.mock("@/hooks/usePersonThumbnail", () => ({ usePersonThumbnail: (id: string | null) => ({ data: id ? "blob:enrolled-photo" : null }) }));
vi.mock("@/contexts/TenantContext", () => ({ useTenant: () => ({ currentTenant: { id: "t1" } }) }));
vi.mock("@/lib/preloader", () => ({
  warmupRecognitionPipeline: vi.fn(),
  getOrCreateImageDetector: vi.fn(async () => ({ detect: () => ({ detections: [] }) })),
  getOrCreateImageLandmarker: vi.fn(async () => ({ detect: () => ({ faceLandmarks: [] }) })),
}));
vi.mock("@/lib/tiledFaceDetection", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/tiledFaceDetection")>();
  return {
    ...real,
    detectFacesTiled: (_photo: unknown, _detector: unknown, opts: { levels?: number[] }) => {
      detection.levels.push(opts.levels ?? []);
      return { faces: detection.next, views: 1, threshold: 0.5, ms: 1 };
    },
  };
});
vi.mock("@/lib/crowdFaces", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/crowdFaces")>()),
  getCrowdDetector: async () => {
    if (!detection.crowd) throw new Error("no WebAssembly");
    return { detect: async (_f: unknown, side: number) => { detection.sides.push(side); return detection.next; } };
  },
}));
vi.mock("@/lib/videoVerify", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/videoVerify")>()),
  identifyCrop: recognise,
}));

import VideoVerificationPanel from "@/components/verification/VideoVerificationPanel";

const face = (x: number, y: number, width = 120): FaceBox => ({ x, y, width, height: width, score: 0.9, source: "photo" });

let ctx2d: Record<string, unknown>;

beforeEach(() => {
  detection.next = [];
  detection.levels = [];
  detection.crowd = true;
  detection.sides = [];
  recognise.mockReset();
  let n = 0;
  recognise.mockImplementation(async () => {
    n += 1;
    return n === 1
      ? { status: "match", match: { personId: "p1", name: "Ada Lovelace", confidence: 0.91, cosine: 0.6, tags: [] } }
      : { status: "nomatch" };
  });
  localStorage.clear();
  let url = 0;
  URL.createObjectURL = vi.fn(() => `blob:face-${++url}`);
  URL.revokeObjectURL = vi.fn();
  ctx2d = new Proxy({ measureText: () => ({ width: 40 }) } as Record<string, unknown>, {
    get: (target, prop: string) => (prop in target ? target[prop] : () => {}),
    set: (target, prop: string, value) => { target[prop] = value; return true; },
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => ctx2d) as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockImplementation(() => "data:image/jpeg;base64,AAAA");
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Load a clip and make the player report a decoded 1280×720 frame at `t`. */
async function loadClip(t = 1) {
  render(
    <I18nProvider>
      <VideoVerificationPanel active />
    </I18nProvider>,
  );
  const input = screen.getByTestId("verify-video-file");
  fireEvent.change(input, { target: { files: [new File(["x"], "street.mp4", { type: "video/mp4" })] } });
  const video = document.querySelector("video") as HTMLVideoElement;
  Object.defineProperty(video, "readyState", { configurable: true, value: 4 });
  Object.defineProperty(video, "videoWidth", { configurable: true, value: 1280 });
  Object.defineProperty(video, "videoHeight", { configurable: true, value: 720 });
  Object.defineProperty(video, "paused", { configurable: true, get: () => true });
  let now = t;
  Object.defineProperty(video, "currentTime", { configurable: true, get: () => now, set: (v: number) => { now = v; } });
  return {
    video,
    /** The player shows `at`, sought there (a still frame is looked at). */
    async showFrame(at: number, faces: FaceBox[]) {
      now = at;
      detection.next = faces;
      await act(async () => {
        video.dispatchEvent(new Event("seeked"));
        await new Promise((r) => setTimeout(r, 0));
      });
    },
  };
}

const results = () => screen.queryAllByRole("button", { name: /s$/ }).filter((b) => b.closest("[data-testid='verify-results']"));

describe("Video check: every face, each once", () => {
  it("lists two people in the same frame as two", async () => {
    const clip = await loadClip();
    await clip.showFrame(1, [face(100, 200), face(400, 210)]);
    expect(results()).toHaveLength(2);
    expect(recognise).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Ada Lovelace")).toBeInTheDocument();
    expect(screen.getByText("No match in the gallery")).toBeInTheDocument();
  });

  it("follows the same faces a moment later instead of listing them again", async () => {
    const clip = await loadClip();
    await clip.showFrame(1, [face(100, 200), face(400, 210)]);
    await clip.showFrame(1.5, [face(110, 202), face(395, 215)]);
    expect(results()).toHaveLength(2);
    expect(recognise).toHaveBeenCalledTimes(2);
    // Seen twice, half a second apart: one appearance each.
    expect(screen.getAllByText("1 occurrence")).toHaveLength(2);
  });

  it("recognises a newcomer who walks in", async () => {
    const clip = await loadClip();
    await clip.showFrame(1, [face(100, 200)]);
    await clip.showFrame(1.5, [face(105, 200), face(900, 300)]);
    expect(results()).toHaveLength(2);
    expect(recognise).toHaveBeenCalledTimes(2);
  });

  it("looks at a still frame as closely as the crowd detector can", async () => {
    const clip = await loadClip();
    await clip.showFrame(1, [face(100, 200)]);
    expect(detection.sides.at(-1)).toBe(1920);
    expect(detection.levels).toHaveLength(0);
  });

  it("falls back to the close-up looks, at every zoom level, where the crowd detector cannot load", async () => {
    detection.crowd = false;
    const clip = await loadClip();
    await clip.showFrame(1, [face(100, 200)]);
    expect(detection.levels.at(-1)).toEqual([2, 3, 4, 6, 8]);
    expect(results()).toHaveLength(1);
  });

  it("draws a face it is sure of before the server answers, and no doubtful one", async () => {
    // Reported: "majority of faces not found in video": a crowd takes the
    // server a second a face, and no box was drawn until it had answered.
    recognise.mockImplementation(() => new Promise(() => {}));
    const clip = await loadClip();
    await clip.showFrame(1, [{ ...face(100, 200), score: 0.9 }, { ...face(600, 100), score: 0.65 }]);
    const strokes: unknown[][] = [];
    ctx2d.strokeRect = (...a: unknown[]) => { strokes.push(a); };
    const canvas = screen.getByTestId("verify-video-overlay") as HTMLCanvasElement;
    Object.defineProperty(canvas, "clientWidth", { configurable: true, value: 640 });
    Object.defineProperty(canvas, "clientHeight", { configurable: true, value: 360 });
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    expect(strokes.length).toBeGreaterThan(0);
    expect(new Set(strokes.map((s) => s.join()))).toEqual(new Set(["50,100,60,60"]));
  });

  it("draws the faces over the video", async () => {
    const clip = await loadClip();
    expect(screen.getByTestId("verify-video-overlay")).toBeInTheDocument();
    await clip.showFrame(1, [face(100, 200)]);
    // The drawing loop runs on animation frames; give it one.
    const strokes: unknown[][] = [];
    ctx2d.strokeRect = (...a: unknown[]) => { strokes.push(a); };
    const canvas = screen.getByTestId("verify-video-overlay") as HTMLCanvasElement;
    Object.defineProperty(canvas, "clientWidth", { configurable: true, value: 640 });
    Object.defineProperty(canvas, "clientHeight", { configurable: true, value: 360 });
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    // 1280×720 into 640×360: half size.
    expect(strokes.at(-1)).toEqual([50, 100, 60, 60]);
  });

  it("lists a person once when they come back after being lost, by their template", async () => {
    // The engine's calibration for these probes: the match bar is its 1:1 gate.
    const calibration = { mu: 0.1, sd: 0.1, A: 2, B: 1.4, gate: 0.3391 };
    const unit = (v: number[]) => v.map((x) => x / Math.hypot(...v));
    const person = unit([1, 0.2, 0.1, 0]);
    const sameAgain = unit([0.95, 0.25, 0.1, 0.05]);
    const stranger = unit([0, 0.1, 1, 0.3]);
    const probes = [person, sameAgain, stranger];
    let n = 0;
    recognise.mockImplementation(async () => ({ status: "nomatch", probe: { embedding: probes[n++], calibration } }));
    const clip = await loadClip();
    await clip.showFrame(1, [face(100, 200)]);
    // Ten seconds later, somewhere else: too far to be followed, but the same face.
    await clip.showFrame(11, [face(800, 300)]);
    await clip.showFrame(12, [face(900, 100, 90)]);
    expect(recognise).toHaveBeenCalledTimes(3);
    expect(results()).toHaveLength(2);
    // The same face ten seconds apart: one result, two appearances.
    expect(screen.getByText("2 occurrences")).toBeInTheDocument();
  });

  it("does not list what the server found no face in", async () => {
    recognise.mockImplementation(async () => ({ status: "noface" }));
    const clip = await loadClip();
    await clip.showFrame(1, [face(100, 200)]);
    expect(recognise).toHaveBeenCalledTimes(1);
    expect(results()).toHaveLength(0);
  });

  it("draws and counts only faces the server confirmed, never a box it found no face in", async () => {
    // Reported: boxes over shelves and a sign, and "Faces seen: 36" for one
    // person walking away from the camera.
    recognise.mockImplementation(async () => ({ status: "noface" }));
    const clip = await loadClip();
    await clip.showFrame(1, [face(100, 200), face(600, 100)]);
    const strokes: unknown[][] = [];
    ctx2d.strokeRect = (...a: unknown[]) => { strokes.push(a); };
    const canvas = screen.getByTestId("verify-video-overlay") as HTMLCanvasElement;
    Object.defineProperty(canvas, "clientWidth", { configurable: true, value: 640 });
    Object.defineProperty(canvas, "clientHeight", { configurable: true, value: 360 });
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    expect(strokes).toHaveLength(0);
    expect(screen.getByTestId("verify-video-status").textContent).toMatch(/Faces seen\s*0/);
  });

  it("goes to the moment a result was first seen when it is clicked", async () => {
    const clip = await loadClip();
    await clip.showFrame(2.5, [face(100, 200)]);
    clip.video.currentTime = 7;
    act(() => results()[0].click());
    expect(clip.video.currentTime).toBe(2.5);
  });
});
