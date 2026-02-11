import { memo, useState, useEffect } from "react";
import { User, AlertTriangle } from "lucide-react";
import type { LiveDetection, PersonCategory } from "@/types/verification";
import { CATEGORY_COLORS } from "@/types/verification";

interface LiveDetectionsPanelProps {
  detectionsRef: React.MutableRefObject<LiveDetection[]>;
  onClickDetection?: (detection: LiveDetection) => void;
}

const CATEGORY_BADGE_CLASSES: Record<PersonCategory, string> = {
  VIP: "bg-[rgba(201,168,76,0.15)] text-[#C9A84C]",
  Employee: "bg-[rgba(74,158,191,0.15)] text-[#4A9EBF]",
  Guest: "bg-[rgba(122,138,122,0.15)] text-[#7A8A7A]",
  Blacklist: "bg-[rgba(192,57,43,0.25)] text-[#C0392B]",
};

const LiveDetectionsPanel = memo(function LiveDetectionsPanel({
  detectionsRef,
  onClickDetection,
}: LiveDetectionsPanelProps) {
  // Refresh the list at a manageable rate (2Hz)
  const [detections, setDetections] = useState<LiveDetection[]>([]);
  
  useEffect(() => {
    const iv = setInterval(() => {
      setDetections([...detectionsRef.current].slice(0, 30));
    }, 500);
    return () => clearInterval(iv);
  }, [detectionsRef]);

  return (
    <div className="w-[260px] bg-[hsl(0,0%,6%)] border-l border-border/30 flex flex-col h-full">
      {/* Header */}
      <div className="px-4 py-3 border-b border-border/20">
        <div className="flex items-center justify-between">
          <span className="text-[10px] text-muted-foreground tracking-[0.2em] uppercase">
            Live Detections
          </span>
          <span className="text-[10px] text-muted-foreground/50">
            {detections.length} recent
          </span>
        </div>
      </div>

      {/* Detections list */}
      <div className="flex-1 overflow-y-auto">
        {detections.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-center px-4">
            <User className="w-8 h-8 text-muted-foreground/15 mb-2" strokeWidth={1} />
            <p className="text-[11px] text-muted-foreground/40">No detections yet</p>
            <p className="text-[9px] text-muted-foreground/25 mt-1">Select cameras to start monitoring</p>
          </div>
        ) : (
          detections.map((det) => {
            const rec = det.face.recognition;
            if (!rec) return null;
            const isBlacklist = rec.category === "Blacklist";
            const time = new Date(det.timestamp).toLocaleTimeString("en-US", {
              hour12: false,
              hour: "2-digit",
              minute: "2-digit",
              second: "2-digit",
            });

            return (
              <button
                key={det.id}
                onClick={() => onClickDetection?.(det)}
                className={`w-full px-3 py-2.5 text-left border-b border-border/10 hover:bg-accent/15 transition-colors ${
                  isBlacklist ? "bg-destructive/5 hover:bg-destructive/10" : ""
                }`}
              >
                <div className="flex items-start gap-2.5">
                  {/* Avatar placeholder */}
                  <div
                    className="w-8 h-8 rounded flex-shrink-0 flex items-center justify-center"
                    style={{ backgroundColor: `${CATEGORY_COLORS[rec.category]}15` }}
                  >
                    {isBlacklist ? (
                      <AlertTriangle className="w-3.5 h-3.5 text-destructive" strokeWidth={1.5} />
                    ) : (
                      <User className="w-3.5 h-3.5" strokeWidth={1.5} style={{ color: CATEGORY_COLORS[rec.category] }} />
                    )}
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[11px] text-foreground/90 font-medium truncate">
                        {rec.name}
                      </span>
                      <span className={`text-[8px] px-1.5 py-0.5 rounded tracking-wider uppercase font-semibold ${CATEGORY_BADGE_CLASSES[rec.category]}`}>
                        {rec.category}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 mt-0.5">
                      <span className="text-[9px] text-muted-foreground/50">{det.cameraName}</span>
                      <span className="text-[9px] text-muted-foreground/30">·</span>
                      <span className="text-[9px] text-muted-foreground/40">{Math.round(rec.confidence * 100)}%</span>
                    </div>
                    <span className="text-[9px] text-muted-foreground/30">{time}</span>
                  </div>
                </div>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
});

export default LiveDetectionsPanel;
