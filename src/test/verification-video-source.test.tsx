/**
 * Verification → Video file.
 *
 * The video check first shipped as the element of the /verification route,
 * but the licensed shell renders the kept-alive live console at /verification
 * itself and never that element — so the page could not be reached, and the
 * console showed no way to choose a video. These go through the real shell and
 * the real console page, with the camera parts stubbed.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/contexts/I18nContext";

const lifecycle = vi.hoisted(() => ({ gridMounts: 0, gridUnmounts: 0 }));
const stable = vi.hoisted(() => ({
  frames: { current: new Map() },
  detections: { current: [] },
  offlineFrames: { current: new Map() },
  offlineDetections: { current: [] },
  wsDebug: { current: null },
}));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ session: { user: { id: "u1" } }, loading: false, profileLoaded: true, isTrial: false, isPlatformAdmin: false, hasPermission: () => false }),
}));
// Saved layouts, sites and groups come from the server: not this test's subject.
vi.mock("@/components/verification/live/data", () => ({
  useLivePlaces: () => ({ data: undefined }),
  useEnrolledCount: () => null,
}));
vi.mock("@/components/verification/live/SavedLayouts", () => ({
  SavedLayouts: () => <button type="button">Layouts</button>,
}));
vi.mock("@/contexts/LicenseContext", () => ({
  useLicense: () => ({ isLicensed: true, loading: false, license: { status: "active", daysRemaining: 300, cameras: { used: 0, max: 16 } } }),
}));
vi.mock("@/lib/offlineMode", () => ({ isOfflineMode: false }));
vi.mock("@/components/AppLayout", () => ({
  AppLayout: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));
vi.mock("@/contexts/TenantContext", () => ({ useTenant: () => ({ currentTenant: { id: "t1" } }) }));
vi.mock("@/hooks/useSidebarCollapsed", () => ({ useSidebarCollapsed: () => ({ width: 0 }) }));
vi.mock("@/hooks/useCameras", () => ({ useCameras: () => ({ data: [], isLoading: false, isSuccess: true }) }));
vi.mock("@/hooks/useAnalyticsPipeline", () => ({
  useAnalyticsPipeline: () => ({ framesRef: stable.frames, detectionsRef: stable.detections }),
}));
vi.mock("@/hooks/useOfflineRecognition", () => ({
  useOfflineRecognition: () => ({
    detectionsRef: stable.offlineDetections,
    framesRef: stable.offlineFrames,
    wsDebugRef: stable.wsDebug,
    cameraHealth: {},
  }),
}));
vi.mock("@/lib/preloader", () => ({
  warmupRecognitionPipeline: vi.fn(),
  getOrCreateImageDetector: vi.fn(),
  getOrCreateImageLandmarker: vi.fn(),
}));
vi.mock("@/lib/videoVerify", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/videoVerify")>()),
  identifyCrop: vi.fn(),
}));
vi.mock("@/components/verification/CameraSidebar", () => ({
  default: () => <aside aria-label="camera list" />,
}));
vi.mock("@/hooks/useTimelineEvents", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useTimelineEvents")>()),
  useTimelineEvents: () => ({ events: [], loading: false }),
}));
vi.mock("@/components/verification/LiveMatchesPanel", () => ({
  default: () => <section aria-label="live matches" />,
}));
vi.mock("@/components/verification/CameraGrid", async () => {
  const { useEffect } = await import("react");
  function FakeCameraGrid() {
    // Stands in for the camera tiles: the webcam stops if this unmounts.
    useEffect(() => {
      lifecycle.gridMounts += 1;
      return () => {
        lifecycle.gridUnmounts += 1;
      };
    }, []);
    return <section aria-label="camera grid" />;
  }
  return { default: FakeCameraGrid };
});
vi.mock("@/components/ui/resizable", () => ({
  ResizablePanelGroup: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  ResizablePanel: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  ResizableHandle: () => null,
}));

import { LicensedShell } from "@/components/RouteGuards";

let go: (path: string) => void = () => {};
function Nav() {
  const navigate = useNavigate();
  go = (p) => navigate(p);
  return null;
}

function renderAt(path: string) {
  return render(
    <I18nProvider>
      <MemoryRouter initialEntries={[path]}>
        <Nav />
        <Routes>
          <Route element={<LicensedShell />}>
            <Route path="/cameras" element={<div>CAMERAS PAGE</div>} />
            <Route path="/verification" element={null} />
          </Route>
        </Routes>
      </MemoryRouter>
    </I18nProvider>,
  );
}

const tab = (name: string) => screen.getByRole("tab", { name });
const grid = () => screen.getByLabelText("camera grid", { selector: "section" });
const fileInput = () => screen.getByTestId("verify-video-file") as HTMLInputElement;
const chooseVideo = (name = "lobby.mp4") =>
  fireEvent.change(fileInput(), { target: { files: [new File(["x"], name, { type: "video/mp4" })] } });

const pause = vi.fn();

beforeEach(() => {
  lifecycle.gridMounts = 0;
  lifecycle.gridUnmounts = 0;
  pause.mockClear();
  localStorage.clear();
  URL.createObjectURL = vi.fn(() => "blob:clip");
  URL.revokeObjectURL = vi.fn();
  // jsdom has no media playback.
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(pause);
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Verification: video file", () => {
  it("offers a video file to verify, next to the live cameras", async () => {
    renderAt("/verification");
    expect(await screen.findByRole("tab", { name: "Live cameras" }, { timeout: 10_000 })).toHaveAttribute("aria-selected", "true");
    expect(tab("Video file")).toHaveAttribute("aria-selected", "false");
    expect(grid()).toBeVisible();
    expect(screen.queryByTestId("verify-video-file")).toBeNull();

    act(() => tab("Video file").click());
    expect(tab("Video file")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Drop a video here, or click to choose one")).toBeVisible();
    expect(fileInput().accept).toMatch(/video\//);
  });

  it("plays the chosen video in the console", async () => {
    renderAt("/verification");
    const videoTab = await screen.findByRole("tab", { name: "Video file" });
    act(() => videoTab.click());
    chooseVideo("lobby.mp4");
    expect(screen.getByText("lobby.mp4")).toBeVisible();
    const video = document.querySelector("video");
    expect(video).not.toBeNull();
    expect(video?.getAttribute("src")).toBe("blob:clip");
  });

  it("keeps the cameras running and the clip loaded when switching between them", async () => {
    renderAt("/verification");
    await screen.findByRole("tab", { name: "Live cameras" }, { timeout: 10_000 });
    act(() => tab("Video file").click());
    chooseVideo("lobby.mp4");
    // The live view is hidden, not torn down: the camera tiles are not unmounted.
    expect(grid()).not.toBeVisible();
    expect(lifecycle.gridMounts).toBe(1);
    expect(lifecycle.gridUnmounts).toBe(0);

    act(() => tab("Live cameras").click());
    expect(grid()).toBeVisible();
    expect(screen.getByText("lobby.mp4")).not.toBeVisible();

    act(() => tab("Video file").click());
    expect(screen.getByText("lobby.mp4")).toBeVisible();
    expect(lifecycle.gridUnmounts).toBe(0);
  });

  it("pauses the video when the live cameras or another page show", async () => {
    renderAt("/verification");
    await screen.findByRole("tab", { name: "Live cameras" }, { timeout: 10_000 });
    act(() => tab("Video file").click());
    chooseVideo();
    expect(pause).not.toHaveBeenCalled();

    act(() => tab("Live cameras").click());
    expect(pause).toHaveBeenCalledTimes(1);

    act(() => tab("Video file").click());
    act(() => go("/cameras"));
    expect(await screen.findByText("CAMERAS PAGE")).toBeInTheDocument();
    expect(pause).toHaveBeenCalledTimes(2);

    // Back on Verification the clip is where it was left.
    act(() => go("/verification"));
    expect(screen.getByText("lobby.mp4")).toBeVisible();
  });

  it("moves between the two views with the arrow keys", async () => {
    renderAt("/verification");
    const live = await screen.findByRole("tab", { name: "Live cameras" }, { timeout: 10_000 });
    live.focus();
    fireEvent.keyDown(live, { key: "ArrowRight" });
    expect(tab("Video file")).toHaveAttribute("aria-selected", "true");
    expect(tab("Video file")).toHaveFocus();
    fireEvent.keyDown(tab("Video file"), { key: "ArrowLeft" });
    expect(tab("Live cameras")).toHaveAttribute("aria-selected", "true");
  });

  it("shows the camera toolbar, layouts and timeline only with the live cameras", async () => {
    renderAt("/verification");
    await screen.findByRole("tab", { name: "Live cameras" }, { timeout: 10_000 });
    expect(screen.getByTestId("live-camera-toolbar")).toBeVisible();
    // The computer's webcam alone: no layout for more is offered.
    expect(screen.queryByRole("button", { name: "2×2" })).toBeNull();
    expect(screen.getByRole("button", { name: /full screen/i })).toBeVisible();
    expect(screen.getByTestId("recognition-timeline")).toBeVisible();
    expect(screen.getByTestId("live-mode")).toBeVisible();
    act(() => tab("Video file").click());
    expect(screen.getByTestId("live-camera-toolbar")).not.toBeVisible();
    expect(screen.queryByTestId("live-mode")).toBeNull();
  });
});
