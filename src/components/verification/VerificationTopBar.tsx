import { memo, useState, useEffect } from "react";
import {
  Bell, Search, Plus, Shield, Settings2,
} from "lucide-react";
import GridPresetSelector from "./GridPresetSelector";
import type { GridPreset } from "@/types/verification";

interface VerificationTopBarProps {
  gridPreset: GridPreset;
  onGridPresetChange: (p: GridPreset) => void;
  activeCameraCount: number;
  alertCount: number;
  onSearch?: (query: string) => void;
  onSettings?: () => void;
}

const VerificationTopBar = memo(function VerificationTopBar({
  gridPreset,
  onGridPresetChange,
  activeCameraCount,
  alertCount,
  onSearch,
  onSettings,
}: VerificationTopBarProps) {
  const [time, setTime] = useState(new Date());
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");

  useEffect(() => {
    const iv = setInterval(() => setTime(new Date()), 1000);
    return () => clearInterval(iv);
  }, []);

  return (
    <div className="h-11 bg-[hsl(0,0%,6%)] border-b border-border/20 flex items-center justify-between px-4 flex-shrink-0">
      {/* Left: Title + zone */}
      <div className="flex items-center gap-4">
        <div className="flex items-center gap-2">
          <Shield className="w-4 h-4 text-primary" strokeWidth={1.5} />
          <span className="text-[13px] font-display text-foreground tracking-wider">Surveillance Console</span>
        </div>
        <div className="h-4 w-px bg-border/30" />
        <span className="text-[10px] text-muted-foreground/60 tracking-widest uppercase">
          {activeCameraCount} stream{activeCameraCount !== 1 ? "s" : ""} active
        </span>
      </div>

      {/* Center: Grid presets */}
      <div className="flex items-center gap-3">
        <GridPresetSelector
          value={gridPreset}
          onChange={onGridPresetChange}
          maxCameras={activeCameraCount}
        />
      </div>

      {/* Right: Time, search, alerts, settings */}
      <div className="flex items-center gap-3">
        <span className="text-[11px] text-muted-foreground/50 font-mono tracking-wider tabular-nums">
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
            className="w-40 bg-background border border-border/30 rounded px-2.5 py-1 text-[11px] text-foreground focus:outline-none focus:border-primary/40 transition-colors"
          />
        ) : (
          <button
            onClick={() => setSearchOpen(true)}
            className="p-1.5 rounded text-muted-foreground/40 hover:text-muted-foreground hover:bg-accent/20 transition-colors"
          >
            <Search className="w-3.5 h-3.5" strokeWidth={1.5} />
          </button>
        )}

        {/* Alerts */}
        <button className="relative p-1.5 rounded text-muted-foreground/40 hover:text-muted-foreground hover:bg-accent/20 transition-colors">
          <Bell className="w-3.5 h-3.5" strokeWidth={1.5} />
          {alertCount > 0 && (
            <span className="absolute -top-0.5 -right-0.5 w-3.5 h-3.5 bg-destructive rounded-full flex items-center justify-center text-[7px] text-white font-bold">
              {alertCount}
            </span>
          )}
        </button>

        {/* Settings */}
        <button
          onClick={onSettings}
          className="p-1.5 rounded text-muted-foreground/40 hover:text-muted-foreground hover:bg-accent/20 transition-colors"
        >
          <Settings2 className="w-3.5 h-3.5" strokeWidth={1.5} />
        </button>
      </div>
    </div>
  );
});

export default VerificationTopBar;
