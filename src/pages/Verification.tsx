import { useState, useCallback, useMemo, useRef, useEffect } from "react";
import type { GridPreset, PersonCategory, LiveDetection } from "@/types/verification";
import type { RecognitionState } from "@/hooks/useWebcamRecognition";
import { useSidebarCollapsed } from "@/hooks/useSidebarCollapsed";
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
import CameraSidebar from "@/components/verification/CameraSidebar";
import CameraGrid from "@/components/verification/CameraGrid";
import LiveMatchesPanel from "@/components/verification/LiveMatchesPanel";
import { loadOpenCameras, saveOpenCameras } from "@/lib/verificationSession";
import { toast } from "sonner";
import {
  ResizablePanelGroup,
  ResizablePanel,
  ResizableHandle,
} from "@/components/ui/resizable";

const LAYOUT_STORAGE_KEY = "verification-panel-layout";
const DEFAULT_LAYOUT = [65, 35]; // camera 65%, live feed 35%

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
  const [selectedCameraIds, setSelectedCameraIds] = useState<string[]>(loadOpenCameras);
  useEffect(() => saveOpenCameras(selectedCameraIds), [selectedCameraIds]);
  const [gridPreset, setGridPreset] = useState<GridPreset>("1x1");
  const [categoryFilter, setCategoryFilter] = useState<PersonCategory | null>(null);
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
    } catch {}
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
    setSelectedCameraIds((prev) => {
      const next = prev.filter((id) => id === "webcam" || known.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [camerasLoaded, dbCameras]);
  const { currentTenant } = useTenant();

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

  // Only feed non-webcam IDs into the mock analytics pipeline (skip in offline mode — real cameras don't need fake detections)
  const analyticsCameraIds = useMemo(
    () => isOfflineMode ? [] : selectedCameraIds.filter((id) => id !== "webcam"),
    [selectedCameraIds]
  );

  const { framesRef, detectionsRef: pipelineDetectionsRef } = useAnalyticsPipeline({
    activeCameraIds: analyticsCameraIds,
    cameraNames,
    onDetection: handleBlacklistDetection,
  });

  // Offline: connect to backend WebSocket for real recognition on ONVIF cameras
  const offlineCameraIds = useMemo(
    () => isOfflineMode ? selectedCameraIds.filter((id) => id !== "webcam") : [],
    [selectedCameraIds]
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

  const handleToggleCamera = useCallback((camId: string) => {
    setSelectedCameraIds((prev) => {
      if (prev.includes(camId)) return prev.filter((id) => id !== camId);
      if (prev.length >= 4) return prev;
      return [...prev, camId];
    });
  }, []);

  const handlePresetChange = useCallback((p: GridPreset) => {
    setGridPreset(p);
  }, []);

  const handleFullscreen = useCallback((cameraId: string) => {
    setSelectedCameraIds([cameraId]);
    setGridPreset("1x1");
  }, []);

  const handleDetectionClick = useCallback((det: LiveDetection) => {
    if (!selectedCameraIds.includes(det.cameraId)) {
      setSelectedCameraIds((prev) => {
        const next = prev.length >= 4 ? [...prev.slice(1), det.cameraId] : [...prev, det.cameraId];
        return next;
      });
    }
  }, [selectedCameraIds]);

  const hasWebcam = selectedCameraIds.includes("webcam");
  const { width: sidebarWidth } = useSidebarCollapsed();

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
      />

      {/* `hidden` and the display class change together: a display utility
          would otherwise win over the hidden attribute. */}
      <div
        role="tabpanel"
        aria-labelledby="verification-source-live"
        hidden={source !== "live"}
        className={source === "live" ? "flex-1 flex min-h-0" : "hidden"}
      >
        <CameraSidebar
          cameras={sidebarCameras}
          loading={camerasLoading}
          selectedIds={selectedCameraIds}
          onToggle={handleToggleCamera}
          categoryFilter={categoryFilter}
          onCategoryFilter={setCategoryFilter}
        />

        {/* Resizable split: Camera Grid | Live Feed */}
        <ResizablePanelGroup
          direction="horizontal"
          onLayout={handleLayoutChange}
          className="flex-1"
        >
          <ResizablePanel
            defaultSize={defaultLayout[0]}
            minSize={30}
            maxSize={80}
          >
            <div className="h-full flex flex-col">
              <CameraGrid
                selectedCameraIds={selectedCameraIds}
                cameras={sidebarCameras}
                preset={gridPreset}
                framesRef={mergedFramesRef}
                onFullscreen={handleFullscreen}
                onRecognitionUpdate={hasWebcam ? setWebcamRecState : undefined}
                webcamDetectionsRef={hasWebcam ? webcamDetectionsRef : undefined}
                webcamUnknownRecordsRef={hasWebcam ? webcamUnknownRecordsRef : undefined}
                cameraHealth={cameraHealth}
                wsDebugRef={wsDebugRef}
              />
            </div>
          </ResizablePanel>

          <ResizableHandle
            withHandle
            className="bg-border/20 hover:bg-primary/30 active:bg-primary/50 transition-colors data-[resize-handle-active]:bg-primary/50"
          />

          <ResizablePanel
            defaultSize={defaultLayout[1]}
            minSize={20}
            maxSize={55}
          >
            <LiveMatchesPanel
              detectionsRef={mergedDetectionsRef}
              recognitionState={hasWebcam ? webcamRecState : undefined}
              unknownRecordsRef={hasWebcam ? webcamUnknownRecordsRef : undefined}
              onClickDetection={handleDetectionClick}
            />
          </ResizablePanel>
        </ResizablePanelGroup>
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
