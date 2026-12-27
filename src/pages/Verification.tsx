import { useState, useCallback, useMemo, useRef, useEffect } from "react";
import type { GridPreset, LiveDetection } from "@/types/verification";
import type { RecognitionState } from "@/hooks/useWebcamRecognition";
import { useSidebarCollapsed } from "@/hooks/useSidebarCollapsed";
import { useIsMobile } from "@/hooks/use-mobile";
import { isOfflineMode } from "@/lib/offlineMode";
import type { SidebarCamera } from "@/components/verification/CameraSidebar";
import { useAnalyticsPipeline } from "@/hooks/useAnalyticsPipeline";
import { useOfflineRecognition } from "@/hooks/useOfflineRecognition";
import { useCameras } from "@/hooks/useCameras";
import { useTenant } from "@/contexts/TenantContext";
import { warmupRecognitionPipeline } from "@/lib/preloader";
import VerificationTopBar, { type VerificationSource } from "@/components/verification/VerificationTopBar";
import VideoVerificationPanel from "@/components/verification/VideoVerificationPanel";
import ImageVerificationPanel from "@/components/verification/ImageVerificationPanel";
import LiveCameraToolbar, { MAX_TILES, type ToolbarCamera } from "@/components/verification/LiveCameraToolbar";
import RecognitionTimeline, { type TimelineCamera } from "@/components/verification/RecognitionTimeline";
import { captureFrame } from "@/lib/captureFrame";
import CameraGrid from "@/components/verification/CameraGrid";
import LiveMatchesPanel from "@/components/verification/LiveMatchesPanel";
import { loadLayout, loadTiles, saveLayout, saveTiles } from "@/lib/verificationSession";
import {
  dropCamera, keepKnown, layoutFor, LIVE_STREAM_BUDGET, openIds, placeCamera, placeCameras, placesOf, removeCamera,
  tileFunctions, type TileFunctions, type Tiles,
} from "@/lib/liveLayout";
import { SavedLayouts } from "@/components/verification/live/SavedLayouts";
import { useEnrolledCount, useLivePlaces, type SavedLayout } from "@/components/verification/live/data";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";
import {
  ResizablePanelGroup,
  ResizablePanel,
  ResizableHandle,
} from "@/components/ui/resizable";

const LAYOUT_STORAGE_KEY = "verification-panel-layout";
/** The most camera tracks the recognition timeline shows at once. */
const MAX_TIMELINE_TRACKS = 6;
const DEFAULT_LAYOUT = [72, 28]; // cameras and timeline 72%, recognition feed 28%

interface VerificationProps {
  /**
   * False while another page shows: the shell keeps this page mounted, hidden
   * (components/RouteGuards LicensedShell), and the video view pauses then.
   */
  visible?: boolean;
}

