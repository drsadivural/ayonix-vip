import { memo } from "react";
import type { GridPreset, AnalyticsFrame, LiveDetection } from "@/types/verification";
import type { RecognitionState } from "@/hooks/useWebcamRecognition";
import type { CameraStreamHealth, OfflineWsDebug } from "@/hooks/useOfflineRecognition";
import type { SidebarCamera } from "./CameraSidebar";
import CameraTile from "./CameraTile";
import WebcamTile from "./WebcamTile";

interface CameraGridProps {
  selectedCameraIds: string[];
  cameras: SidebarCamera[];
  preset: GridPreset;
  framesRef: React.MutableRefObject<Map<string, AnalyticsFrame>>;
  onFullscreen?: (cameraId: string) => void;
  onRecognitionUpdate?: (state: RecognitionState) => void;
  webcamDetectionsRef?: React.MutableRefObject<LiveDetection[]>;
  webcamUnknownRecordsRef?: React.MutableRefObject<import("@/lib/faceProcessing").UnknownRecord[]>;
  cameraHealth?: Record<string, CameraStreamHealth>;
  wsDebugRef?: React.MutableRefObject<Map<string, OfflineWsDebug>>;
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
  cameras,
  preset,
  framesRef,
  onFullscreen,
  onRecognitionUpdate,
  webcamDetectionsRef,
  webcamUnknownRecordsRef,
  cameraHealth,
  wsDebugRef,
}: CameraGridProps) {
  if (selectedCameraIds.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <div className="text-center space-y-3">
          <div className="w-16 h-16 rounded-full border border-border/50 flex items-center justify-center mx-auto">
            <span className="text-2xl text-muted-foreground/70">◉</span>
          </div>
          <p className="text-sm text-muted-foreground">Select cameras from the sidebar</p>
          <p className="text-xs text-muted-foreground/80">Choose up to 4 camera streams or a webcam</p>
        </div>
      </div>
    );
  }

  return (
    <div className={`flex-1 grid gap-1 p-1 ${GRID_CLASSES[preset]}`}>
      {selectedCameraIds.map((camId, i) => {
        const isWebcam = camId === "webcam";
        const spanClass =
          preset === "1+2" && i === 0
            ? "row-span-2"
            : preset === "1+3" && i === 0
            ? "row-span-2 col-span-2"
            : "";

        if (isWebcam) {
          return (
            <div key={camId} className={`min-h-0 ${spanClass}`}>
              <WebcamTile
                tileId="webcam"
                label="Local Webcam"
                onFullscreen={() => onFullscreen?.(camId)}
                onRecognitionUpdate={onRecognitionUpdate}
                webcamDetectionsRef={webcamDetectionsRef}
                webcamUnknownRecordsRef={webcamUnknownRecordsRef}
              />
            </div>
          );
        }

        const cam = cameras.find((c) => c.id === camId);
        if (!cam) return null;

        return (
          <div key={cam.id} className={`min-h-0 ${spanClass}`}>
            <CameraTile
              cameraId={cam.id}
              cameraName={cam.name}
              resolution={cam.resolution}
              fps={cam.fps}
              status={cam.status as "ONLINE" | "OFFLINE"}
              location={cam.location}
              framesRef={framesRef}
              onFullscreen={onFullscreen}
              streamHealth={cameraHealth?.[cam.id]}
              wsDebug={wsDebugRef?.current.get(cam.id)}
            />
          </div>
        );
      })}
    </div>
  );
});

export default CameraGrid;
