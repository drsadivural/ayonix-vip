/**
 * A tile in the Live cameras grid. How much it shows follows its size:
 *
 * - full: a header bar above the picture (status, camera name, status icons,
 *   date and time, Capture frame, and a menu), and the time over the
 *   picture's corner. The picture can be zoomed and panned.
 * - compact: the name and status icons over the picture, the menu on hover.
 * - micro: a status dot and the name, nothing else.
 *
 * The chosen tile has a blue border. A tile is dragged to another place by
 * its header (full) or anywhere (compact, micro); the menu moves it one place
 * at a time for a keyboard or a touch screen.
 */
import { memo, useCallback, useEffect, useRef, useState, type DragEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { Camera, MoreHorizontal, Square, X, Plus, ZoomIn, ZoomOut, Scan, ArrowLeft, ArrowRight, Image as ImageIcon } from "lucide-react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useI18n } from "@/contexts/I18nContext";
import { clampZoom, NO_ZOOM, zoomAbout, type TileDensity, type TileFunctions, type Zoom } from "@/lib/liveLayout";
import { FunctionIcons } from "./live/FunctionIcons";
import { useLiveText } from "./live/strings";

/** The time now, updated each second. */
export function useClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const iv = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(iv);
  }, []);
  return now;
}

const p2 = (n: number) => String(n).padStart(2, "0");
export const dateTime = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
};
export const timeOnly = (t: number) => dateTime(t).slice(11);

/** The data a dragged tile carries: its camera's id. */
export const TILE_DRAG_TYPE = "application/x-ayonix-tile";

/** The ticking parts, on their own so a tile does not redraw each second. */
function HeaderClock({ online }: { online: boolean }) {
  const { t } = useI18n();
  const now = useClock();
  return (
    <span className="text-xs text-foreground/80 tabular-nums whitespace-nowrap hidden sm:inline">
      {dateTime(now)} ({online ? t("liveView.live") : t("liveView.offline")})
    </span>
  );
}
function CornerClock() {
  const now = useClock();
  return (
    <span className="pointer-events-none absolute bottom-2 left-2 z-40 rounded bg-black/70 px-2 py-0.5 text-sm text-white tabular-nums">
      {timeOnly(now)}
    </span>
  );
}

interface Props {
  name: string;
  online: boolean;
  selected: boolean;
  onSelect: () => void;
  onCapture: () => void;
  onShowAlone: () => void;
  onRemove: () => void;
  children: ReactNode;
  density?: TileDensity;
  /** The camera's functions, for the status icons. Left out: no icons (the viewer's own webcam). */
  functions?: TileFunctions | null;
  noEnrolled?: boolean;
  /** The picture is a still that refreshes, not a stream. */
  still?: boolean;
  /** The camera's id, carried when the tile is dragged. Left out: the tile cannot be dragged. */
  dragId?: string;
  /** Moves the tile one place back (-1) or forward (1). Left out: no such menu items. */
  onMove?: (by: -1 | 1) => void;
  /** The date and time in the header: only where the tile is wide enough to keep the camera's name readable. */
  clock?: boolean;
}

