import { memo } from "react";
import { ArrowLeft, User, AlertTriangle, MapPin, Camera, Clock } from "lucide-react";
import type { LiveDetection, PersonCategory } from "@/types/verification";
import { CATEGORY_COLORS } from "@/types/verification";

interface MatchDetailPanelProps {
  detection: LiveDetection;
  allDetections: LiveDetection[];
  onBack: () => void;
}

const CATEGORY_BADGE: Record<PersonCategory, string> = {
  VIP: "bg-[rgba(201,168,76,0.15)] text-[#C9A84C]",
  Employee: "bg-[rgba(74,158,191,0.15)] text-[#4A9EBF]",
  Guest: "bg-[rgba(122,138,122,0.15)] text-[#7A8A7A]",
  Blacklist: "bg-[rgba(192,57,43,0.25)] text-[#C0392B]",
};

const MatchDetailPanel = memo(function MatchDetailPanel({
  detection,
  allDetections,
  onBack,
}: MatchDetailPanelProps) {
  const rec = detection.face.recognition;
  if (!rec) return null;

  // Gather all past detections for the same person
  const history = allDetections
    .filter((d) => d.face.recognition?.personId === rec.personId)
    .sort((a, b) => b.timestamp - a.timestamp);

  const color = CATEGORY_COLORS[rec.category];
  const isBlacklist = rec.category === "Blacklist";

  const fmtTime = (ts: number) =>
    new Date(ts).toLocaleTimeString("en-US", {
      hour12: false,
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });

  const fmtDate = (ts: number) =>
    new Date(ts).toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
    });

  return (
    <div className="flex flex-col h-full">
      {/* Back button */}
      <button
        onClick={onBack}
        className="flex items-center gap-1.5 px-4 py-2.5 text-[10px] text-muted-foreground hover:text-foreground transition-colors border-b border-border/20"
      >
        <ArrowLeft className="w-3 h-3" strokeWidth={1.5} />
        Back to matches
      </button>

      {/* Person header */}
      <div className={`px-4 py-4 border-b border-border/20 ${isBlacklist ? "bg-destructive/5" : ""}`}>
        <div className="flex items-center gap-3">
          {/* Thumbnail */}
          <div
            className="w-12 h-12 rounded-lg flex-shrink-0 flex items-center justify-center"
            style={{ backgroundColor: `${color}20` }}
          >
            {rec.photoUrl ? (
              <img
                src={rec.photoUrl}
                alt={rec.name}
                className="w-full h-full rounded-lg object-cover"
              />
            ) : isBlacklist ? (
              <AlertTriangle className="w-5 h-5 text-destructive" strokeWidth={1.5} />
            ) : (
              <User className="w-5 h-5" strokeWidth={1.5} style={{ color }} />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="text-sm text-foreground font-semibold truncate">{rec.name}</h3>
            <span
              className={`inline-block text-[8px] px-1.5 py-0.5 rounded tracking-wider uppercase font-semibold mt-1 ${CATEGORY_BADGE[rec.category]}`}
            >
              {rec.category}
            </span>
          </div>
        </div>

        {/* Stats row */}
        <div className="flex items-center gap-4 mt-3 text-[9px]">
          <span className="text-muted-foreground/60">
            Best score:{" "}
            <span className="text-foreground/80 font-medium">
              {Math.round(
                Math.max(...history.map((h) => h.face.recognition?.confidence ?? 0)) * 100
              )}
              %
            </span>
          </span>
          <span className="text-muted-foreground/60">
            Seen:{" "}
            <span className="text-foreground/80 font-medium">{history.length}×</span>
          </span>
        </div>
      </div>

      {/* Match history */}
      <div className="px-4 py-2 border-b border-border/10">
        <span className="text-[8px] text-muted-foreground/40 tracking-wider uppercase">
          Match History
        </span>
      </div>

      <div className="flex-1 overflow-y-auto">
        {history.map((det) => {
          const r = det.face.recognition!;
          return (
            <div
              key={det.id}
              className="px-4 py-3 border-b border-border/10 hover:bg-accent/10 transition-colors"
            >
              <div className="flex items-start gap-2.5">
                {/* Mini thumbnail */}
                <div
                  className="w-8 h-8 rounded flex-shrink-0 flex items-center justify-center mt-0.5"
                  style={{ backgroundColor: `${CATEGORY_COLORS[r.category]}10` }}
                >
                  {r.photoUrl ? (
                    <img
                      src={r.photoUrl}
                      alt=""
                      className="w-full h-full rounded object-cover"
                    />
                  ) : (
                    <User className="w-3.5 h-3.5" strokeWidth={1.5} style={{ color: CATEGORY_COLORS[r.category] }} />
                  )}
                </div>

                <div className="min-w-0 flex-1 space-y-1">
                  {/* Date + time */}
                  <div className="flex items-center gap-1.5 text-[9px]">
                    <Clock className="w-3 h-3 text-muted-foreground/40" strokeWidth={1.5} />
                    <span className="text-muted-foreground/70">
                      {fmtDate(det.timestamp)} · {fmtTime(det.timestamp)}
                    </span>
                  </div>

                  {/* Camera + location */}
                  <div className="flex items-center gap-1.5 text-[9px]">
                    <Camera className="w-3 h-3 text-muted-foreground/40" strokeWidth={1.5} />
                    <span className="text-muted-foreground/70">{det.cameraName}</span>
                  </div>

                  {/* Score */}
                  <div className="flex items-center gap-1.5 text-[9px]">
                    <MapPin className="w-3 h-3 text-muted-foreground/40" strokeWidth={1.5} />
                    <span className="text-muted-foreground/50">
                      Score: {Math.round(r.confidence * 100)}%
                    </span>
                  </div>
                </div>
              </div>
            </div>
          );
        })}

        {history.length === 0 && (
          <div className="flex items-center justify-center h-20 text-[10px] text-muted-foreground/40">
            No history available
          </div>
        )}
      </div>
    </div>
  );
});

export default MatchDetailPanel;
