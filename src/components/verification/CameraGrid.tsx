import { memo } from "react";
import type { GridPreset, AnalyticsFrame } from "@/types/verification";
import CameraTile from "./CameraTile";
import { MOCK_CAMERAS } from "@/lib/mockAnalytics";

interface CameraGridProps {
  selectedCameraIds: string[];
  preset: GridPreset;
  framesRef: React.MutableRefObject<Map<string, AnalyticsFrame>>;
  onFullscreen?: (cameraId: string) => void;
}

const GRID_CLASSES: Record<GridPreset, string> = {
  "1x1": "grid-cols-1 grid-rows-1",
  "2x1": "grid-cols-2 grid-rows-1",
  "2x2": "grid-cols-2 grid-rows-2",
  "1+2": "grid-cols-2 grid-rows-2",
  "1+3": "grid-cols-3 grid-rows-2",
};

const CameraGrid = memo(function CameraGrid({
  selectedCameraIds,
  preset,
  framesRef,
  onFullscreen,
}: CameraGridProps) {
  const cameras = selectedCameraIds
    .map((id) => MOCK_CAMERAS.find((c) => c.id === id))
    .filter(Boolean) as typeof MOCK_CAMERAS;

  if (cameras.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <div className="text-center space-y-3">
          <div className="w-16 h-16 rounded-full border border-border/50 flex items-center justify-center mx-auto">
            <span className="text-2xl text-muted-foreground/30">◉</span>
          </div>
          <p className="text-sm text-muted-foreground">Select cameras from the sidebar</p>
          <p className="text-xs text-muted-foreground/60">Choose up to 4 camera streams</p>
        </div>
      </div>
    );
  }

  return (
    <div className={`flex-1 grid gap-1 p-1 ${GRID_CLASSES[preset]}`}>
      {cameras.map((cam, i) => {
        // For "1+2" preset, first camera spans full left column
        const spanClass =
          preset === "1+2" && i === 0
            ? "row-span-2"
            : preset === "1+3" && i === 0
            ? "row-span-2 col-span-2"
            : "";

        return (
          <div key={cam.id} className={`min-h-0 ${spanClass}`}>
            <CameraTile
              cameraId={cam.id}
              cameraName={cam.name}
              resolution={cam.resolution}
              fps={cam.fps}
              status={cam.status}
              location={cam.location}
              framesRef={framesRef}
              onFullscreen={onFullscreen}
            />
          </div>
        );
      })}
    </div>
  );
});

export default CameraGrid;
