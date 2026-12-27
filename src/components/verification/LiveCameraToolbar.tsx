/**
 * The Live cameras toolbar: which cameras are in view (a picker with search
 * and filters, and a chip for each open one, or a count when there are
 * many), how many of them are online, the layout, saved layouts, and full
 * screen.
 */
import { memo, useState, type ReactNode } from "react";
import { Search, ChevronDown, X, Plus, Square, Columns2, LayoutGrid, Maximize, Check, ListPlus, Trash2 } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useI18n } from "@/contexts/I18nContext";
import type { GridPreset } from "@/types/verification";
import { GRID_SHAPES, MAX_PLACES, offeredLayouts } from "@/lib/liveLayout";
import { GridIcon } from "@/components/cameras/GridSizePicker";
import { useLiveText, type LiveTextKey } from "./live/strings";
import type { LivePlaces } from "./live/data";

export interface ToolbarCamera {
  id: string;
  name: string;
  online: boolean;
  location?: string;
  siteId?: string | null;
}

/** The most tiles in an arrangement: the biggest grid, full. */
export const MAX_TILES = MAX_PLACES;
/** With more cameras open than this, the toolbar counts them and does not list them. */
export const MAX_CHIPS = 4;

/** The small layouts are named; the bigger ones are drawn. */
const NAMED: Partial<Record<GridPreset, { labelKey: string; icon: typeof Square }>> = {
  "1x1": { labelKey: "liveView.layout1", icon: Square },
  "2x1": { labelKey: "liveView.layout2", icon: Columns2 },
  "2x2": { labelKey: "liveView.layout4", icon: LayoutGrid },
};

type StatusFilter = "all" | "online" | "offline";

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
  /** Sites and camera groups to filter the list by. */
  places?: LivePlaces;
  /** Adds several cameras at once (all those the filters show). */
  onAddMany?: (ids: string[]) => void;
  /** Removes every camera from view. */
  onClear?: () => void;
  /** The saved layouts menu, shown before the layout buttons. */
  savedLayouts?: ReactNode;
}