const TileFrame = memo(function TileFrame({
  name, online, selected, onSelect, onCapture, onShowAlone, onRemove, children,
  density = "full", functions = null, noEnrolled = false, still = false, dragId, onMove, clock = true,
}: Props) {
  const { t } = useI18n();
  const text = useLiveText();
  const [zoom, setZoom] = useState<Zoom>(NO_ZOOM);
  const pictureRef = useRef<HTMLDivElement>(null);
  const panRef = useRef<{ x: number; y: number; zoom: Zoom } | null>(null);
  const zoomable = density === "full";
  const zoomed = zoom.scale > 1;

  useEffect(() => { if (!zoomable) setZoom(NO_ZOOM); }, [zoomable]);

  // The wheel zooms the chosen tile about the pointer. Not passive: the page must not scroll with it.
  useEffect(() => {
    const el = pictureRef.current;
    if (!el || !zoomable || !selected) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const px = r.width ? (e.clientX - r.left) / r.width : 0.5;
      const py = r.height ? (e.clientY - r.top) / r.height : 0.5;
      setZoom((z) => zoomAbout(z, e.deltaY < 0 ? 1.25 : 0.8, px, py));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomable, selected]);

  const onPointerDown = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (!zoomed || e.button !== 0) return;
    panRef.current = { x: e.clientX, y: e.clientY, zoom };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  }, [zoomed, zoom]);
  const onPointerMove = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    const start = panRef.current;
    const el = pictureRef.current;
    if (!start || !el) return;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return;
    setZoom(clampZoom({ scale: start.zoom.scale, x: start.zoom.x + (e.clientX - start.x) / r.width, y: start.zoom.y + (e.clientY - start.y) / r.height }));
  }, []);
  const endPan = useCallback(() => { panRef.current = null; }, []);

  const onDragStart = useCallback((e: DragEvent<HTMLElement>) => {
    if (!dragId) return;
    e.dataTransfer.setData(TILE_DRAG_TYPE, dragId);
    e.dataTransfer.setData("text/plain", name);
    e.dataTransfer.effectAllowed = "move";
  }, [dragId, name]);

  const dot = <span className={`rounded-full flex-shrink-0 ${density === "full" ? "h-2.5 w-2.5" : "h-2 w-2"} ${online ? "bg-[hsl(var(--success))]" : "bg-muted-foreground/50"}`}
    role="img" aria-label={text(online ? "conn.online" : "conn.offline")} title={text(online ? "conn.online" : "conn.offline")} />;

  const menu = (trigger: string) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className={trigger} aria-label={t("liveView.tileMenu").replace("{name}", name)} onDoubleClick={(e) => e.stopPropagation()}>
          <MoreHorizontal className="w-4 h-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={onShowAlone}><Square className="w-4 h-4 mr-2" />{t("liveView.showAlone")}</DropdownMenuItem>
        <DropdownMenuItem onSelect={onCapture}><Camera className="w-4 h-4 mr-2" />{t("liveView.captureFrame")}</DropdownMenuItem>
        {zoomable && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => setZoom((z) => zoomAbout(z, 1.5))}><ZoomIn className="w-4 h-4 mr-2" />{text("zoomIn")}</DropdownMenuItem>
            <DropdownMenuItem disabled={!zoomed} onSelect={() => setZoom((z) => zoomAbout(z, 1 / 1.5))}><ZoomOut className="w-4 h-4 mr-2" />{text("zoomOut")}</DropdownMenuItem>
            <DropdownMenuItem disabled={!zoomed} onSelect={() => setZoom(NO_ZOOM)}><Scan className="w-4 h-4 mr-2" />{text("zoomReset")}</DropdownMenuItem>
          </>
        )}
        {onMove && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => onMove(-1)}><ArrowLeft className="w-4 h-4 mr-2 rtl:rotate-180" />{text("moveBack")}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onMove(1)}><ArrowRight className="w-4 h-4 mr-2 rtl:rotate-180" />{text("moveForward")}</DropdownMenuItem>
          </>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onRemove}><X className="w-4 h-4 mr-2" />{t("liveView.removeFromView")}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const frame = `h-full flex flex-col overflow-hidden bg-card transition-colors ${density === "full" ? "rounded-md border-2" : "rounded border"} ${selected ? "border-primary" : "border-border/40"}`;

  if (density !== "full") {
    return (
      <div
        className={`${frame} relative group/tile ${dragId ? "cursor-grab active:cursor-grabbing" : ""}`}
        onMouseDownCapture={onSelect}
        onDoubleClick={onShowAlone}
        draggable={!!dragId}
        onDragStart={onDragStart}
        title={density === "micro" ? name : undefined}
        data-testid="tile-frame"
        data-density={density}
        data-selected={selected || undefined}
      >
        <div className="relative flex-1 min-h-0" data-tile-picture>
          {children}
        </div>
        <div className="dark pointer-events-none absolute inset-x-0 top-0 z-40 flex items-center gap-1.5 bg-gradient-to-b from-black/75 to-transparent px-1.5 py-1 text-white">
          <span className="pointer-events-auto inline-flex">{dot}</span>
          <span className={`min-w-0 flex-1 truncate font-medium ${density === "micro" ? "text-10" : "text-xs"}`} title={name}>{name}</span>
          {density === "compact" && functions && <span className="pointer-events-auto inline-flex"><FunctionIcons functions={functions} noEnrolled={noEnrolled} tone="dark" size="xs" /></span>}
          {density === "compact" && still && <span role="img" aria-label={text("still")} title={text("still")} className="pointer-events-auto text-white/70"><ImageIcon className="w-3 h-3" aria-hidden="true" /></span>}
        </div>
        {density === "compact" && (
          <div className="absolute bottom-1 right-1 z-40 opacity-0 transition-opacity focus-within:opacity-100 group-hover/tile:opacity-100">
            {menu("rounded bg-black/70 p-1 text-white hover:bg-black/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring")}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className={frame} onMouseDownCapture={onSelect} data-testid="tile-frame" data-density="full" data-selected={selected || undefined}>
      <div
        className={`flex items-center gap-2 px-3 h-10 flex-shrink-0 border-b border-border/40 ${dragId ? "cursor-grab active:cursor-grabbing" : ""}`}
        draggable={!!dragId}
        onDragStart={onDragStart}
        aria-label={dragId ? text("dragHandle", { name }) : undefined}
        data-testid="tile-header"
      >
        {dot}
        <span className="min-w-0 flex-1 font-semibold text-sm text-foreground truncate" title={name}>{name}</span>
        {functions && <FunctionIcons functions={functions} noEnrolled={noEnrolled} />}
        {clock && <HeaderClock online={online} />}
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onCapture(); }}
          className="p-1.5 rounded text-foreground/80 hover:text-foreground hover:bg-accent/30"
          title={t("liveView.captureFrame")}
          aria-label={t("liveView.captureFrame")}
        >
          <Camera className="w-4 h-4" />
        </button>
        {menu("p-1.5 rounded text-foreground/80 hover:text-foreground hover:bg-accent/30")}
      </div>
      <div
        ref={pictureRef}
        className={`relative flex-1 min-h-0 overflow-hidden ${zoomed ? "cursor-move touch-none" : ""}`}
        data-tile-picture
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPan}
        onPointerCancel={endPan}
      >
        <div
          className="absolute inset-0"
          style={zoomed ? { transform: `translate(${(zoom.x * 100).toFixed(3)}%, ${(zoom.y * 100).toFixed(3)}%) scale(${zoom.scale.toFixed(3)})` } : undefined}
          data-testid="tile-zoom"
        >
          {children}
        </div>
        <CornerClock />
        {zoomed && (
          <button
            type="button"
            onClick={() => setZoom(NO_ZOOM)}
            onPointerDown={(e) => e.stopPropagation()}
            className="absolute bottom-2 right-2 z-40 rounded bg-black/70 px-2 py-0.5 text-sm text-white tabular-nums hover:bg-black/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label={text("zoomLevel", { n: zoom.scale.toFixed(1) })}
            title={text("zoomReset")}
            data-testid="tile-zoom-level"
          >
            {zoom.scale.toFixed(1)}×
          </button>
        )}
      </div>
    </div>
  );
});

