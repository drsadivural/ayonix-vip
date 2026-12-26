/**
 * The Live cameras toolbar: which cameras are in view (a picker, and a chip
 * for each open one), how many of them are online, the layout, and full
 * screen.
 */
import { memo, useState } from "react";
import { Search, ChevronDown, X, Plus, Square, Columns2, LayoutGrid, Maximize, Check } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useI18n } from "@/contexts/I18nContext";
import type { GridPreset } from "@/types/verification";

export interface ToolbarCamera {
  id: string;
  name: string;
  online: boolean;
  location?: string;
}

/** The most tiles in view at once. */
export const MAX_TILES = 4;

/** `needs`: the cameras there must be before a layout is worth offering. */
const LAYOUTS: Array<{ preset: GridPreset; labelKey: string; icon: typeof Square; needs: number }> = [
  { preset: "1x1", labelKey: "liveView.layout1", icon: Square, needs: 1 },
  { preset: "2x1", labelKey: "liveView.layout2", icon: Columns2, needs: 2 },
  { preset: "2x2", labelKey: "liveView.layout4", icon: LayoutGrid, needs: 3 },
];

interface Props {
  cameras: ToolbarCamera[];
  selectedIds: string[];
  onToggle: (id: string) => void;
  preset: GridPreset;
  onPresetChange: (p: GridPreset) => void;
  onFullscreen: () => void;
  /** Opens the picker from outside (an empty tile's Add camera). */
  pickerOpen?: boolean;
  onPickerOpenChange?: (open: boolean) => void;
}

const LiveCameraToolbar = memo(function LiveCameraToolbar({
  cameras, selectedIds, onToggle, preset, onPresetChange, onFullscreen, pickerOpen, onPickerOpenChange,
}: Props) {
  const { t } = useI18n();
  const [ownOpen, setOwnOpen] = useState(false);
  const open = pickerOpen ?? ownOpen;
  const setOpen = onPickerOpenChange ?? setOwnOpen;
  const [query, setQuery] = useState("");

  const byId = new Map(cameras.map((c) => [c.id, c]));
  const openCams = selectedIds.map((id) => byId.get(id)).filter((c): c is ToolbarCamera => !!c);
  const online = openCams.filter((c) => c.online).length;
  // The one in use is always shown, whatever the cameras are now.
  const layouts = LAYOUTS.filter((l) => l.needs <= cameras.length || l.preset === preset);
  const full = selectedIds.length >= MAX_TILES;
  const q = query.trim().toLowerCase();
  const listed = q ? cameras.filter((c) => `${c.name} ${c.location ?? ""}`.toLowerCase().includes(q)) : cameras;

  const pill = "h-10 inline-flex items-center gap-2 rounded border px-3 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

  return (
    <div className="flex flex-wrap items-center gap-2.5 px-4 py-2.5 border-b border-border/40 bg-card flex-shrink-0" data-testid="live-camera-toolbar">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button type="button" className={`${pill} w-60 justify-between border-border/60 bg-background/40 text-foreground/90 hover:bg-accent/30`} data-testid="live-camera-picker">
            <span className="inline-flex items-center gap-2"><Search className="w-4 h-4 text-muted-foreground" />{t("liveView.selectCameras")}</span>
            <ChevronDown className="w-4 h-4 text-muted-foreground" />
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-72 p-0">
          <div className="p-2 border-b border-border/40">
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("liveView.findCamera")}
              className="w-full h-8 rounded border border-border/50 bg-background px-2 text-sm outline-none focus:border-primary/60"
            />
          </div>
          <ul className="max-h-72 overflow-y-auto py-1" role="listbox" aria-multiselectable="true">
            {listed.map((c) => {
              const on = selectedIds.includes(c.id);
              const disabled = !on && full;
              return (
                <li key={c.id}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={on}
                    disabled={disabled}
                    onClick={() => onToggle(c.id)}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-left text-sm hover:bg-accent/30 disabled:opacity-40"
                  >
                    <span className={`flex h-4 w-4 items-center justify-center rounded border ${on ? "bg-primary border-primary text-primary-foreground" : "border-border"}`}>
                      {on && <Check className="w-3 h-3" />}
                    </span>
                    <span className={`h-2 w-2 rounded-full ${c.online ? "bg-[hsl(var(--success))]" : "bg-muted-foreground/50"}`} />
                    <span className="flex-1 min-w-0 truncate">{c.name}</span>
                    {c.location && <span className="text-xs text-muted-foreground truncate max-w-[6rem]">{c.location}</span>}
                  </button>
                </li>
              );
            })}
            {listed.length === 0 && <li className="px-3 py-2 text-sm text-muted-foreground">{t("liveView.noCameras")}</li>}
          </ul>
          {full && <p className="px-3 py-2 border-t border-border/40 text-xs text-muted-foreground">{t("liveView.maxTiles").replace("{n}", String(MAX_TILES))}</p>}
        </PopoverContent>
      </Popover>

      {openCams.map((c) => (
        <span key={c.id} className={`${pill} border-border/60 bg-background/40 text-foreground pr-1.5`} data-testid="live-camera-chip">
          <span className={`h-2.5 w-2.5 rounded-full ${c.online ? "bg-[hsl(var(--success))]" : "bg-muted-foreground/50"}`} />
          <span className="max-w-[10rem] truncate">{c.name}</span>
          <button
            type="button"
            onClick={() => onToggle(c.id)}
            className="ml-1 p-1 rounded text-muted-foreground hover:text-foreground hover:bg-accent/30"
            aria-label={t("liveView.removeCamera").replace("{name}", c.name)}
            title={t("liveView.removeCamera").replace("{name}", c.name)}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </span>
      ))}

      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={full}
        className={`${pill} border-primary/70 text-primary hover:bg-primary/10 disabled:opacity-40`}
        data-testid="live-add-camera"
      >
        <Plus className="w-4 h-4" /> {t("liveView.addCamera")}
      </button>

      {openCams.length > 0 && (
        <>
          <span className="mx-1 h-6 w-px bg-border/50" />
          <span className={`text-sm ${online === openCams.length ? "text-[hsl(var(--success))]" : "text-amber-600 dark:text-amber-400"}`} data-testid="live-online-count">
            {t("liveView.online").replace("{n}", String(online)).replace("{of}", String(openCams.length))}
          </span>
        </>
      )}

      <div className="ml-auto flex items-center gap-2">
        {layouts.length > 1 && layouts.map(({ preset: p, labelKey, icon: Icon }) => {
          const on = preset === p;
          return (
            <button
              key={p}
              type="button"
              onClick={() => onPresetChange(p)}
              aria-pressed={on}
              className={`${pill} ${on ? "border-primary/70 bg-primary/15 text-primary" : "border-border/60 bg-background/40 text-foreground/90 hover:bg-accent/30"}`}
            >
              <Icon className="w-4 h-4" /> {t(labelKey)}
            </button>
          );
        })}
        <button type="button" onClick={onFullscreen} className={`${pill} border-border/60 bg-background/40 text-foreground/90 hover:bg-accent/30`}>
          <Maximize className="w-4 h-4" /> {t("liveView.fullScreen")}
        </button>
      </div>
    </div>
  );
});

export default LiveCameraToolbar;
