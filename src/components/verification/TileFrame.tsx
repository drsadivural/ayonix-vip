/**
 * A tile in the Live cameras grid: a header bar above the picture (status,
 * camera name, date and time, Capture frame, and a menu), a blue border when
 * it is the chosen tile, and the time over the picture's corner.
 */
import { memo, useEffect, useState, type ReactNode } from "react";
import { Camera, MoreHorizontal, Square, X, Plus } from "lucide-react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useI18n } from "@/contexts/I18nContext";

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

interface Props {
  name: string;
  online: boolean;
  selected: boolean;
  onSelect: () => void;
  onCapture: () => void;
  onShowAlone: () => void;
  onRemove: () => void;
  children: ReactNode;
}

const TileFrame = memo(function TileFrame({ name, online, selected, onSelect, onCapture, onShowAlone, onRemove, children }: Props) {
  const { t } = useI18n();
  const now = useClock();
  return (
    <div
      className={`h-full flex flex-col rounded-md overflow-hidden bg-card border-2 transition-colors ${selected ? "border-primary" : "border-border/40"}`}
      onMouseDownCapture={onSelect}
      data-testid="tile-frame"
      data-selected={selected || undefined}
    >
      <div className="flex items-center gap-2 px-3 h-10 flex-shrink-0 border-b border-border/40">
        <span className={`h-2.5 w-2.5 rounded-full flex-shrink-0 ${online ? "bg-[hsl(var(--success))]" : "bg-muted-foreground/50"}`} />
        <span className="font-semibold text-sm text-foreground truncate" title={name}>{name}</span>
        <span className="ml-auto text-xs text-foreground/80 tabular-nums whitespace-nowrap hidden sm:inline">
          {dateTime(now)} ({online ? t("liveView.live") : t("liveView.offline")})
        </span>
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onCapture(); }}
          className="p-1.5 rounded text-foreground/80 hover:text-foreground hover:bg-accent/30"
          title={t("liveView.captureFrame")}
          aria-label={t("liveView.captureFrame")}
        >
          <Camera className="w-4 h-4" />
        </button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="p-1.5 rounded text-foreground/80 hover:text-foreground hover:bg-accent/30"
              aria-label={t("liveView.tileMenu").replace("{name}", name)}
            >
              <MoreHorizontal className="w-4 h-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={onShowAlone}><Square className="w-4 h-4 mr-2" />{t("liveView.showAlone")}</DropdownMenuItem>
            <DropdownMenuItem onSelect={onCapture}><Camera className="w-4 h-4 mr-2" />{t("liveView.captureFrame")}</DropdownMenuItem>
            <DropdownMenuItem onSelect={onRemove}><X className="w-4 h-4 mr-2" />{t("liveView.removeFromView")}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className="relative flex-1 min-h-0" data-tile-picture>
        {children}
        <span className="pointer-events-none absolute bottom-2 left-2 z-40 rounded bg-black/70 px-2 py-0.5 text-sm text-white tabular-nums">
          {timeOnly(now)}
        </span>
      </div>
    </div>
  );
});

/** An empty place in the grid: choose a camera for it. */
export function AddCameraSlot({ onAdd }: { onAdd: () => void }) {
  const { t } = useI18n();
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
