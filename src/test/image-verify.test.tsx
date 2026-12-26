/**
 * Verification by image: every face in a photo, who it is among the people
 * enrolled, and the events it appears in.
 *
 * Asked for: "Add Image to Verification to show image-match for events,
 * enrolled db."
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { I18nProvider } from "@/contexts/I18nContext";
import type { FaceBox } from "@/lib/tiledFaceDetection";

const h = vi.hoisted(() => ({
  faces: [] as FaceBox[],
  identify: vi.fn(),
  search: vi.fn(),
}));

vi.mock("@/lib/offlineMode", () => ({ isOfflineMode: false, API_BASE: "", callApi: vi.fn() }));
vi.mock("@/contexts/TenantContext", () => ({ useTenant: () => ({ currentTenant: { id: "t1" } }) }));
vi.mock("@/hooks/usePersonThumbnail", () => ({ usePersonThumbnail: () => ({ data: null }) }));
vi.mock("@/lib/preloader", () => ({
  getOrCreateImageDetector: vi.fn(async () => ({ detect: () => ({ detections: [] }) })),
  getOrCreateImageLandmarker: vi.fn(async () => ({ detect: () => ({ faceLandmarks: [] }) })),
}));
vi.mock("@/lib/tiledFaceDetection", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tiledFaceDetection")>()),
  detectFacesTiled: () => ({ faces: h.faces, views: 1, threshold: 0.5, ms: 1 }),
}));
vi.mock("@/lib/videoVerify", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/videoVerify")>()),
  identifyCrop: h.identify,
}));
vi.mock("@/hooks/useEventRescan", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useEventRescan")>()),
  searchByTemplate: h.search,
}));
vi.mock("@/components/events/EventThumb", () => ({ EventThumb: () => <span data-testid="event-thumb" /> }));

import ImageVerificationPanel from "@/components/verification/ImageVerificationPanel";

const face = (x: number, y = 100, w = 120): FaceBox => ({ x, y, width: w, height: w, score: 0.9, source: "photo" });
const probe = { embedding: new Array(64).fill(0.1), calibration: null, modelVersion: "ayonix-frs-003" };

beforeEach(() => {
  h.faces = [];
  h.identify.mockReset();
  h.search.mockReset();
  URL.createObjectURL = vi.fn(() => "blob:photo");
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => ({ drawImage: () => {} })) as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockImplementation(() => "data:image/jpeg;base64,AAAA");
  // jsdom loads no images: a photo 1280 x 720 that loads at once.
  vi.stubGlobal("Image", class {
    naturalWidth = 1280;
    naturalHeight = 720;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    set src(_v: string) {
      setTimeout(() => this.onload?.(), 0);
    }
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function choosePhoto() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <I18nProvider>
        <ImageVerificationPanel />
      </I18nProvider>
    </QueryClientProvider>,
  );
  const input = screen.getByTestId("verify-image-file");
  await act(async () => {
    fireEvent.change(input, { target: { files: [new File(["x"], "group.jpg", { type: "image/jpeg" })] } });
  });
  for (let i = 0; i < 10; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

describe("Image check", () => {
  it("finds every face, says who each is among the enrolled, and lists the events each appears in", async () => {
    h.faces = [face(700), face(100)];
    h.identify.mockImplementation(async (_img: string, _t: string, _c: number, at: { box: { x: number } }) =>
      at.box.x > 0 && h.identify.mock.calls.length === 1
        ? { status: "match", match: { personId: "p1", name: "Ada Lovelace", confidence: 0.93, cosine: 0.61, tags: [] }, probe }
        : { status: "nomatch", probe });
    h.search.mockImplementation(async () => ({
      face: true,
      total: 10,
      indexed: 10,
      events: [{ id: "e1", created_at: "2026-12-20T10:00:00Z", camera_id: "c1", confidence: 0.9, matched: true, person_id: "p1", persons: { display_name: "Ada Lovelace", tags: [] }, thumbnail_url: null, metadata: { camera_name: "Lobby" }, similarity: 0.91 }],
    }));
    await choosePhoto();

    expect(screen.getAllByTestId("verify-image-box")).toHaveLength(2);
    expect(screen.getAllByTestId("verify-image-face")).toHaveLength(2);
    // Read left to right: face 1 is the one at x 100.
    expect(screen.getByText("Ada Lovelace")).toBeTruthy();
    expect(screen.getByText("Not enrolled")).toBeTruthy();
    // One engine pass per face: its template searched among the events.
    expect(h.identify).toHaveBeenCalledTimes(2);
    expect(h.search).toHaveBeenCalledTimes(2);
    expect(h.search.mock.calls[0][1]).toEqual(probe);
    expect(h.search.mock.calls[0][2]).toMatchObject({ period: "30d", closeness: "close" });
    expect(screen.getAllByTestId("verify-image-event")).toHaveLength(2);
    expect(screen.getAllByText("91%").length).toBe(2);
  });

  it("searches no events for a box the engine found no face in", async () => {
    h.faces = [face(300)];
    h.identify.mockResolvedValue({ status: "noface", elsewhere: true });
    await choosePhoto();
    expect(h.search).not.toHaveBeenCalled();
    expect(screen.queryByTestId("verify-image-events")).toBeNull();
  });

  it("says when a photo has no face", async () => {
    h.faces = [];
    await choosePhoto();
    expect(screen.getByTestId("verify-image-none")).toBeTruthy();
    expect(h.identify).not.toHaveBeenCalled();
  });

  it("searches another period's events when it is chosen", async () => {
    h.faces = [face(300)];
    h.identify.mockResolvedValue({ status: "nomatch", probe });
    h.search.mockResolvedValue({ face: true, events: [], total: 0, indexed: 0 });
    await choosePhoto();
    await act(async () => { fireEvent.click(screen.getByRole("radio", { name: "7 days" })); });
    for (let i = 0; i < 10; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(h.search).toHaveBeenLastCalledWith("t1", probe, expect.objectContaining({ period: "7d" }));
    // Who the face is does not depend on the period: it is read once.
    expect(h.identify).toHaveBeenCalledTimes(1);
  });

  it("searches every event of the period, newest first, and lists the first ones with Show all", async () => {
    h.faces = [face(300)];
    h.identify.mockResolvedValue({ status: "nomatch", probe });
    const ev = (i: number) => ({
      id: `e${i}`, created_at: new Date(Date.UTC(2026, 11, 1 + (i % 28), i % 24)).toISOString(), confidence: 0.9, matched: false,
      similarity: 0.9 - i / 100, camera_id: null, metadata: {},
    });
    h.search.mockResolvedValue({ face: true, events: Array.from({ length: 30 }, (_, i) => ev(i)), total: 30, indexed: 30 });
    await choosePhoto();
    expect(h.search.mock.calls[0][2].limit).toBeGreaterThanOrEqual(500);
    expect(screen.getAllByTestId("verify-image-event")).toHaveLength(24);
    const times = screen.getAllByTestId("verify-image-event").map((b) => new Date(b.getAttribute("title")!.split(" · ")[0]).getTime());
    expect(times.every(Number.isFinite)).toBe(true);
    expect(times).toEqual([...times].sort((a, b) => b - a));
    await act(async () => { fireEvent.click(screen.getByTestId("verify-image-events-all")); });
    expect(screen.getAllByTestId("verify-image-event")).toHaveLength(30);
  });
});