/** An empty place in the grid: choose a camera for it. Small places show only the plus. */
export function AddCameraSlot({ onAdd, density = "full", label }: { onAdd: () => void; density?: TileDensity; label?: string }) {
  const { t } = useI18n();
  if (density !== "full") {
    return (
      <button
        type="button"
        onClick={onAdd}
        aria-label={label ?? t("liveView.addCamera")}
        title={label ?? t("liveView.addCamera")}
        className="h-full w-full flex items-center justify-center rounded border border-dashed border-border/50 bg-card/40 text-muted-foreground/60 hover:bg-accent/20 hover:text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        data-testid="add-camera-slot"
      >
        <Plus className={density === "micro" ? "w-3.5 h-3.5" : "w-5 h-5"} />
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={onAdd}
      className="h-full w-full flex flex-col items-center justify-center gap-2 rounded-md border-2 border-border/40 bg-card hover:bg-accent/20 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      data-testid="add-camera-slot"
    >
      <span className="flex h-12 w-12 items-center justify-center rounded border border-dashed border-foreground/50">
        <Plus className="w-6 h-6 text-foreground/80" />
      </span>
      <span className="text-base font-medium text-foreground">{t("liveView.addCamera")}</span>
      <span className="text-xs text-muted-foreground">{t("liveView.addCameraHint")}</span>
    </button>
  );
}

export default TileFrame;
