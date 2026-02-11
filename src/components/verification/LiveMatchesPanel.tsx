import { memo, useState, useEffect } from "react";
import { User, AlertTriangle, Loader2, UserX, Search } from "lucide-react";
import type { LiveDetection, PersonCategory } from "@/types/verification";
import { CATEGORY_COLORS } from "@/types/verification";
import type { RecognitionState } from "@/hooks/useWebcamRecognition";

interface LiveMatchesPanelProps {
  detectionsRef: React.MutableRefObject<LiveDetection[]>;
  recognitionState?: RecognitionState;
  onClickDetection?: (detection: LiveDetection) => void;
}

const CATEGORY_BADGE_CLASSES: Record<PersonCategory, string> = {
  VIP: "bg-[rgba(201,168,76,0.15)] text-[#C9A84C]",
  Employee: "bg-[rgba(74,158,191,0.15)] text-[#4A9EBF]",
  Guest: "bg-[rgba(122,138,122,0.15)] text-[#7A8A7A]",
  Blacklist: "bg-[rgba(192,57,43,0.25)] text-[#C0392B]",
};

const STATUS_MESSAGES: Record<string, { icon: React.ReactNode; text: string; sub?: string }> = {
  idle: { icon: <Search className="w-8 h-8 text-muted-foreground/15" strokeWidth={1} />, text: "Waiting for stream", sub: "Select a camera to start" },
  loading_models: { icon: <Loader2 className="w-8 h-8 text-muted-foreground/30 animate-spin" strokeWidth={1} />, text: "Loading models…" },
  no_enrolled: { icon: <UserX className="w-8 h-8 text-muted-foreground/15" strokeWidth={1} />, text: "No enrolled people", sub: "Enroll persons first to enable matching" },
  no_face: { icon: <User className="w-8 h-8 text-muted-foreground/15" strokeWidth={1} />, text: "No face detected", sub: "Position face in camera view" },
  recognizing: { icon: <Loader2 className="w-6 h-6 text-primary/50 animate-spin" strokeWidth={1.5} />, text: "Recognizing…" },
  error: { icon: <AlertTriangle className="w-8 h-8 text-destructive/30" strokeWidth={1} />, text: "Recognition error" },
};

const LiveMatchesPanel = memo(function LiveMatchesPanel({
  detectionsRef,
  recognitionState,
  onClickDetection,
}: LiveMatchesPanelProps) {
  const [detections, setDetections] = useState<LiveDetection[]>([]);

  useEffect(() => {
    const iv = setInterval(() => {
      setDetections([...detectionsRef.current].slice(0, 30));
    }, 500);
    return () => clearInterval(iv);
  }, [detectionsRef]);

  const rs = recognitionState;

  return (
    <div className="w-[260px] bg-[hsl(0,0%,6%)] border-l border-border/30 flex flex-col h-full">
      {/* Header */}
      <div className="px-4 py-3 border-b border-border/20">
        <div className="flex items-center justify-between">
          <span className="text-[10px] text-muted-foreground tracking-[0.2em] uppercase">
            Live Matches
          </span>
          <span className="text-[10px] text-muted-foreground/50">
            {detections.length} recent
          </span>
        </div>
      </div>

      {/* Recognition status card */}
      {rs && (
        <div className="px-3 py-2.5 border-b border-border/20">
          {rs.currentMatch ? (
            <div className="space-y-1.5">
              <div className="flex items-center gap-2">
                <div
                  className="w-7 h-7 rounded flex-shrink-0 flex items-center justify-center"
                  style={{ backgroundColor: `${CATEGORY_COLORS[rs.currentMatch.category]}20` }}
                >
                  <User className="w-3.5 h-3.5" strokeWidth={1.5} style={{ color: CATEGORY_COLORS[rs.currentMatch.category] }} />
                </div>
                <div className="min-w-0 flex-1">
                  <span className="text-[11px] text-foreground/90 font-semibold truncate block">{rs.currentMatch.name}</span>
                  <span className={`text-[8px] px-1.5 py-0.5 rounded tracking-wider uppercase font-semibold ${CATEGORY_BADGE_CLASSES[rs.currentMatch.category]}`}>
                    {rs.currentMatch.category}
                  </span>
                </div>
              </div>
              <div className="flex items-center gap-3 text-[9px]">
                <span className="text-muted-foreground/60">Score: <span className="text-foreground/80 font-medium">{(rs.currentMatch.confidence * 100).toFixed(1)}%</span></span>
                <span className="text-muted-foreground/40">Threshold: {(rs.threshold * 100).toFixed(0)}%</span>
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-2 py-1">
              {rs.status === "recognizing" && <Loader2 className="w-3.5 h-3.5 text-primary/50 animate-spin" />}
              <span className="text-[10px] text-muted-foreground/50">
                {rs.status === "unknown" && "No match — Unknown face"}
                {rs.status === "recognizing" && "Analyzing…"}
                {rs.status === "no_face" && "No face detected"}
                {rs.status === "no_enrolled" && "No enrolled persons"}
                {rs.status === "error" && (rs.error || "Recognition error")}
                {rs.status === "idle" && "Waiting…"}
                {rs.status === "loading_models" && "Loading models…"}
              </span>
            </div>
          )}

          {/* Top matches */}
          {rs.topMatches.length > 1 && (
            <div className="mt-2 space-y-1">
              <span className="text-[8px] text-muted-foreground/40 tracking-wider uppercase">Top matches</span>
              {rs.topMatches.slice(0, 3).map((m, i) => (
                <div key={m.personId} className="flex items-center justify-between text-[9px]">
                  <span className="text-muted-foreground/70 truncate">{i + 1}. {m.name}</span>
                  <span className="text-muted-foreground/50">{(m.confidence * 100).toFixed(1)}%</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Detections list */}
      <div className="flex-1 overflow-y-auto">
        {detections.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-center px-4">
            {rs ? (
              <>
                {STATUS_MESSAGES[rs.status]?.icon || <User className="w-8 h-8 text-muted-foreground/15 mb-2" strokeWidth={1} />}
                <p className="text-[11px] text-muted-foreground/40 mt-2">{STATUS_MESSAGES[rs.status]?.text || "Waiting"}</p>
                {STATUS_MESSAGES[rs.status]?.sub && (
                  <p className="text-[9px] text-muted-foreground/25 mt-1">{STATUS_MESSAGES[rs.status]?.sub}</p>
                )}
              </>
            ) : (
              <>
                <User className="w-8 h-8 text-muted-foreground/15 mb-2" strokeWidth={1} />
                <p className="text-[11px] text-muted-foreground/40">No matches yet</p>
                <p className="text-[9px] text-muted-foreground/25 mt-1">Select cameras to start monitoring</p>
              </>
            )}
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
                      <span className="text-[11px] text-foreground/90 font-medium truncate">{rec.name}</span>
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

export default LiveMatchesPanel;
