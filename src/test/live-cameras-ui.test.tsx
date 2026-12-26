/**
 * The Live cameras view from the mockup: the camera toolbar, the grid with
 * empty places, the recognition timeline and the feed's cards.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/contexts/I18nContext";

const h = vi.hoisted(() => ({ events: [] as unknown[] }));

vi.mock("@/hooks/useTimelineEvents", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useTimelineEvents")>()),
  useTimelineEvents: () => ({ events: h.events, loading: false }),
}));
vi.mock("@/hooks/useEventHistory", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useEventHistory")>()),
  withFreshPhotos: async (e: unknown[]) => e,
}));
vi.mock("@/components/events/EventFaceDialog", () => ({
  EventFaceDialog: ({ events, index }: { events: Array<{ id: string }>; index: number }) => (
    <div data-testid="event-dialog">{events[index]?.id}</div>
  ),
}));
vi.mock("@/components/verification/FaceThumbnail", () => ({
  FaceThumbnail: ({ alt }: { alt: string }) => <img alt={`enrolled ${alt}`} />,
}));
vi.mock("@/hooks/usePersonThumbnail", () => ({ usePersonThumbnail: () => ({ data: null }) }));

import LiveCameraToolbar, { MAX_TILES } from "@/components/verification/LiveCameraToolbar";
import RecognitionTimeline, { axisStep, markOf, windowOf } from "@/components/verification/RecognitionTimeline";
import { visibleTiles, PRESET_SLOTS } from "@/components/verification/CameraGrid";
import { FeedCard } from "@/components/verification/LiveMatchesPanel";
import { frameFileName } from "@/lib/captureFrame";
import { tileOf } from "@/hooks/useTimelineEvents";
import type { RealEvent } from "@/hooks/useEventHistory";

const wrap = (ui: React.ReactNode) => render(<I18nProvider>{ui}</I18nProvider>);

const cams = [
  { id: "webcam", name: "Local Webcam", online: true },
  { id: "c1", name: "192.168.3.40", online: true },
  { id: "c2", name: "192.168.3.139", online: false },
];

beforeEach(() => {
  h.events = [];
});

describe("camera toolbar", () => {
  it("lists each open camera as a chip, counts those online, and removes one by its ×", () => {
    const onToggle = vi.fn();
    wrap(<LiveCameraToolbar cameras={cams} selectedIds={["webcam", "c1", "c2"]} onToggle={onToggle} preset="2x2" onPresetChange={() => {}} onFullscreen={() => {}} />);
    expect(screen.getAllByTestId("live-camera-chip")).toHaveLength(3);
    expect(screen.getByTestId("live-online-count")).toHaveTextContent("2/3 online");
    fireEvent.click(screen.getByRole("button", { name: "Remove 192.168.3.40 from view" }));
    expect(onToggle).toHaveBeenCalledWith("c1");
  });

  it("offers 1-view, 2-view and 2×2, marking the one in use", () => {
    const onPresetChange = vi.fn();
    wrap(<LiveCameraToolbar cameras={cams} selectedIds={["webcam"]} onToggle={() => {}} preset="2x1" onPresetChange={onPresetChange} onFullscreen={() => {}} />);
    expect(screen.getByRole("button", { name: "2-view" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "2×2" }));
    expect(onPresetChange).toHaveBeenCalledWith("2x2");
  });

  it("opens the camera picker from Add camera, and adds no more than the grid holds", () => {
    const onPickerOpenChange = vi.fn();
    const ids = Array.from({ length: MAX_TILES }, (_, i) => `x${i}`);
    wrap(<LiveCameraToolbar cameras={cams} selectedIds={["webcam"]} onToggle={() => {}} preset="1x1" onPresetChange={() => {}} onFullscreen={() => {}} pickerOpen={false} onPickerOpenChange={onPickerOpenChange} />);
    fireEvent.click(screen.getByTestId("live-add-camera"));
    expect(onPickerOpenChange).toHaveBeenCalledWith(true);
    wrap(<LiveCameraToolbar cameras={cams} selectedIds={ids} onToggle={() => {}} preset="2x2" onPresetChange={() => {}} onFullscreen={() => {}} />);
    expect(screen.getAllByTestId("live-add-camera")[1]).toBeDisabled();
  });
});

describe("camera grid places", () => {
  it("shows as many tiles as the layout holds, keeping the chosen one in view", () => {
    expect(PRESET_SLOTS["1x1"]).toBe(1);
    expect(visibleTiles(["a", "b", "c"], "2x2")).toEqual(["a", "b", "c"]);
    expect(visibleTiles(["a", "b", "c"], "1x1")).toEqual(["a"]);
    expect(visibleTiles(["a", "b", "c"], "1x1", "c")).toEqual(["c"]);
    expect(visibleTiles(["a", "b", "c"], "2x1", "c")).toEqual(["a", "c"]);
  });
});

describe("timeline", () => {
  const NOW = new Date(2026, 11, 26, 18, 14, 53).getTime();
  const ev = (id: string, cameraId: string | null, minutesAgo: number, kind: "match" | "unknown" | "blacklist"): RealEvent => ({
    id, cameraId, cameraName: cameraId ?? "Webcam", timestamp: new Date(NOW - minutesAgo * 60_000).toISOString(),
    eventType: kind === "unknown" ? "UNKNOWN" : "RECOGNIZED", personId: kind === "unknown" ? null : "p1",
    personName: kind === "unknown" ? null : "Person", personTags: kind === "blacklist" ? ["Blacklist"] : ["Employee"],
    confidence: 0.9, thumbnailUrl: null, matched: kind !== "unknown", metadata: {},
  });

  it("works out its window, axis and marks", () => {
    expect(windowOf(NOW, 30, false)).toEqual({ from: NOW - 15 * 60_000, to: NOW + 15 * 60_000 });
    const live = windowOf(NOW, 30, true);
    expect(live.to - live.from).toBe(30 * 60_000);
    expect(live.to).toBeGreaterThan(NOW);
    expect(axisStep(30)).toBe(5);
    expect(axisStep(1440)).toBe(360);
    expect(markOf(ev("a", "c1", 1, "match"))).toBe("match");
    expect(markOf(ev("b", "c1", 1, "blacklist"))).toBe("blacklist");
    expect(markOf(ev("c", "c1", 1, "unknown"))).toBe("unknown");
    expect(tileOf({ cameraId: null })).toBe("webcam");
  });

  it("puts each camera's events on its own track, and a mark opens its event", async () => {
    h.events = [ev("e1", "c1", 3, "match"), ev("e2", null, 5, "unknown"), ev("e3", "other", 2, "match")];
    wrap(
      <RecognitionTimeline
        cameras={[{ id: "webcam", name: "Local Webcam", online: true }, { id: "c1", name: "192.168.3.40", online: true }]}
        live={false}
        playhead={NOW}
        onPlayheadChange={() => {}}
        onLiveChange={() => {}}
        onCaptureFrame={() => {}}
      />,
    );
    expect(screen.getAllByTestId("timeline-track")).toHaveLength(2);
    // A camera that is not open has no track and no marks.
    expect(screen.getAllByTestId("timeline-mark-match")).toHaveLength(1);
    expect(screen.getAllByTestId("timeline-mark-unknown")).toHaveLength(1);
    await act(async () => { fireEvent.click(screen.getByTestId("timeline-mark-match")); });
    expect(screen.getByTestId("event-dialog")).toHaveTextContent("e1");
  });

  it("goes back to the present with Go live, and moves back 10 s into playback", () => {
    const onLiveChange = vi.fn();
    const onPlayheadChange = vi.fn();
    // An hour ago: the playhead never goes past the present.
    const T = Date.now() - 3_600_000;
    wrap(<RecognitionTimeline cameras={[]} live={false} playhead={T} onPlayheadChange={onPlayheadChange} onLiveChange={onLiveChange} onCaptureFrame={() => {}} />);
    fireEvent.click(screen.getByTestId("timeline-back10"));
    expect(onPlayheadChange).toHaveBeenLastCalledWith(T - 10_000);
    fireEvent.click(screen.getByTestId("timeline-go-live"));
    expect(onLiveChange).toHaveBeenLastCalledWith(true);
  });
});

describe("feed cards", () => {
  it("shows a match with the detected and the enrolled face, its category and camera", () => {
    wrap(
      <FeedCard kind="match" category="Employee" at={Date.now()} detected="data:image/png;base64,AA" personId="p1"
        name="Demo Employee" cameraName="Camera 192.168.3.40" thumbSize={64} onOpen={() => {}} />,
    );
    expect(screen.getByText("Match (Employee)")).toBeInTheDocument();
    expect(screen.getByText("Detected")).toBeInTheDocument();
    expect(screen.getByText("Enrolled")).toBeInTheDocument();
    expect(screen.getByAltText("enrolled Demo Employee")).toBeInTheDocument();
    expect(screen.getByText("Camera 192.168.3.40")).toBeInTheDocument();
  });

  it("shows an unknown face as an unregistered person, without an enrolled photo", () => {
    const onOpen = vi.fn();
    wrap(<FeedCard kind="unknown" at={Date.now()} cameraName="Local Webcam" thumbSize={64} onOpen={onOpen} />);
    expect(screen.getByText("Unregistered person")).toBeInTheDocument();
    expect(screen.getByText("No matching face in database")).toBeInTheDocument();
    expect(screen.queryByText("Enrolled")).toBeNull();
    fireEvent.click(screen.getByTestId("feed-card-unknown"));
    expect(onOpen).toHaveBeenCalled();
  });
});

describe("capture frame", () => {
  it("names a frame after its camera and time", () => {
    expect(frameFileName("Camera 192.168.3.40", new Date(2026, 0, 23, 18, 14, 53))).toBe("camera-192-168-3-40-2026-01-23-18-14-53.png");
  });
});
