import { memo, useState, useEffect, useRef, type KeyboardEvent } from "react";
import {
  Bell, Search, Settings2, Cctv, FileVideo, ImageIcon, Lock, ChevronRight, CalendarDays,
} from "lucide-react";
import type { GridPreset } from "@/types/verification";
import { useI18n } from "@/contexts/I18nContext";
import { useNavigate } from "react-router-dom";
import { dayKey } from "./RecognitionTimeline";

/** What the console verifies: its live cameras, or a video file or a photo from this computer. */
export type VerificationSource = "live" | "video" | "image";

const SOURCES: Array<{ id: VerificationSource; labelKey: string; icon: typeof Cctv }> = [
  { id: "live", labelKey: "verifyVideo.sourceLive", icon: Cctv },
  { id: "video", labelKey: "verifyVideo.sourceVideo", icon: FileVideo },
  { id: "image", labelKey: "verifyImage.sourceImage", icon: ImageIcon },
];

interface VerificationTopBarProps {
  gridPreset: GridPreset;
  onGridPresetChange: (p: GridPreset) => void;
  activeCameraCount: number;
  alertCount: number;
  onSearch?: (query: string) => void;
  onSettings?: () => void;
  source: VerificationSource;
  onSourceChange: (source: VerificationSource) => void;
  /** Live cameras: following the present (Live), or looking back (Playback). */
  live?: boolean;
  onLiveChange?: (live: boolean) => void;
  /** The time looked at, and a day chosen to look at. */
  playhead?: number;
  onDayChange?: (day: string) => void;
}