const Verification = ({ visible = true }: VerificationProps) => {
  // Live cameras, or a video file from this computer. Both views stay mounted
  // once opened — switching keeps the cameras running and the clip loaded —
  // and the video view is only built the first time it is chosen.
  const [source, setSource] = useState<VerificationSource>("live");
  const [videoOpened, setVideoOpened] = useState(false);
  const [imageOpened, setImageOpened] = useState(false);
  const chooseSource = useCallback((next: VerificationSource) => {
    setSource(next);
    if (next === "video") setVideoOpened(true);
    if (next === "image") setImageOpened(true);
  }, []);

  // The tiles that were open last time come back open (lib/verificationSession).
  // The arrangement: which camera is in which place of the grid, and the layout.
  const [tiles, setTiles] = useState<Tiles>(loadTiles);
  useEffect(() => saveTiles(tiles), [tiles]);
  const selectedCameraIds = useMemo(() => openIds(tiles), [tiles]);
  const [gridPreset, setGridPreset] = useState<GridPreset>(loadLayout);
  useEffect(() => saveLayout(gridPreset), [gridPreset]);
  // A camera added is shown: the layout grows to hold it.
  const growTo = useCallback((next: Tiles) => {
    const n = openIds(next).length;
    setGridPreset((p) => (n > placesOf(p) ? layoutFor(n) : p));
  }, []);
  // The cameras whose tiles show a moving picture now (the grid reports them).
  const [liveIds, setLiveIds] = useState<string[]>([]);
  // The chosen tile (blue border): Capture frame takes its picture.
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  // Live follows the present; Playback looks back over the events of a day.
  const [live, setLive] = useState(true);
  const [playhead, setPlayhead] = useState(() => Date.now());
  const gridRef = useRef<HTMLDivElement>(null);
  const [alertCount, setAlertCount] = useState(0);
  const [webcamRecState, setWebcamRecState] = useState<RecognitionState | undefined>();
  const webcamDetectionsRef = useRef<LiveDetection[]>([]);
  const webcamUnknownRecordsRef = useRef<import("@/lib/faceProcessing").UnknownRecord[]>([]);

  // Persist panel layout
  const [defaultLayout] = useState<number[]>(() => {
    try {
      const stored = localStorage.getItem(LAYOUT_STORAGE_KEY);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed) && parsed.length === 2) return parsed;
      }
    } catch { // A layout that does not read falls back to the default.
    }
    return DEFAULT_LAYOUT;
  });

  const handleLayoutChange = useCallback((sizes: number[]) => {
    localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(sizes));
  }, []);

  const { data: dbCameras = [], isLoading: camerasLoading, isSuccess: camerasLoaded } = useCameras();

  // Drop remembered tiles for cameras that have since been removed.
  useEffect(() => {
    if (!camerasLoaded) return;
    const known = new Set(dbCameras.map((c) => c.id));
    setTiles((prev) => keepKnown(prev, (id) => id === "webcam" || known.has(id)));
  }, [camerasLoaded, dbCameras]);
  const { currentTenant } = useTenant();
  const { hasPermission } = useAuth();
  const { data: places } = useLivePlaces(!isOfflineMode);
  const enrolled = useEnrolledCount();

  // Warm the recognition backend the moment Verification opens, not when the
  // camera turns on.
  //
  // Model load (SCRFD + ArcFace on-prem, or the hosted embed worker) used to
  // begin only once the webcam went active, so the very first frame waited out
  // the whole cold start — the "matching appears a few seconds after the camera
  // does" gap. Starting here overlaps that load with the camera permission
  // prompt and stream negotiation, which is dead time anyway.
  const warmTenantId = isOfflineMode ? "default" : (currentTenant?.id ?? "");
  useEffect(() => {
    warmupRecognitionPipeline(warmTenantId);
  }, [warmTenantId]);

  // Map DB cameras to sidebar format
  const sidebarCameras: SidebarCamera[] = useMemo(
    () =>
      dbCameras.map((c) => ({
        id: c.id,
        name: c.name,
        status: (c.status === "ONLINE" || c.status === "OFFLINE" ? c.status : "OFFLINE") as "ONLINE" | "OFFLINE",
        location: c.ip || c.type,
        fps: c.fps ?? 30,
        resolution: c.resolution ?? "1080p",
      })),
    [dbCameras]
  );

  const cameraNames = useMemo(() => {
    const map: Record<string, string> = { webcam: "Local Webcam" };
    for (const cam of sidebarCameras) map[cam.id] = cam.name;
    return map;
  }, [sidebarCameras]);

  const handleBlacklistDetection = useCallback((det: LiveDetection) => {
    if (det.face.recognition?.category === "Blacklist") {
      setAlertCount((c) => c + 1);
      toast.error(
        `⚠ BLACKLIST ALERT: ${det.face.recognition.name} detected on ${det.cameraName}`,
        { duration: 5000 }
      );
    }
  }, []);

  // A few cameras open: all of them are analysed live, in view or not. A wall
  // of them: only those showing a moving picture, so a 16x16 grid is not 256
  // connections to the recognition server.
  const analysedIds = useMemo(
    () => (selectedCameraIds.length <= LIVE_STREAM_BUDGET ? selectedCameraIds : liveIds).filter((id) => id !== "webcam"),
    [selectedCameraIds, liveIds],
  );

  // Only feed non-webcam IDs into the mock analytics pipeline (skip in offline mode — real cameras don't need fake detections)
  const analyticsCameraIds = useMemo(
    () => isOfflineMode ? [] : analysedIds,
    [analysedIds]
  );

  const { framesRef, detectionsRef: pipelineDetectionsRef } = useAnalyticsPipeline({
    activeCameraIds: analyticsCameraIds,
    cameraNames,
    onDetection: handleBlacklistDetection,
  });

  // Offline: connect to backend WebSocket for real recognition on ONVIF cameras
  const offlineCameraIds = useMemo(
    () => isOfflineMode ? analysedIds : [],
    [analysedIds]
  );
  const { detectionsRef: offlineDetectionsRef, framesRef: offlineFramesRef, wsDebugRef, cameraHealth } = useOfflineRecognition({
    activeCameraIds: offlineCameraIds,
    cameraNames,
    onDetection: handleBlacklistDetection,
  });

  // Merge pipeline + offline frames into a single ref for CameraTile overlays
  const mergedFramesRef = useRef<Map<string, import("@/types/verification").AnalyticsFrame>>(new Map());
  useEffect(() => {
    const iv = setInterval(() => {
      const merged = new Map(framesRef.current);
      // Offline frames override analytics (which are empty for offline cameras anyway)
      for (const [k, v] of offlineFramesRef.current) {
        merged.set(k, v);
      }
      mergedFramesRef.current = merged;
    }, 50);
    return () => clearInterval(iv);
  }, [framesRef, offlineFramesRef]);

  // Merge pipeline detections + webcam detections + offline detections
  const mergedDetectionsRef = useRef<LiveDetection[]>([]);
  useEffect(() => {
    const iv = setInterval(() => {
      const pipeline = pipelineDetectionsRef.current || [];
      const webcam = webcamDetectionsRef.current || [];
      const offline = offlineDetectionsRef.current || [];
      mergedDetectionsRef.current = [...webcam, ...offline, ...pipeline].slice(0, 50);
    }, 50);
    return () => clearInterval(iv);
  }, [pipelineDetectionsRef, offlineDetectionsRef]);

  const tilesRef = useRef(tiles);
  tilesRef.current = tiles;
  const arrange = useCallback((change: (prev: Tiles) => Tiles) => {
    const next = change(tilesRef.current);
    if (next === tilesRef.current) return;
    tilesRef.current = next;
    setTiles(next);
    growTo(next);
  }, [growTo]);

  const handleToggleCamera = useCallback((camId: string) => {
    arrange((prev) => (prev.includes(camId) ? removeCamera(prev, camId) : placeCamera(prev, camId, MAX_TILES)));
  }, [arrange]);

  const handleRemoveCamera = useCallback((camId: string) => {
    arrange((prev) => removeCamera(prev, camId));
  }, [arrange]);

  const handleAddMany = useCallback((ids: string[]) => {
    arrange((prev) => placeCameras(prev, ids, MAX_TILES));
  }, [arrange]);

  const handleClear = useCallback(() => arrange(() => []), [arrange]);

  const handlePlace = useCallback((camId: string, place: number) => {
    arrange((prev) => dropCamera(prev, camId, place));
  }, [arrange]);

  const handleOpenLayout = useCallback((layout: SavedLayout) => {
    const known = new Set(dbCameras.map((c) => c.id));
    const next = keepKnown(layout.tiles, (id) => id === "webcam" || known.has(id));
    tilesRef.current = next;
    setTiles(next);
    setGridPreset(layout.layout);
    setFocusedId(null);
  }, [dbCameras]);

  const handleCapture = useCallback((camId?: string | null) => {
    const id = camId ?? focusedId ?? selectedCameraIds[0];
    if (!id) {
      toast.info("Open a camera first");
      return;
    }
    const tile = gridRef.current?.querySelector(`[data-tile-id="${CSS.escape(id)}"] [data-tile-picture]`) ?? null;
    if (!captureFrame(tile, cameraNames[id] ?? id)) toast.info("No picture to capture yet");
  }, [focusedId, selectedCameraIds, cameraNames]);

  const handleGridFullscreen = useCallback(() => {
    const el = gridRef.current;
    if (!el) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else void el.requestFullscreen?.().catch(() => toast.info("Full screen is not available here"));
  }, []);

  const handleLiveChange = useCallback((next: boolean) => {
    setLive(next);
    if (next) setPlayhead(Date.now());
  }, []);

  const handleDayChange = useCallback((day: string) => {
    const [y, m, d] = day.split("-").map(Number);
    setPlayhead((prev) => {
      const at = new Date(prev);
      at.setFullYear(y, m - 1, d);
      return Math.min(at.getTime(), Date.now());
    });
    setLive(false);
  }, []);

  const handlePresetChange = useCallback((p: GridPreset) => {
    setGridPreset(p);
  }, []);

  // One camera alone in view; the others stay open, one click from coming back.
  const handleFullscreen = useCallback((cameraId: string) => {
    setFocusedId(cameraId);
    setGridPreset("1x1");
  }, []);

  const handleDetectionClick = useCallback((det: LiveDetection) => {
    // Its camera comes into view, and becomes the chosen tile.
    arrange((prev) => placeCamera(prev, det.cameraId, MAX_TILES));
    setFocusedId(det.cameraId);
  }, [arrange]);

  const hasWebcam = selectedCameraIds.includes("webcam");

  const toolbarCameras: ToolbarCamera[] = useMemo(
    () => [
      { id: "webcam", name: "Local Webcam", online: true, location: "This computer" },
      ...dbCameras.map((c) => ({
        id: c.id, name: c.name, online: c.status === "ONLINE", location: c.ip || c.type,
        siteId: (c as { site_id?: string | null }).site_id ?? null,
      })),
    ],
    [dbCameras],
  );
  // What each camera is doing, for its tile's status icons.
  const functions = useMemo(() => {
    const out: Record<string, TileFunctions> = {};
    for (const c of dbCameras) {
      out[c.id] = tileFunctions({
        edgeRole: c.edge_role ?? null,
        analysing: cameraHealth?.[c.id]?.state === "ONLINE" || cameraHealth?.[c.id]?.state === "DEGRADED",
        online: c.status === "ONLINE",
        enrolled,
      });
    }
    return out;
  }, [dbCameras, cameraHealth, enrolled]);
  // The timeline has a track per camera: with a wall open, the chosen tile's and the first few.
  const timelineIds = useMemo(() => {
    if (selectedCameraIds.length <= MAX_TIMELINE_TRACKS) return selectedCameraIds;
    const first = selectedCameraIds.slice(0, MAX_TIMELINE_TRACKS);
    if (focusedId && selectedCameraIds.includes(focusedId) && !first.includes(focusedId)) first[MAX_TIMELINE_TRACKS - 1] = focusedId;
    return first;
  }, [selectedCameraIds, focusedId]);
  const timelineCameras: TimelineCamera[] = useMemo(
    () => timelineIds
      .map((id) => toolbarCameras.find((c) => c.id === id))
      .filter((c): c is ToolbarCamera => !!c)
      .map(({ id, name, online }) => ({ id, name, online })),
    [timelineIds, toolbarCameras],
  );
  const pill = "h-10 inline-flex items-center gap-2 rounded border border-border/60 bg-background/40 px-3 text-sm text-foreground/90 transition-colors hover:bg-accent/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
  const { width: desktopSidebar } = useSidebarCollapsed();
  // On a phone the side menu is a drawer over the page, and the feed goes under the cameras.
  const isMobile = useIsMobile();
  const sidebarWidth = isMobile ? 0 : desktopSidebar;

  const liveGridArea = (
    <div className={isMobile ? "flex flex-col" : "h-full flex flex-col min-h-0"}>
      <div ref={gridRef} className={isMobile ? "h-[60svh] flex bg-background" : "flex-1 min-h-0 flex bg-background"}>
      <CameraGrid
        selectedCameraIds={selectedCameraIds}
        tiles={tiles}
        onPlace={handlePlace}
        functions={functions}
        noEnrolled={enrolled === 0}
        onLiveChange={setLiveIds}
        cameras={sidebarCameras}
        preset={gridPreset}
        framesRef={mergedFramesRef}
        onFullscreen={handleFullscreen}
        onRecognitionUpdate={hasWebcam ? setWebcamRecState : undefined}
        webcamDetectionsRef={hasWebcam ? webcamDetectionsRef : undefined}
        webcamUnknownRecordsRef={hasWebcam ? webcamUnknownRecordsRef : undefined}
        cameraHealth={cameraHealth}
        wsDebugRef={wsDebugRef}
        focusedId={focusedId}
        onFocus={setFocusedId}
        onCapture={handleCapture}
        onRemove={handleRemoveCamera}
        onAddCamera={() => setPickerOpen(true)}
      />
      </div>
      <RecognitionTimeline
        cameras={timelineCameras}
        live={live}
        playhead={playhead}
        onPlayheadChange={setPlayhead}
        onLiveChange={handleLiveChange}
        onCaptureFrame={() => handleCapture()}
      />
    </div>
  );
  const liveFeed = (
    <LiveMatchesPanel
      detectionsRef={mergedDetectionsRef}
      recognitionState={hasWebcam ? webcamRecState : undefined}
      unknownRecordsRef={hasWebcam ? webcamUnknownRecordsRef : undefined}
      onClickDetection={handleDetectionClick}
    />
  );

  // The console follows the app's theme. Only the video tiles stay dark in
  // both themes (they are screens, with overlays drawn over footage); see
  // the `dark` scope on WebcamTile and CameraTile.
  return (
    <div className="fixed inset-0 mt-14 flex flex-col bg-background text-foreground" style={{ marginLeft: `${sidebarWidth}px` }}>
      <VerificationTopBar
        gridPreset={gridPreset}
        onGridPresetChange={handlePresetChange}
        activeCameraCount={selectedCameraIds.length}
        alertCount={alertCount}
        source={source}
        onSourceChange={chooseSource}
        live={live}
        onLiveChange={handleLiveChange}
        playhead={playhead}
        onDayChange={handleDayChange}
      />

      {/* `hidden` and the display class change together: a display utility
          would otherwise win over the hidden attribute. */}
      <div
        role="tabpanel"
        aria-labelledby="verification-source-live"
        hidden={source !== "live"}
        className={source === "live" ? "flex-1 flex flex-col min-h-0" : "hidden"}
      >
        <LiveCameraToolbar
          cameras={toolbarCameras}
          selectedIds={selectedCameraIds}
          onToggle={handleToggleCamera}
          preset={gridPreset}
          onPresetChange={handlePresetChange}
          onFullscreen={handleGridFullscreen}
          pickerOpen={pickerOpen}
          onPickerOpenChange={setPickerOpen}
          places={places}
          onAddMany={handleAddMany}
          onClear={handleClear}
          savedLayouts={isOfflineMode ? null : (
            <SavedLayouts preset={gridPreset} tiles={tiles} canShare={hasPermission("manage_cameras")} onOpen={handleOpenLayout} buttonClassName={pill} />
          )}
        />
        {camerasLoading && <span className="sr-only">Loading cameras…</span>}

        {/* Resizable split: Camera Grid | Live Feed */}
        {/* A phone has no room for panels side by side: the cameras, the timeline
            and the feed follow one another down one scrolling page. */}
        {isMobile ? (
          <div className="flex-1 min-h-0 overflow-y-auto" data-testid="live-phone-column">
            {liveGridArea}
            <div className="h-[70svh] border-t border-border/40">{liveFeed}</div>
          </div>
        ) : (
        <ResizablePanelGroup
          direction="horizontal"
          onLayout={handleLayoutChange}
          className="flex-1 min-h-0"
        >
          <ResizablePanel defaultSize={defaultLayout[0]} minSize={30} maxSize={80}>
            {liveGridArea}
          </ResizablePanel>

          <ResizableHandle
            withHandle
            className="bg-border/20 hover:bg-primary/30 active:bg-primary/50 transition-colors data-[resize-handle-active]:bg-primary/50"
          />

          <ResizablePanel defaultSize={defaultLayout[1]} minSize={20} maxSize={55}>
            {liveFeed}
          </ResizablePanel>
        </ResizablePanelGroup>
        )}
      </div>

      {videoOpened && (
        <div
          role="tabpanel"
          aria-labelledby="verification-source-video"
          hidden={source !== "video"}
          className={source === "video" ? "flex-1 min-h-0 overflow-y-auto p-6" : "hidden"}
        >
          <VideoVerificationPanel active={visible && source === "video"} />
        </div>
      )}

      {imageOpened && (
        <div
          role="tabpanel"
          aria-labelledby="verification-source-image"
          hidden={source !== "image"}
          className={source === "image" ? "flex-1 min-h-0 overflow-y-auto p-6" : "hidden"}
        >
          <ImageVerificationPanel />
        </div>
      )}
    </div>
  );
};

export default Verification;