const LiveCameraToolbar = memo(function LiveCameraToolbar({
  cameras, selectedIds, onToggle, preset, onPresetChange, onFullscreen, pickerOpen, onPickerOpenChange,
  places, onAddMany, onClear, savedLayouts,
}: Props) {
  const { t } = useI18n();
  const text = useLiveText();
  const [status, setStatus] = useState<StatusFilter>("all");
  const [site, setSite] = useState("");
  const [group, setGroup] = useState("");
  const [ownOpen, setOwnOpen] = useState(false);
  const open = pickerOpen ?? ownOpen;
  const setOpen = onPickerOpenChange ?? setOwnOpen;
  const [query, setQuery] = useState("");

  const byId = new Map(cameras.map((c) => [c.id, c]));
  const openCams = selectedIds.map((id) => byId.get(id)).filter((c): c is ToolbarCamera => !!c);
  const online = openCams.filter((c) => c.online).length;
  // The one in use is always shown, whatever the cameras are now.
  const layouts = offeredLayouts(cameras.length, preset);
  const full = selectedIds.length >= MAX_TILES;
  const q = query.trim().toLowerCase();
  const sites = places?.sites ?? [];
  const groups = places?.groups ?? [];
  const inGroup = group ? new Set(groups.find((g) => g.id === group)?.cameraIds ?? []) : null;
  const listed = cameras.filter((c) =>
    (!q || `${c.name} ${c.location ?? ""}`.toLowerCase().includes(q))
    && (status === "all" || (status === "online") === c.online)
    && (!site || c.siteId === site)
    && (!inGroup || inGroup.has(c.id)));
  const toAdd = listed.filter((c) => !selectedIds.includes(c.id) && c.id !== "webcam").map((c) => c.id);
  const select = "h-8 min-w-0 flex-1 rounded border border-border/50 bg-background px-1.5 text-xs outline-none focus:border-primary/60";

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
        <PopoverContent align="start" className="w-[min(20rem,calc(100vw-2rem))] p-0">
          <div className="p-2 border-b border-border/40 space-y-2">
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("liveView.findCamera")}
              className="w-full h-8 rounded border border-border/50 bg-background px-2 text-sm outline-none focus:border-primary/60"
            />
            <div role="group" aria-label={text("filter.label")} className="flex gap-1" data-testid="live-camera-status-filter">
              {(["all", "online", "offline"] as const).map((s) => (
                <button key={s} type="button" aria-pressed={status === s} onClick={() => setStatus(s)}
                  className={`h-7 flex-1 rounded border px-2 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${status === s ? "border-primary/70 bg-primary/15 text-primary" : "border-border/50 text-foreground/80 hover:bg-accent/30"}`}>
                  {text(`filter.${s}` as LiveTextKey)}
                </button>
              ))}
            </div>
            {(sites.length > 0 || groups.length > 0) && (
              <div className="flex gap-1.5">
                {sites.length > 0 && (
                  <select value={site} onChange={(e) => setSite(e.target.value)} aria-label={text("filter.site")} className={select} data-testid="live-camera-site-filter">
                    <option value="">{text("filter.allSites")}</option>
                    {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                )}
                {groups.length > 0 && (
                  <select value={group} onChange={(e) => setGroup(e.target.value)} aria-label={text("filter.group")} className={select} data-testid="live-camera-group-filter">
                    <option value="">{text("filter.allGroups")}</option>
                    {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                  </select>
                )}
              </div>
            )}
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
          {onAddMany && toAdd.length > 1 && !full && (
            <div className="border-t border-border/40 p-2">
              <button type="button" onClick={() => onAddMany(toAdd)} data-testid="live-add-shown"
                className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded border border-primary/70 text-xs text-primary hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <ListPlus className="w-4 h-4" />{text("addShown", { n: toAdd.length })}
              </button>
            </div>
          )}
        </PopoverContent>
      </Popover>

      {openCams.length > MAX_CHIPS && (
        <span className={`${pill} border-border/60 bg-background/40 text-foreground pr-1.5`} data-testid="live-camera-count">
          {text("camerasInView", { n: openCams.length })}
          {onClear && (
            <button type="button" onClick={onClear} className="ml-1 p-1 rounded text-muted-foreground hover:text-foreground hover:bg-accent/30"
              aria-label={text("clearView")} title={text("clearView")}>
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </span>
      )}

      {openCams.length <= MAX_CHIPS && openCams.map((c) => (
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

      {/* On a phone the layout buttons stay on one row that scrolls sideways. */}
      <div className="ml-auto flex max-w-full items-center gap-2 overflow-x-auto sm:flex-wrap sm:justify-end sm:overflow-visible [&>*]:shrink-0">
        {savedLayouts}
        {layouts.length > 1 && (
          <div role="group" aria-label={text("gridSize")} className="flex items-center gap-2 sm:flex-wrap [&>*]:shrink-0" data-testid="live-layouts">
            {layouts.map((p) => {
              const on = preset === p;
              const named = NAMED[p];
              const tone = on ? "border-primary/70 bg-primary/15 text-primary" : "border-border/60 bg-background/40 text-foreground/90 hover:bg-accent/30";
              if (named) {
                const Icon = named.icon;
                return (
                  <button key={p} type="button" onClick={() => onPresetChange(p)} aria-pressed={on} className={`${pill} ${tone}`}>
                    <Icon className="w-4 h-4" /> {t(named.labelKey)}
                  </button>
                );
              }
              const label = p.replace("x", "×");
              return (
                <button key={p} type="button" onClick={() => onPresetChange(p)} aria-pressed={on} aria-label={label} title={label} className={`${pill} ${tone} px-2.5`}>
                  <GridIcon n={GRID_SHAPES[p].cols} className="h-4 w-4" /> <span aria-hidden="true">{label}</span>
                </button>
              );
            })}
          </div>
        )}
        <button type="button" onClick={onFullscreen} className={`${pill} border-border/60 bg-background/40 text-foreground/90 hover:bg-accent/30`}>
          <Maximize className="w-4 h-4" /> {t("liveView.fullScreen")}
        </button>
      </div>
    </div>
  );
});

export default LiveCameraToolbar;
