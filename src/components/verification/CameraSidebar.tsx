import { memo, useState } from "react";
import { Camera, Circle, Search, Filter, Video, Loader2 } from "lucide-react";
import type { PersonCategory } from "@/types/verification";

export interface SidebarCamera {
  id: string;
  name: string;
  status: "ONLINE" | "OFFLINE" | "ERROR" | "UNKNOWN";
  location?: string;
  fps: number;
  resolution: string;
}

interface CameraSidebarProps {
  cameras: SidebarCamera[];
  loading?: boolean;
  selectedIds: string[];
  onToggle: (cameraId: string) => void;
  categoryFilter: PersonCategory | null;
  onCategoryFilter: (cat: PersonCategory | null) => void;
}

const CATEGORIES: PersonCategory[] = ["VIP", "Employee", "Guest", "Blacklist"];

const CameraSidebar = memo(function CameraSidebar({
  cameras,
  loading,
  selectedIds,
  onToggle,
  categoryFilter,
  onCategoryFilter,
}: CameraSidebarProps) {
  const [search, setSearch] = useState("");

  const WEBCAM_ENTRY: SidebarCamera = {
    id: "webcam",
    name: "Local Webcam",
    status: "ONLINE",
    location: "Browser",
    fps: 30,
    resolution: "1280×720",
  };

  const allCameras = [WEBCAM_ENTRY, ...cameras];

  const filtered = allCameras.filter(
    (c) =>
      c.name.toLowerCase().includes(search.toLowerCase()) ||
      c.location?.toLowerCase().includes(search.toLowerCase())
  );

  const onlineCount = allCameras.filter((c) => c.status === "ONLINE").length;

  return (
    <div className="w-[180px] bg-[hsl(0,0%,6%)] border-r border-border/30 flex flex-col h-full">
      {/* Header */}
      <div className="px-4 py-3 border-b border-border/20">
        <div className="flex items-center justify-between mb-2">
          <span className="text-[10px] text-muted-foreground tracking-[0.2em] uppercase">Cameras</span>
          <span className="text-[10px] text-muted-foreground">
            {onlineCount}/{allCameras.length} online
          </span>
        </div>
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3 h-3 text-muted-foreground/50" strokeWidth={1.5} />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search cameras…"
            className="w-full bg-background border border-border/30 rounded pl-7 pr-3 py-1.5 text-[11px] text-foreground placeholder:text-muted-foreground/40 focus:outline-none focus:border-primary/30 transition-colors"
          />
        </div>
      </div>

      {/* Category filters */}
      <div className="px-3 py-2 border-b border-border/20">
        <div className="flex items-center gap-1 mb-1.5">
          <Filter className="w-3 h-3 text-muted-foreground/50" strokeWidth={1.5} />
          <span className="text-[9px] text-muted-foreground/60 tracking-widest uppercase">Quick Filters</span>
        </div>
        <div className="flex flex-wrap gap-1">
          <button
            onClick={() => onCategoryFilter(null)}
            className={`text-[9px] px-2 py-0.5 rounded tracking-wider uppercase transition-colors ${
              categoryFilter === null
                ? "bg-primary/20 text-primary"
                : "text-muted-foreground/50 hover:text-muted-foreground hover:bg-accent/30"
            }`}
          >
            All
          </button>
          {CATEGORIES.map((cat) => (
            <button
              key={cat}
              onClick={() => onCategoryFilter(categoryFilter === cat ? null : cat)}
              className={`text-[9px] px-2 py-0.5 rounded tracking-wider uppercase transition-colors ${
                categoryFilter === cat
                  ? "bg-primary/20 text-primary"
                  : "text-muted-foreground/50 hover:text-muted-foreground hover:bg-accent/30"
              }`}
            >
              {cat}
            </button>
          ))}
        </div>
      </div>

      {/* Camera list */}
      <div className="flex-1 overflow-y-auto py-1">
        {loading && (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="w-4 h-4 text-muted-foreground animate-spin" />
          </div>
        )}
        {filtered.map((cam) => {
          const selected = selectedIds.includes(cam.id);
          const isOnline = cam.status === "ONLINE";
          const isWebcam = cam.id === "webcam";
          const disabled = !selected && selectedIds.length >= 4;

          return (
            <button
              key={cam.id}
              onClick={() => !disabled && onToggle(cam.id)}
              disabled={disabled && !selected}
              className={`w-full flex items-center gap-2.5 px-3 py-2 text-left transition-all duration-200 ${
                selected
                  ? "bg-primary/8 border-l-2 border-primary"
                  : "border-l-2 border-transparent hover:bg-accent/20"
              } ${disabled && !selected ? "opacity-30 cursor-not-allowed" : ""}`}
            >
              <div className="relative flex-shrink-0">
                {isWebcam ? (
                  <Video className="w-4 h-4 text-primary/70" strokeWidth={1.5} />
                ) : (
                  <Camera className="w-4 h-4 text-muted-foreground/50" strokeWidth={1.5} />
                )}
                <Circle
                  className={`absolute -bottom-0.5 -right-0.5 w-2 h-2 ${
                    isOnline ? "text-[hsl(var(--success))] fill-[hsl(var(--success))]" : "text-muted-foreground/30 fill-muted-foreground/30"
                  }`}
                />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-[11px] text-foreground/90 truncate">{cam.name}</p>
                <p className="text-[9px] text-muted-foreground/50 tracking-wider">
                  {isWebcam ? "Real-time detection" : cam.location || cam.status}
                </p>
              </div>
              {selected && (
                <div className="w-4 h-4 rounded bg-primary/20 flex items-center justify-center">
                  <span className="text-[9px] text-primary font-semibold">
                    {selectedIds.indexOf(cam.id) + 1}
                  </span>
                </div>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
});

export default CameraSidebar;
