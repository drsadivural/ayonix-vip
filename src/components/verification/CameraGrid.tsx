import { memo } from "react";
import type { GridPreset, AnalyticsFrame, LiveDetection } from "@/types/verification";
import type { RecognitionState } from "@/hooks/useWebcamRecognition";
import type { CameraStreamHealth, OfflineWsDebug } from "@/hooks/useOfflineRecognition";
import type { SidebarCamera } from "./CameraSidebar";
import CameraTile from "./CameraTile";
import WebcamTile from "./WebcamTile";
import TileFrame, { AddCameraSlot } from "./TileFrame";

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
  /** The chosen tile (blue border): Capture frame takes its picture. */
  focusedId?: string | null;
  onFocus?: (cameraId: string) => void;
  onCapture?: (cameraId: string) => void;
  onRemove?: (cameraId: string) => void;
  onAddCamera?: () => void;
}

/** How many tiles each layout shows. */
export const PRESET_SLOTS: Record<GridPreset, number> = {
  "1x1": 1,
  "2x1": 2,
  "2x2": 4,
  "1+2": 3,
  "1+3": 4,
};

const GRID_CLASSES: Record<GridPreset, string> = {
  "1x1": "grid-cols-1 grid-rows-1",
  "2x1": "grid-cols-2 grid-rows-1",
  "2x2": "grid-cols-2 grid-rows-2",
  "1+2": "grid-cols-2 grid-rows-2",
  "1+3": "grid-cols-3 grid-rows-2",
};

/**
 * The tiles a layout shows: the first ones open, with the chosen tile kept in
 * view (in the last place) when it would fall outside.
 */
export function visibleTiles(ids: string[], preset: GridPreset, focusedId?: string | null): string[] {
  const n = PRESET_SLOTS[preset];
  const shown = ids.slice(0, n);
  if (focusedId && ids.includes(focusedId) && !shown.includes(focusedId)) shown[n - 1] = focusedId;
  return shown;
}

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
  focusedId,
  onFocus,
  onCapture,
  onRemove,
  onAddCamera,
}: CameraGridProps) {
  const shown = visibleTiles(selectedCameraIds, preset, focusedId);
  const empty = Math.max(0, PRESET_SLOTS[preset] - shown.length);

  return (
    <div className={`flex-1 min-h-0 grid gap-2 p-2 ${GRID_CLASSES[preset]}`} data-testid="camera-grid">
      {shown.map((camId, i) => {
        const isWebcam = camId === "webcam";
        const spanClass =
          preset === "1+2" && i === 0
            ? "row-span-2"
            : preset === "1+3" && i === 0
            ? "row-span-2 col-span-2"
            : "";
        const cam = isWebcam ? null : cameras.find((c) => c.id === camId);
        if (!isWebcam && !cam) return null;
        const name = isWebcam ? "Local Webcam" : cam!.name;
        const online = isWebcam || cam!.status === "ONLINE";

        return (
          <div key={camId} className={`min-h-0 ${spanClass}`} data-tile-id={camId}>
            <TileFrame
              name={name}
              online={online}
              selected={focusedId === camId}
              onSelect={() => onFocus?.(camId)}
              onCapture={() => onCapture?.(camId)}
              onShowAlone={() => onFullscreen?.(camId)}
              onRemove={() => onRemove?.(camId)}
            >
              {isWebcam ? (
                <WebcamTile
                  tileId="webcam"
                  label="Local Webcam"
                  framed
                  onFullscreen={() => onFullscreen?.(camId)}
                  onRecognitionUpdate={onRecognitionUpdate}
                  webcamDetectionsRef={webcamDetectionsRef}
                  webcamUnknownRecordsRef={webcamUnknownRecordsRef}
                />
              ) : (
                <CameraTile
                  cameraId={cam!.id}
                  cameraName={cam!.name}
                  resolution={cam!.resolution}
                  fps={cam!.fps}
                  status={cam!.status as "ONLINE" | "OFFLINE"}
                  location={cam!.location}
                  framesRef={framesRef}
                  framed
                  onFullscreen={onFullscreen}
                  onSnapshot={onCapture}
                  streamHealth={cameraHealth?.[cam!.id]}
                  wsDebug={wsDebugRef?.current.get(cam!.id)}
                />
              )}
            </TileFrame>
          </div>
        );
      })}
      {Array.from({ length: empty }, (_, i) => (
        <div key={`empty-${i}`} className="min-h-0">
          <AddCameraSlot onAdd={() => onAddCamera?.()} />
        </div>
      ))}
    </div>
  );
});

export default CameraGrid;
