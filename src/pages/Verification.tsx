import { useState, useCallback, useMemo, useRef, useEffect } from "react";
import type { GridPreset, PersonCategory, LiveDetection } from "@/types/verification";
import type { RecognitionState } from "@/hooks/useWebcamRecognition";
import { useSidebarCollapsed } from "@/hooks/useSidebarCollapsed";
import type { SidebarCamera } from "@/components/verification/CameraSidebar";
import { useAnalyticsPipeline } from "@/hooks/useAnalyticsPipeline";
import { useCameras } from "@/hooks/useCameras";
import VerificationTopBar from "@/components/verification/VerificationTopBar";
import CameraSidebar from "@/components/verification/CameraSidebar";
import CameraGrid from "@/components/verification/CameraGrid";
import LiveMatchesPanel from "@/components/verification/LiveMatchesPanel";
import { toast } from "sonner";

const Verification = () => {
  const [selectedCameraIds, setSelectedCameraIds] = useState<string[]>([]);
  const [gridPreset, setGridPreset] = useState<GridPreset>("1x1");
  const [categoryFilter, setCategoryFilter] = useState<PersonCategory | null>(null);
  const [alertCount, setAlertCount] = useState(0);
  const [webcamRecState, setWebcamRecState] = useState<RecognitionState | undefined>();
  const webcamDetectionsRef = useRef<LiveDetection[]>([]);
  const webcamUnknownRecordsRef = useRef<import("@/lib/faceProcessing").UnknownRecord[]>([]);

  const { data: dbCameras = [], isLoading: camerasLoading } = useCameras();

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

  // Only feed non-webcam IDs into the mock analytics pipeline
  const analyticsCameraIds = useMemo(
    () => selectedCameraIds.filter((id) => id !== "webcam"),
    [selectedCameraIds]
  );

  const { framesRef, detectionsRef: pipelineDetectionsRef } = useAnalyticsPipeline({
    activeCameraIds: analyticsCameraIds,
    cameraNames,
    onDetection: handleBlacklistDetection,
  });

  // Merge pipeline detections + webcam detections
  const mergedDetectionsRef = useRef<LiveDetection[]>([]);
  // Keep merged ref updated
  useEffect(() => {
    const iv = setInterval(() => {
      const pipeline = pipelineDetectionsRef.current || [];
      const webcam = webcamDetectionsRef.current || [];
      mergedDetectionsRef.current = [...webcam, ...pipeline].slice(0, 50);
    }, 50);
    return () => clearInterval(iv);
  }, [pipelineDetectionsRef]);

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

  return (
    <div className="fixed inset-0 mt-14 flex flex-col bg-[hsl(0,0%,5%)]" style={{ marginLeft: `${sidebarWidth}px` }}>
      <VerificationTopBar
        gridPreset={gridPreset}
        onGridPresetChange={handlePresetChange}
        activeCameraCount={selectedCameraIds.length}
        alertCount={alertCount}
      />

      <div className="flex-1 flex min-h-0">
        <CameraSidebar
          cameras={sidebarCameras}
          loading={camerasLoading}
          selectedIds={selectedCameraIds}
          onToggle={handleToggleCamera}
          categoryFilter={categoryFilter}
          onCategoryFilter={setCategoryFilter}
        />

        <div className="flex-1 flex min-h-0">
          <CameraGrid
            selectedCameraIds={selectedCameraIds}
            cameras={sidebarCameras}
            preset={gridPreset}
            framesRef={framesRef}
            onFullscreen={handleFullscreen}
            onRecognitionUpdate={hasWebcam ? setWebcamRecState : undefined}
            webcamDetectionsRef={hasWebcam ? webcamDetectionsRef : undefined}
            webcamUnknownRecordsRef={hasWebcam ? webcamUnknownRecordsRef : undefined}
          />
        </div>

        <LiveMatchesPanel
          detectionsRef={mergedDetectionsRef}
          recognitionState={hasWebcam ? webcamRecState : undefined}
          unknownRecordsRef={hasWebcam ? webcamUnknownRecordsRef : undefined}
          onClickDetection={handleDetectionClick}
        />
      </div>
    </div>
  );
};

export default Verification;
