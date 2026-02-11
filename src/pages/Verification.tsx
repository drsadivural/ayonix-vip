import { useState, useCallback, useMemo } from "react";
import type { GridPreset, PersonCategory, LiveDetection } from "@/types/verification";
import { useAnalyticsPipeline } from "@/hooks/useAnalyticsPipeline";
import { MOCK_CAMERAS } from "@/lib/mockAnalytics";
import VerificationTopBar from "@/components/verification/VerificationTopBar";
import CameraSidebar from "@/components/verification/CameraSidebar";
import CameraGrid from "@/components/verification/CameraGrid";
import LiveDetectionsPanel from "@/components/verification/LiveDetectionsPanel";
import { toast } from "sonner";

const Verification = () => {
  const [selectedCameraIds, setSelectedCameraIds] = useState<string[]>(["cam_001", "cam_002"]);
  const [gridPreset, setGridPreset] = useState<GridPreset>("2x1");
  const [categoryFilter, setCategoryFilter] = useState<PersonCategory | null>(null);
  const [alertCount, setAlertCount] = useState(0);

  const cameraNames = useMemo(() => {
    const map: Record<string, string> = {};
    for (const cam of MOCK_CAMERAS) map[cam.id] = cam.name;
    return map;
  }, []);

  const handleBlacklistDetection = useCallback((det: LiveDetection) => {
    if (det.face.recognition?.category === "Blacklist") {
      setAlertCount((c) => c + 1);
      toast.error(
        `⚠ BLACKLIST ALERT: ${det.face.recognition.name} detected on ${det.cameraName}`,
        { duration: 5000 }
      );
    }
  }, []);

  const { framesRef, detectionsRef } = useAnalyticsPipeline({
    activeCameraIds: selectedCameraIds,
    cameraNames,
    onDetection: handleBlacklistDetection,
  });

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
    // Jump to camera if not already selected
    if (!selectedCameraIds.includes(det.cameraId)) {
      setSelectedCameraIds((prev) => {
        const next = prev.length >= 4 ? [...prev.slice(1), det.cameraId] : [...prev, det.cameraId];
        return next;
      });
    }
  }, [selectedCameraIds]);

  return (
    <div className="fixed inset-0 ml-[240px] mt-14 flex flex-col bg-[hsl(0,0%,5%)]">
      {/* Verification-specific top bar */}
      <VerificationTopBar
        gridPreset={gridPreset}
        onGridPresetChange={handlePresetChange}
        activeCameraCount={selectedCameraIds.length}
        alertCount={alertCount}
      />

      {/* Main content area */}
      <div className="flex-1 flex min-h-0">
        {/* Left: Camera list sidebar */}
        <CameraSidebar
          selectedIds={selectedCameraIds}
          onToggle={handleToggleCamera}
          categoryFilter={categoryFilter}
          onCategoryFilter={setCategoryFilter}
        />

        {/* Center: Camera grid */}
        <div className="flex-1 flex min-h-0">
          <CameraGrid
            selectedCameraIds={selectedCameraIds}
            preset={gridPreset}
            framesRef={framesRef}
            onFullscreen={handleFullscreen}
          />
        </div>

        {/* Right: Live detections */}
        <LiveDetectionsPanel
          detectionsRef={detectionsRef}
          onClickDetection={handleDetectionClick}
        />
      </div>
    </div>
  );
};

export default Verification;