const VerificationTopBar = memo(function VerificationTopBar({
  gridPreset,
  onGridPresetChange,
  activeCameraCount,
  alertCount,
  onSearch,
  onSettings,
  source,
  onSourceChange,
  live = true,
  onLiveChange,
  playhead,
  onDayChange,
}: VerificationTopBarProps) {
  void gridPreset;
  void onGridPresetChange;
  const { t } = useI18n();
  const navigate = useNavigate();
  const [time, setTime] = useState(new Date());
  const tabRefs = useRef<Partial<Record<VerificationSource, HTMLButtonElement | null>>>({});

  // Tabs pattern: arrow keys move between the two views.
  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const at = SOURCES.findIndex((s) => s.id === source);
    const next = SOURCES[(at + (e.key === "ArrowRight" ? 1 : SOURCES.length - 1)) % SOURCES.length].id;
    onSourceChange(next);
    tabRefs.current[next]?.focus();
  };
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");

  useEffect(() => {
    const iv = setInterval(() => setTime(new Date()), 1000);
    return () => clearInterval(iv);
  }, []);

  return (
    <div className="h-14 bg-card border-b border-border/40 flex items-center justify-between gap-3 px-4 flex-shrink-0 overflow-x-auto">
      {/* Left: Title + views */}
      <div className="flex items-center gap-4 shrink-0">
        {/* On a phone the bar scrolls sideways, and the title gives its room to the controls. */}
        <div className="hidden md:flex items-center gap-2">
          <span className="text-lg text-foreground whitespace-nowrap">{source === "video" ? t("verifyVideo.inspection") : source === "image" ? t("verifyImage.title") : t("liveView.title")}</span>
          <ChevronRight className="w-4 h-4 text-muted-foreground" />
        </div>
        <div role="tablist" aria-label={t("verifyVideo.sourceLabel")} className="flex items-center gap-1">
          {SOURCES.map(({ id, labelKey, icon: Icon }) => {
            const selected = source === id;
            return (
              <button
                key={id}
                ref={(el) => { tabRefs.current[id] = el; }}
                type="button"
                role="tab"
                id={`verification-source-${id}`}
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                onClick={() => onSourceChange(id)}
                onKeyDown={onTabKey}
                className={`flex items-center gap-2 rounded border px-3 h-9 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  selected
                    ? "text-foreground bg-primary/15 border-primary/70"
                    : "border-transparent text-foreground/80 hover:text-foreground hover:bg-accent/30"
                }`}
              >
                <Icon className="w-4 h-4" strokeWidth={1.75} />
                {t(labelKey)}
              </button>
            );
          })}
        </div>
        {source === "live" ? (
          <span className="sr-only">
            {activeCameraCount} stream{activeCameraCount !== 1 ? "s" : ""} active
          </span>
        ) : (
          <span
            className="flex items-center gap-1.5 rounded border border-border/60 px-2 py-0.5 text-11 text-foreground"
            title={t("verifyVideo.localHint")}
            data-testid="verification-local-badge"
          >
            <Lock className="w-3 h-3" strokeWidth={1.75} />
            {source === "video" ? t("verifyVideo.localVideo") : t("verifyImage.localImage")}
          </span>
        )}
      </div>

      {/* Right: Live | Playback and its day, time, search, alerts, settings */}
      <div className="flex items-center gap-3 shrink-0">
        {source === "live" && onLiveChange && (
          <>
            <div className="flex items-center rounded border border-border/60 overflow-hidden" role="group" aria-label={t("liveView.mode")} data-testid="live-mode">
              {[true, false].map((isLive) => (
                <button
                  key={String(isLive)}
                  type="button"
                  aria-pressed={live === isLive}
                  onClick={() => onLiveChange(isLive)}
                  className={`h-9 px-4 text-sm transition-colors ${live === isLive ? "bg-primary text-primary-foreground" : "text-foreground/80 hover:bg-accent/30"}`}
                >
                  {isLive ? t("liveView.live") : t("liveView.playback")}
                </button>
              ))}
            </div>
            {playhead !== undefined && onDayChange && (
              <label className="h-9 inline-flex items-center gap-2 rounded border border-border/60 px-3 text-sm cursor-pointer">
                <CalendarDays className="w-4 h-4 text-muted-foreground" />
                <input
                  type="date"
                  className="bg-transparent outline-none [color-scheme:light] dark:[color-scheme:dark]"
                  value={dayKey(playhead)}
                  max={dayKey(Date.now())}
                  onChange={(e) => e.target.value && onDayChange(e.target.value)}
                  aria-label={t("liveView.date")}
                  data-testid="live-day"
                />
              </label>
            )}
          </>
        )}
        <span className="text-11 text-muted-foreground/75 font-mono tracking-wider tabular-nums">
          {time.toLocaleTimeString("en-US", { hour12: false })}
        </span>

        <div className="h-4 w-px bg-border/30" />

        {/* Search */}
        {searchOpen ? (
          <input
            autoFocus
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onBlur={() => { setSearchOpen(false); onSearch?.(searchQuery); }}
            onKeyDown={(e) => e.key === "Enter" && (onSearch?.(searchQuery), setSearchOpen(false))}
            placeholder="Search person…"
            className="w-40 bg-background border border-border/30 rounded px-2.5 py-1 text-11 text-foreground focus:outline-none focus:border-primary/40 transition-colors"
          />
        ) : (
          <button
            onClick={() => setSearchOpen(true)}
            className="p-1.5 rounded text-muted-foreground/70 hover:text-muted-foreground hover:bg-accent/20 transition-colors"
          >
            <Search className="w-3.5 h-3.5" strokeWidth={1.5} />
          </button>
        )}

        {/* Alerts */}
        <button className="relative p-1.5 rounded text-muted-foreground/70 hover:text-muted-foreground hover:bg-accent/20 transition-colors">
          <Bell className="w-3.5 h-3.5" strokeWidth={1.5} />
          {alertCount > 0 && (
            <span className="absolute -top-0.5 -right-0.5 w-3.5 h-3.5 bg-destructive rounded-full flex items-center justify-center text-7 text-white font-bold">
              {alertCount}
            </span>
          )}
        </button>

        {/* Settings */}
        <button
          onClick={onSettings ?? (() => navigate("/settings"))}
          title={t("liveView.settings")}
          aria-label={t("liveView.settings")}
          className="p-1.5 rounded text-muted-foreground/70 hover:text-muted-foreground hover:bg-accent/20 transition-colors"
        >
          <Settings2 className="w-5 h-5" strokeWidth={1.5} />
        </button>
      </div>
    </div>
  );
});

export default VerificationTopBar;
