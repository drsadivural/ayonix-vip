import { memo, useState, useEffect, useRef, type KeyboardEvent } from "react";
import {
  Bell, Search, Shield, Settings2, Cctv, FileVideo, ImageIcon, Lock,
} from "lucide-react";
import GridPresetSelector from "./GridPresetSelector";
import type { GridPreset } from "@/types/verification";
import { useI18n } from "@/contexts/I18nContext";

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
}: VerificationTopBarProps) {
  const { t } = useI18n();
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
    <div className="h-11 bg-card border-b border-border/20 flex items-center justify-between px-4 flex-shrink-0">
      {/* Left: Title + zone */}
      <div className="flex items-center gap-4">
        <div className="flex items-center gap-2">
          <Shield className="w-4 h-4 text-primary" strokeWidth={1.5} />
          <span className="text-13 font-display text-foreground tracking-wider">{source === "video" ? t("verifyVideo.inspection") : source === "image" ? t("verifyImage.title") : "Surveillance Console"}</span>
        </div>
        <div className="h-4 w-px bg-border/30" />
        <div role="tablist" aria-label={t("verifyVideo.sourceLabel")} className="flex items-center gap-0.5 rounded border border-border/30 p-0.5">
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
                className={`flex items-center gap-1.5 rounded px-2 py-1 text-11 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ${
                  selected
                    ? "text-primary bg-primary/10"
                    : "text-muted-foreground/70 hover:text-foreground hover:bg-accent/20"
                }`}
              >
                <Icon className="w-3.5 h-3.5" strokeWidth={1.5} />
                {t(labelKey)}
              </button>
            );
          })}
        </div>
        <div className="h-4 w-px bg-border/30" />
        {source === "live" ? (
          <span className="text-10 text-muted-foreground/80 tracking-widest uppercase">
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

      {/* Center: Grid presets (they arrange the live tiles) */}
      <div className="flex items-center gap-3">
        {source === "live" && (
          <GridPresetSelector
            value={gridPreset}
            onChange={onGridPresetChange}
            maxCameras={activeCameraCount}
          />
        )}
      </div>

      {/* Right: Time, search, alerts, settings */}
      <div className="flex items-center gap-3">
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
          onClick={onSettings}
          className="p-1.5 rounded text-muted-foreground/70 hover:text-muted-foreground hover:bg-accent/20 transition-colors"
        >
          <Settings2 className="w-3.5 h-3.5" strokeWidth={1.5} />
        </button>
      </div>
    </div>
  );
});

export default VerificationTopBar;
