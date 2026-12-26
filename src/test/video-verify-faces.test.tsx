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
import { act, fireEvent, render, screen, within } from "@testing-library/react";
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
  // These are about finding faces as the video plays: Pre-process off.
  fireEvent.click(screen.getByTestId("verify-video-preprocess"));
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

  it("draws a sure face plainly, without a label, until the server answers; one it is unsure of not at all", async () => {
    // Reported: "show only real face drawing (what is blue?)", then "many
    // faces are missed out": the server takes a second for each.
    recognise.mockImplementation(() => new Promise(() => {}));
    const clip = await loadClip();
    await clip.showFrame(1, [{ ...face(100, 200), score: 0.9 }, { ...face(600, 100), score: 0.65 }]);
    const strokes: unknown[][] = [];
    ctx2d.strokeRect = (...a: unknown[]) => { strokes.push(a); };
    const canvas = screen.getByTestId("verify-video-overlay") as HTMLCanvasElement;
    Object.defineProperty(canvas, "clientWidth", { configurable: true, value: 640 });
    Object.defineProperty(canvas, "clientHeight", { configurable: true, value: 360 });
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    const labels: unknown[][] = [];
    ctx2d.fillText = (...a: unknown[]) => { labels.push(a); };
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    expect(strokes.at(-1)).toEqual([50, 100, 60, 60]);
    expect(new Set(strokes.map((s) => s[0]))).toEqual(new Set([50]));
    expect(labels).toEqual([]);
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

  it("never takes the next person where a face was lost for the same one", async () => {
    const calibration = { mu: 0.1, sd: 0.1, A: 2, B: 1.4, gate: 0.3391 };
    const probes = [[1, 0, 0], [0.05, 1, 0]];
    let n = 0;
    recognise.mockImplementation(async () => ({ status: "nomatch", probe: { embedding: probes[n++], calibration } }));
    const clip = await loadClip();
    await clip.showFrame(1, [face(100, 200)]);
    await clip.showFrame(1.3, []);
    await clip.showFrame(1.8, [face(104, 200)]);
    expect(recognise).toHaveBeenCalledTimes(2);
    expect(results()).toHaveLength(2);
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

describe("Video check: processed before it plays", () => {
  /** A clip whose player goes where it is told, `duration` seconds long. */
  async function openClip(duration = 1) {
    render(
      <I18nProvider>
        <VideoVerificationPanel active />
      </I18nProvider>,
    );
    const seeks: number[] = [];
    let now = 0;
    const define = (o: object, k: string, d: PropertyDescriptor) => Object.defineProperty(o, k, { configurable: true, ...d });
    fireEvent.change(screen.getByTestId("verify-video-file"), { target: { files: [new File(["x"], "street.mp4", { type: "video/mp4" })] } });
    const video = document.querySelector("video") as HTMLVideoElement;
    define(video, "videoWidth", { value: 1280 });
    define(video, "videoHeight", { value: 720 });
    define(video, "duration", { value: duration });
    define(video, "paused", { get: () => true });
    define(video, "currentTime", {
      get: () => now,
      set: (v: number) => { now = v; seeks.push(v); setTimeout(() => video.dispatchEvent(new Event("seeked")), 20); },
    });
    define(video, "readyState", { value: 4 });
    await act(async () => { video.dispatchEvent(new Event("loadeddata")); });
    return { video, seeks };
  }
  const settle = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

  it("has the switch on by default", () => {
    render(<I18nProvider><VideoVerificationPanel active /></I18nProvider>);
    expect(screen.getByRole("switch", { name: "Pre-process" })).toBeChecked();
  });

  it("goes through the whole video, then is ready to play from the start", async () => {
    detection.next = [face(100, 200)];
    const { video, seeks } = await openClip(1);
    expect(screen.getByTestId("verify-video-preparing")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Play" })).toBeDisabled();
    await settle(700);
    expect(screen.getByTestId("verify-video-ready")).toHaveTextContent("Ready to play");
    expect(screen.queryByTestId("verify-video-preparing")).toBeNull();
    expect(seeks.slice(0, 6).map((t) => +t.toFixed(2))).toEqual([0, 0.1, 0.2, 0.3, 0.4, 0.5]);
    expect(video.currentTime).toBe(0);
    expect(screen.getByRole("button", { name: "Play" })).toBeEnabled();
    expect(screen.getByText("Ada Lovelace")).toBeInTheDocument();
    expect(recognise).toHaveBeenCalledTimes(1);
    // Moving about in it afterwards looks for nothing: its faces are known.
    const looks = detection.sides.length;
    await act(async () => { video.currentTime = 0.5; await new Promise((r) => setTimeout(r, 60)); });
    expect(detection.sides).toHaveLength(looks);
  });

  it("waits for the server's answers before it is ready, and Play now does not", async () => {
    detection.next = [face(100, 200)];
    recognise.mockImplementation(() => new Promise(() => {}));
    await openClip(0.4);
    await settle(400);
    expect(screen.getByRole("status")).toHaveTextContent("Recognising faces: 1 left");
    expect(screen.queryByTestId("verify-video-ready")).toBeNull();
    fireEvent.click(screen.getByTestId("verify-video-play-now"));
    await settle(20);
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
    expect(screen.getByTestId("verify-video-ready")).toBeInTheDocument();
  });

  it("plays as before when its length is unknown, and says so", async () => {
    await openClip(Number.POSITIVE_INFINITY);
    await settle(20);
    expect(screen.getByRole("alert")).toHaveTextContent("could not be processed beforehand");
    expect(screen.getByRole("button", { name: "Play" })).toBeEnabled();
  });

  it("covers the player with one bar while it runs, whose clock stays at the start", async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    detection.next = [face(100, 200)];
    recognise.mockImplementation(() => new Promise(() => {}));
    const { video } = await openClip(0.4);
    await settle(400);
    await act(async () => { video.currentTime = 0.3; video.dispatchEvent(new Event("timeupdate")); });
    const bar = screen.getByRole("progressbar", { name: "Processing the video" });
    // The faces are found; none is recognised yet.
    expect(bar).toHaveAttribute("aria-valuenow", "70");
    expect(screen.getByTestId("verify-video-preparing").className).toContain("inset-0");
    expect(screen.getByText(/^00:00\.0 \/ 00:00\.4$/)).toBeInTheDocument();
    expect(screen.queryByTestId("verify-video-zoom")).toBeNull();
  });

  it("says so when this browser cannot save the video", async () => {
    detection.next = [];
    await openClip(0.3);
    await settle(300);
    fireEvent.click(screen.getByTestId("verify-video-save"));
    await settle(20);
    expect(screen.getByRole("alert")).toHaveTextContent("could not be saved in this browser");
    expect(screen.getByTestId("verify-video-save")).toBeEnabled();
  });
});

describe("Show people", () => {
  it("shows one picture a person, all their faces when chosen, and the moment of a face", async () => {
    const clip = await loadClip();
    await clip.showFrame(1, [face(100, 200), face(400, 210)]);
    await clip.showFrame(1.6, [face(104, 200), face(404, 210)]);
    await clip.showFrame(2.2, [face(108, 200), face(408, 210)]);
    fireEvent.click(screen.getByTestId("verify-show-people"));
    const people = within(screen.getByTestId("people-list")).getAllByRole("button");
    expect(people).toHaveLength(2);
    // Someone recognised first.
    expect(people[0]).toHaveTextContent("Ada Lovelace");
    expect(people[0]).toHaveTextContent("3 faces");
    fireEvent.click(people[0]);
    const faces = within(screen.getByTestId("person-faces")).getAllByRole("button");
    expect(faces.map((f) => f.textContent)).toEqual(["00:01.0", "00:01.6", "00:02.2"]);
    fireEvent.click(faces[1]);
    expect(clip.video.currentTime).toBe(1.6);
    expect(screen.queryByTestId("people-gallery")).toBeNull();
  });
});

describe("Zoom", () => {
  it("zooms with the wheel, resets, and leaves the page to scroll when all is showing", async () => {
    const { video } = await loadClip();
    video.parentElement!.getBoundingClientRect = () => ({ left: 0, top: 0, width: 640, height: 360 }) as DOMRect;
    const turn = (deltaY: number) => {
      const e = new WheelEvent("wheel", { deltaY, clientX: 320, clientY: 180, bubbles: true, cancelable: true });
      act(() => { video.dispatchEvent(e); });
      return e.defaultPrevented;
    };
    expect(turn(100)).toBe(false);
    expect(turn(-100)).toBe(true);
    expect(turn(-200)).toBe(true);
    const reset = screen.getByRole("button", { name: "Show the whole picture" });
    expect(reset).toHaveTextContent("1.8×");
    fireEvent.click(reset);
    expect(reset).toHaveTextContent("1.0×");
    // A double click where there is no face: closer there, and back.
    fireEvent.doubleClick(video, { clientX: 100, clientY: 100 });
    expect(reset).toHaveTextContent("2.5×");
    fireEvent.doubleClick(video, { clientX: 100, clientY: 100 });
    expect(reset).toHaveTextContent("1.0×");
  });
});
