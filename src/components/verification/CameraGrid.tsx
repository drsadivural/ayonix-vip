/**
 * The live camera grid: the layout's places, each with a camera's tile or an
 * empty place to fill.
 *
 * Up to four columns the grid fills its panel. Bigger grids keep a readable
 * tile and scroll, and only the places in view are built: a 32x32 wall is a
 * thousand places and a screenful of tiles. How much picture each tile asks
 * for follows its size and a budget of moving pictures (lib/liveLayout).
 *
 * A tile is dragged onto another place to move it; what was there takes its
 * place.
 */
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent } from "react";
import type { GridPreset, AnalyticsFrame, LiveDetection } from "@/types/verification";
import type { RecognitionState } from "@/hooks/useWebcamRecognition";
import type { CameraStreamHealth, OfflineWsDebug } from "@/hooks/useOfflineRecognition";
import type { SidebarCamera } from "./CameraSidebar";
import CameraTile from "./CameraTile";
import WebcamTile from "./WebcamTile";
import TileFrame, { AddCameraSlot, TILE_DRAG_TYPE } from "./TileFrame";
import {
  densityFor, GRID_GAP, GRID_PAD, GRID_SHAPES, gridGeometry, openIds, placesInView, shownTiles, streamPlan,
  type StreamMode, type TileFunctions, type Tiles,
} from "@/lib/liveLayout";
import { useLiveText } from "./live/strings";

interface CameraGridProps {
  /** The cameras open, in order. Used when `tiles` is not given. */
  selectedCameraIds: string[];
  /** The arrangement: one entry per place, null for an empty one. */
  tiles?: Tiles;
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
  /** A tile was dropped on a place: put that camera there. */
  onPlace?: (cameraId: string, place: number) => void;
  /** Each camera's functions, for the status icons. */
  functions?: Record<string, TileFunctions>;
  noEnrolled?: boolean;
  /** The cameras showing a moving picture now: the ones worth analysing live. */
  onLiveChange?: (cameraIds: string[]) => void;
}

/** How many tiles each layout shows. */
export const PRESET_SLOTS: Record<GridPreset, number> = Object.fromEntries(
  Object.entries(GRID_SHAPES).map(([preset, shape]) => [preset, shape.places]),
) as Record<GridPreset, number>;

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

/** Without a measured panel (before the first layout, or in a test) at most this many places are built. */
const UNMEASURED_PLACES = 64;

const sameIds = (a: string[], b: string[]) => a.length === b.length && a.every((id, i) => id === b[i]);

const CameraGrid = memo(function CameraGrid({
  selectedCameraIds, tiles, cameras, preset, framesRef, onFullscreen, onRecognitionUpdate,
  webcamDetectionsRef, webcamUnknownRecordsRef, cameraHealth, wsDebugRef, focusedId, onFocus,
  onCapture, onRemove, onAddCamera, onPlace, functions, noEnrolled, onLiveChange,
}: CameraGridProps) {
  const text = useLiveText();
  const shape = GRID_SHAPES[preset];
  const arrangement = tiles ?? selectedCameraIds;
  const { tiles: shown, arranged } = useMemo(() => shownTiles(arrangement, preset, focusedId), [arrangement, preset, focusedId]);
  const byId = useMemo(() => new Map(cameras.map((c) => [c.id, c])), [cameras]);

  // The panel's size and scroll position, read on resize and (once a frame) on scroll.
  const scrollRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ w: 0, h: 0, left: 0, top: 0 });
  const read = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    setView((v) => {
      const next = { w: el.clientWidth, h: el.clientHeight, left: Math.abs(el.scrollLeft), top: el.scrollTop };
      return v.w === next.w && v.h === next.h && v.left === next.left && v.top === next.top ? v : next;
    });
  }, []);
  useLayoutEffect(read, [read, preset]);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let frame = 0;
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; read(); }); };
    el.addEventListener("scroll", onScroll, { passive: true });
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(read);
    ro?.observe(el);
    window.addEventListener("resize", read);
    return () => {
      el.removeEventListener("scroll", onScroll);
      ro?.disconnect();
      window.removeEventListener("resize", read);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [read]);

  const measured = view.w > 0 && view.h > 0;
  const geo = useMemo(() => gridGeometry(view.w, view.h, shape), [view.w, view.h, shape]);
  const spans = preset === "1+2" || preset === "1+3";
  // A grid that fits is laid out by the browser; one that scrolls gets exact tile sizes.
  const exact = measured && geo.scrolls && !spans;
  const inView = useMemo(
    () => (exact ? placesInView(view.left, view.top, view.w, view.h, geo, shape) : null),
    [exact, view.left, view.top, view.w, view.h, geo, shape],
  );
  const tileW = measured ? geo.tileW : shape.cols <= 2 ? 640 : 320;
  const density = densityFor(spans ? 640 : tileW);
  const plan = useMemo(() => {
    const limit = measured ? null : new Set(Array.from({ length: Math.min(shown.length, UNMEASURED_PLACES) }, (_, i) => i));
    return streamPlan(shown, inView ?? limit, tileW, shape.places, focusedId);
  }, [shown, inView, measured, tileW, shape.places, focusedId]);

  // Tell the page which cameras show a moving picture, so it analyses those and no others.
  const liveRef = useRef<string[]>([]);
  useEffect(() => {
    // Not before the panel is measured: the first guess would open connections only to close them.
    if (!onLiveChange || !measured) return;
    const live = shown.filter((id, i): id is string => id != null && (plan[i] === "main" || plan[i] === "sub"));
    if (!sameIds(live, liveRef.current)) { liveRef.current = live; onLiveChange(live); }
  }, [shown, plan, onLiveChange, measured]);

  // Dragging a tile onto a place.
  const [over, setOver] = useState<number | null>(null);
  const canDrop = arranged && !!onPlace;
  const onDragOver = useCallback((e: DragEvent<HTMLDivElement>, place: number) => {
    if (!canDrop || !Array.from(e.dataTransfer.types).includes(TILE_DRAG_TYPE)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setOver(place);
  }, [canDrop]);
  const onDrop = useCallback((e: DragEvent<HTMLDivElement>, place: number) => {
    setOver(null);
    const id = e.dataTransfer.getData(TILE_DRAG_TYPE);
    if (!canDrop || !id) return;
    e.preventDefault();
    onPlace?.(id, place);
  }, [canDrop, onPlace]);

  const count = openIds(shown).length;
  const style = exact
    ? { gridTemplateColumns: `repeat(${shape.cols}, ${geo.tileW}px)`, gridAutoRows: `${geo.tileH}px`, width: geo.width, height: geo.height, gap: GRID_GAP, padding: GRID_PAD }
    : { gridTemplateColumns: `repeat(${shape.cols}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${shape.rows}, minmax(0, 1fr))`, gap: GRID_GAP, padding: GRID_PAD };

  return (
    <div ref={scrollRef} className={`flex-1 min-h-0 min-w-0 ${exact ? "overflow-auto" : "overflow-hidden"}`} data-testid="camera-grid-scroll">
      <div
        className={`grid ${exact ? "" : "h-full w-full"}`}
        style={style}
        data-testid="camera-grid"
        data-layout={preset}
        data-density={density}
        data-places={shape.places}
        data-open={count}
      >
        {shown.map((camId, i) => {
          const stream: StreamMode = plan[i];
          const place = (
            children: React.ReactNode, key: string, extra = "", id?: string,
          ) => (
            <div
              key={key}
              className={`min-h-0 min-w-0 ${extra} ${over === i ? "rounded-md outline outline-2 outline-offset-1 outline-primary" : ""}`}
              data-tile-id={id}
              data-place={i}
              data-stream={id ? stream : undefined}
              onDragOver={(e) => onDragOver(e, i)}
              onDragLeave={() => setOver((o) => (o === i ? null : o))}
              onDrop={(e) => onDrop(e, i)}
            >
              {children}
            </div>
          );
          // Out of view: a blank of the right size, nothing more.
          if (inView && !inView.has(i)) return place(null, `far-${i}`, "", camId ?? undefined);
          if (camId == null) {
            return place(<AddCameraSlot onAdd={() => onAddCamera?.()} density={density} label={text("emptyPlace", { n: i + 1 })} />, `empty-${i}`);
          }
          const isWebcam = camId === "webcam";
          const spanClass = preset === "1+2" && i === 0 ? "row-span-2" : preset === "1+3" && i === 0 ? "row-span-2 col-span-2" : "";
          const cam = isWebcam ? null : byId.get(camId);
          if (!isWebcam && !cam) return place(null, `gone-${i}`);
          const name = isWebcam ? "Local Webcam" : cam!.name;
          const online = isWebcam || cam!.status === "ONLINE";
          return place(
            <TileFrame
              name={name}
              online={online}
              selected={focusedId === camId}
              onSelect={() => onFocus?.(camId)}
              onCapture={() => onCapture?.(camId)}
              onShowAlone={() => onFullscreen?.(camId)}
              onRemove={() => onRemove?.(camId)}
              density={density}
              functions={isWebcam ? null : functions?.[camId] ?? null}
              noEnrolled={noEnrolled}
              still={stream === "still"}
              clock={spans || tileW >= 460}
              dragId={canDrop ? camId : undefined}
              onMove={canDrop ? (by) => onPlace?.(camId, Math.min(shape.places - 1, Math.max(0, i + by))) : undefined}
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
                  stream={stream}
                  density={density}
                />
              )}
            </TileFrame>,
            camId, spanClass, camId,
          );
        })}
      </div>
    </div>
  );
});

export default CameraGrid;
