import { memo, useState, useEffect } from "react";
import { User, AlertTriangle, Loader2, UserX, Search, Server, ServerOff, Clock, Camera, Eye } from "lucide-react";
import type { LiveDetection, PersonCategory } from "@/types/verification";
import { CATEGORY_COLORS } from "@/types/verification";
import type { RecognitionState, InferenceProvider } from "@/hooks/useWebcamRecognition";
import type { UnknownRecord } from "@/lib/faceProcessing";
import MatchDetailPanel from "./MatchDetailPanel";

interface LiveMatchesPanelProps {
  detectionsRef: React.MutableRefObject<LiveDetection[]>;
  recognitionState?: RecognitionState;
  unknownRecordsRef?: React.MutableRefObject<UnknownRecord[]>;
  onClickDetection?: (detection: LiveDetection) => void;
}

type ViewMode = "matches" | "events";

/** Detail popup can show either a matched person or an unknown event */
type DetailTarget =
  | { type: "match"; detection: LiveDetection }
  | { type: "unknown"; detection: LiveDetection; unknownRecord: UnknownRecord };

const CATEGORY_BADGE_CLASSES: Record<PersonCategory, string> = {
  VIP: "bg-[rgba(201,168,76,0.15)] text-[#C9A84C]",
  Employee: "bg-[rgba(74,158,191,0.15)] text-[#4A9EBF]",
  Guest: "bg-[rgba(122,138,122,0.15)] text-[#7A8A7A]",
  Blacklist: "bg-[rgba(192,57,43,0.25)] text-[#C0392B]",
};

const PROVIDER_LABELS: Record<InferenceProvider, { label: string; color: string }> = {
  huggingface: { label: "HuggingFace", color: "text-yellow-500" },
  fastapi: { label: "FastAPI", color: "text-blue-400" },
  disabled: { label: "Disabled", color: "text-destructive/70" },
  checking: { label: "Checking…", color: "text-muted-foreground/50" },
};

const LiveMatchesPanel = memo(function LiveMatchesPanel({
  detectionsRef,
  recognitionState,
  unknownRecordsRef,
  onClickDetection,
}: LiveMatchesPanelProps) {
  const [detections, setDetections] = useState<LiveDetection[]>([]);
  const [detailTarget, setDetailTarget] = useState<DetailTarget | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>("matches");
  const [unknownRecords, setUnknownRecords] = useState<UnknownRecord[]>([]);

  useEffect(() => {
    const iv = setInterval(() => {
      setDetections([...detectionsRef.current].slice(0, 50));
      if (unknownRecordsRef) {
        setUnknownRecords([...unknownRecordsRef.current]);
      }
    }, 500);
    return () => clearInterval(iv);
  }, [detectionsRef, unknownRecordsRef]);

  const rs = recognitionState;
  const providerInfo = rs ? PROVIDER_LABELS[rs.provider] : null;

  const filteredDetections =
    viewMode === "matches"
      ? detections.filter((d) => d.face.recognition !== null)
      : detections;

  // Detail view
  if (detailTarget) {
    if (detailTarget.type === "match") {
      return (
        <div className="w-[280px] bg-[hsl(0,0%,6%)] border-l border-border/30 flex flex-col h-full">
          <MatchDetailPanel
            detection={detailTarget.detection}
            allDetections={detections}
            onBack={() => setDetailTarget(null)}
          />
        </div>
      );
    }
    // Unknown event detail
    return (
      <div className="w-[280px] bg-[hsl(0,0%,6%)] border-l border-border/30 flex flex-col h-full">
        <UnknownDetailPanel
          detection={detailTarget.detection}
          unknownRecord={detailTarget.unknownRecord}
          onBack={() => setDetailTarget(null)}
        />
      </div>
    );
  }

  return (
    <div className="w-[280px] bg-[hsl(0,0%,6%)] border-l border-border/30 flex flex-col h-full">
      {/* Header */}
      <div className="px-4 py-3 border-b border-border/20">
        <div className="flex items-center justify-between">
          <span className="text-[10px] text-muted-foreground tracking-[0.2em] uppercase">
            Live Feed
          </span>
          <span className="text-[10px] text-muted-foreground/50">
            {filteredDetections.length} recent
          </span>
        </div>
        {providerInfo && (
          <div className="flex items-center gap-1.5 mt-1.5">
            {rs?.provider === "disabled" ? (
              <ServerOff className="w-3 h-3 text-destructive/50" strokeWidth={1.5} />
            ) : (
              <Server className="w-3 h-3 text-muted-foreground/40" strokeWidth={1.5} />
            )}
            <span className={`text-[9px] ${providerInfo.color}`}>
              Backend: {providerInfo.label}
            </span>
            {rs && "facesProcessed" in rs && (rs as any).facesProcessed > 0 && (
              <span className="text-[9px] text-muted-foreground/40 ml-auto">
                {(rs as any).facesProcessed} face(s)
              </span>
            )}
          </div>
        )}
      </div>

      {/* Toggle: All Matches / All Events */}
      <div className="flex border-b border-border/20">
        <button
          onClick={() => setViewMode("matches")}
          className={`flex-1 py-2 text-[9px] tracking-wider uppercase text-center transition-colors ${
            viewMode === "matches"
              ? "text-foreground border-b-2 border-primary"
              : "text-muted-foreground/50 hover:text-muted-foreground"
          }`}
        >
          All Matches
        </button>
        <button
          onClick={() => setViewMode("events")}
          className={`flex-1 py-2 text-[9px] tracking-wider uppercase text-center transition-colors ${
            viewMode === "events"
              ? "text-foreground border-b-2 border-primary"
              : "text-muted-foreground/50 hover:text-muted-foreground"
          }`}
        >
          All Events
        </button>
      </div>

      {/* Disabled backend banner */}
      {rs?.status === "disabled" && <DisabledBanner />}

      {/* Recognition status card */}
      {rs && rs.status !== "disabled" && <RecognitionStatusCard rs={rs} />}

      {/* Detections list */}
      <div className="flex-1 overflow-y-auto">
        {filteredDetections.length === 0 ? (
          <EmptyState rs={rs} viewMode={viewMode} />
        ) : (
          filteredDetections.map((det) => {
            const unkRec = !det.face.recognition
              ? unknownRecords.find((u) => det.id === `unknown_${u.key}`)
              : undefined;
            return (
              <DetectionRow
                key={det.id}
                detection={det}
                viewMode={viewMode}
                unknownRecord={unkRec}
                onDoubleClick={() => {
                  if (det.face.recognition) {
                    setDetailTarget({ type: "match", detection: det });
                  } else {
                    // Always open unknown detail — build a fallback record if no aggregated one exists
                    const fallbackRecord: UnknownRecord = unkRec ?? {
                      key: det.trackId ?? det.id,
                      firstSeenAt: det.timestamp,
                      lastSeenAt: det.timestamp,
                      count: 1,
                      cameraId: det.cameraId,
                      cameraName: det.cameraName,
                      lastDetectedFaceThumbnail: det.detectedFaceThumbnail,
                    };
                    setDetailTarget({ type: "unknown", detection: det, unknownRecord: fallbackRecord });
                  }
                }}
              />
            );
          })
        )}
      </div>
    </div>
  );
});

// ─── Sub-components ───

function DisabledBanner() {
  return (
    <div className="px-3 py-2.5 border-b border-border/20 bg-destructive/5">
      <div className="flex items-start gap-2">
        <AlertTriangle className="w-3.5 h-3.5 text-destructive/60 flex-shrink-0 mt-0.5" strokeWidth={1.5} />
        <div className="space-y-1">
          <p className="text-[10px] text-destructive/80 font-medium">Inference backend not configured</p>
          <p className="text-[9px] text-muted-foreground/50 leading-relaxed">
            Add these secrets to enable recognition:
          </p>
          <div className="space-y-0.5">
            <code className="text-[8px] text-muted-foreground/60 bg-muted/20 px-1 py-0.5 rounded block">HF_ARCFACE_EMBED_URL</code>
            <code className="text-[8px] text-muted-foreground/60 bg-muted/20 px-1 py-0.5 rounded block">HF_API_TOKEN</code>
            <code className="text-[8px] text-muted-foreground/40 bg-muted/10 px-1 py-0.5 rounded block">HF_FACE_DETECT_URL (optional)</code>
          </div>
        </div>
      </div>
    </div>
  );
}

function RecognitionStatusCard({ rs }: { rs: RecognitionState }) {
  return (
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

      {rs.topMatches.length > 1 && (
        <div className="mt-2 space-y-1">
          <span className="text-[8px] text-muted-foreground/40 tracking-wider uppercase">Top matches</span>
          {rs.topMatches.slice(0, 5).map((m, i) => (
            <div key={m.personId} className="flex items-center justify-between text-[9px]">
              <span className="text-muted-foreground/70 truncate">{i + 1}. {m.name}</span>
              <span className="text-muted-foreground/50">{(m.confidence * 100).toFixed(1)}%</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function EmptyState({ rs, viewMode }: { rs?: RecognitionState; viewMode: ViewMode }) {
  return (
    <div className="flex flex-col items-center justify-center h-full text-center px-4">
      {rs?.status === "disabled" ? (
        <>
          <ServerOff className="w-8 h-8 text-muted-foreground/15 mb-2" strokeWidth={1} />
          <p className="text-[11px] text-muted-foreground/40">Configure backend to see {viewMode === "matches" ? "matches" : "events"}</p>
        </>
      ) : rs ? (
        <>
          {rs.status === "no_face" && <User className="w-8 h-8 text-muted-foreground/15 mb-2" strokeWidth={1} />}
          {rs.status === "no_enrolled" && <UserX className="w-8 h-8 text-muted-foreground/15 mb-2" strokeWidth={1} />}
          {rs.status === "recognizing" && <Loader2 className="w-6 h-6 text-primary/50 animate-spin mb-2" strokeWidth={1.5} />}
          {rs.status === "error" && <AlertTriangle className="w-8 h-8 text-destructive/30 mb-2" strokeWidth={1} />}
          {(rs.status === "idle" || rs.status === "loading_models" || rs.status === "unknown" || rs.status === "matched") && <Search className="w-8 h-8 text-muted-foreground/15 mb-2" strokeWidth={1} />}
          <p className="text-[11px] text-muted-foreground/40 mt-1">
            {rs.status === "no_face" && "No face detected"}
            {rs.status === "no_enrolled" && "No enrolled people"}
            {rs.status === "recognizing" && "Recognizing…"}
            {rs.status === "error" && (rs.error || "Recognition error")}
            {rs.status === "idle" && "Waiting for stream"}
            {rs.status === "loading_models" && "Loading models…"}
            {(rs.status === "unknown" || rs.status === "matched") && `No recent ${viewMode === "matches" ? "matches" : "events"}`}
          </p>
        </>
      ) : (
        <>
          <User className="w-8 h-8 text-muted-foreground/15 mb-2" strokeWidth={1} />
          <p className="text-[11px] text-muted-foreground/40">No {viewMode === "matches" ? "matches" : "events"} yet</p>
          <p className="text-[9px] text-muted-foreground/25 mt-1">Select cameras to start monitoring</p>
        </>
      )}
    </div>
  );
}

function DetectionRow({
  detection,
  viewMode,
  unknownRecord,
  onDoubleClick,
}: {
  detection: LiveDetection;
  viewMode: ViewMode;
  unknownRecord?: UnknownRecord;
  onDoubleClick: () => void;
}) {
  const rec = detection.face.recognition;
  const isMatch = rec !== null;
  const isBlacklist = rec?.category === "Blacklist";
  const isUnknown = !isMatch && unknownRecord;

  const time = new Date(detection.timestamp).toLocaleTimeString("en-US", {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

  return (
    <div
      onDoubleClick={onDoubleClick}
      className={`group w-full px-3 py-2.5 text-left border-b border-border/10 transition-all duration-150 select-none cursor-pointer ${
        isBlacklist
          ? "bg-destructive/5 hover:bg-destructive/15 hover:border-destructive/20"
          : isMatch
          ? "hover:bg-accent/25 hover:border-border/25"
          : "hover:bg-accent/10"
      }`}
      title="Double-click for details"
    >
      <div className="flex items-start gap-2">
        {/* Two thumbnails side by side */}
        <div className="flex gap-1 flex-shrink-0">
          {/* Enrolled person thumbnail */}
          <div
            className="w-[30px] h-[30px] rounded flex items-center justify-center overflow-hidden border border-border/20"
            style={{
              backgroundColor: isMatch ? `${CATEGORY_COLORS[rec!.category]}15` : "hsl(var(--muted)/0.1)",
            }}
          >
            {isMatch && rec!.photoUrl ? (
              <img src={rec!.photoUrl} alt={rec!.name} className="w-full h-full object-cover" />
            ) : isMatch ? (
              <User className="w-3 h-3" strokeWidth={1.5} style={{ color: CATEGORY_COLORS[rec!.category] }} />
            ) : (
              <div className="flex flex-col items-center justify-center">
                <UserX className="w-3 h-3 text-muted-foreground/30" strokeWidth={1.5} />
              </div>
            )}
          </div>

          {/* Detected face thumbnail (camera crop) */}
          <div className="w-[30px] h-[30px] rounded flex items-center justify-center overflow-hidden border border-border/20 bg-muted/10">
            {(isUnknown ? unknownRecord!.lastDetectedFaceThumbnail : detection.detectedFaceThumbnail) ? (
              <img
                src={isUnknown ? unknownRecord!.lastDetectedFaceThumbnail : detection.detectedFaceThumbnail}
                alt="Detected face"
                className="w-full h-full object-cover"
              />
            ) : (
              <User className="w-3 h-3 text-muted-foreground/20" strokeWidth={1.5} />
            )}
          </div>
        </div>

        {/* Text info */}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] text-foreground/90 font-medium truncate group-hover:text-foreground transition-colors">
              {isMatch ? rec!.name : "Unknown"}
            </span>
            {isMatch && (
              <span
                className={`text-[7px] px-1 py-0.5 rounded tracking-wider uppercase font-semibold ${CATEGORY_BADGE_CLASSES[rec!.category]}`}
              >
                {rec!.category}
              </span>
            )}
            {!isMatch && viewMode === "events" && (
              <span className="text-[7px] px-1 py-0.5 rounded tracking-wider uppercase font-semibold bg-muted/20 text-muted-foreground/50">
                No match
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 mt-0.5">
            <span className="text-[9px] text-muted-foreground/50 group-hover:text-muted-foreground/70 transition-colors">
              {detection.cameraName}
            </span>
            {isMatch && (
              <>
                <span className="text-[9px] text-muted-foreground/30">·</span>
                <span className="text-[9px] text-muted-foreground/40 group-hover:text-muted-foreground/60 transition-colors">
                  {Math.round(rec!.confidence * 100)}%
                </span>
              </>
            )}
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[9px] text-muted-foreground/30 group-hover:text-muted-foreground/50 transition-colors">
              {time}
            </span>
            {isUnknown && unknownRecord!.count > 1 && (
              <span className="text-[8px] text-muted-foreground/40">
                Seen {unknownRecord!.count}× · Last {new Date(unknownRecord!.lastSeenAt).toLocaleTimeString("en-US", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" })}
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Unknown Event Detail Panel ───

function UnknownDetailPanel({
  detection,
  unknownRecord,
  onBack,
}: {
  detection: LiveDetection;
  unknownRecord: UnknownRecord;
  onBack: () => void;
}) {
  const fmtTime = (ts: number) =>
    new Date(ts).toLocaleTimeString("en-US", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const fmtDateTime = (ts: number) =>
    new Date(ts).toLocaleString("en-US", { month: "short", day: "numeric", hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });

  const durationMs = unknownRecord.lastSeenAt - unknownRecord.firstSeenAt;
  const durationSec = Math.round(durationMs / 1000);
  const durationStr = durationSec < 60 ? `${durationSec}s` : `${Math.floor(durationSec / 60)}m ${durationSec % 60}s`;

  return (
    <div className="flex flex-col h-full">
      {/* Back button */}
      <button
        onClick={onBack}
        className="flex items-center gap-1.5 px-4 py-2.5 text-[10px] text-muted-foreground hover:text-foreground transition-colors border-b border-border/20"
      >
        <span className="text-sm">←</span>
        Back to events
      </button>

      {/* Header with detected face */}
      <div className="px-4 py-4 border-b border-border/20">
        <div className="flex items-center gap-3">
          <div className="w-14 h-14 rounded-lg flex-shrink-0 overflow-hidden border border-border/20 bg-muted/10">
            {unknownRecord.lastDetectedFaceThumbnail ? (
              <img
                src={unknownRecord.lastDetectedFaceThumbnail}
                alt="Unknown face"
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="w-full h-full flex items-center justify-center">
                <UserX className="w-6 h-6 text-muted-foreground/30" strokeWidth={1.5} />
              </div>
            )}
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="text-sm text-foreground font-semibold">Unknown Person</h3>
            <span className="inline-block text-[8px] px-1.5 py-0.5 rounded tracking-wider uppercase font-semibold mt-1 bg-muted/20 text-muted-foreground/50">
              No match
            </span>
          </div>
        </div>
      </div>

      {/* Aggregated stats */}
      <div className="px-4 py-3 border-b border-border/20 space-y-2">
        <div className="text-[8px] text-muted-foreground/40 tracking-wider uppercase">Detection Summary</div>

        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-[9px]">
            <Eye className="w-3 h-3 text-muted-foreground/40" strokeWidth={1.5} />
            <span className="text-foreground/80">Seen <span className="font-semibold">{unknownRecord.count}×</span></span>
          </div>
          <div className="flex items-center gap-1.5 text-[9px]">
            <Clock className="w-3 h-3 text-muted-foreground/40" strokeWidth={1.5} />
            <span className="text-muted-foreground/70">First: {fmtDateTime(unknownRecord.firstSeenAt)}</span>
          </div>
          <div className="flex items-center gap-1.5 text-[9px]">
            <Clock className="w-3 h-3 text-muted-foreground/40" strokeWidth={1.5} />
            <span className="text-muted-foreground/70">Last: {fmtDateTime(unknownRecord.lastSeenAt)}</span>
          </div>
          {unknownRecord.count > 1 && (
            <div className="flex items-center gap-1.5 text-[9px]">
              <span className="text-muted-foreground/50">Duration: <span className="text-foreground/70">{durationStr}</span></span>
            </div>
          )}
        </div>
      </div>

      {/* Camera info */}
      <div className="px-4 py-3 border-b border-border/20 space-y-2">
        <div className="text-[8px] text-muted-foreground/40 tracking-wider uppercase">Camera Info</div>
        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-[9px]">
            <Camera className="w-3 h-3 text-muted-foreground/40" strokeWidth={1.5} />
            <span className="text-foreground/80">{unknownRecord.cameraName}</span>
          </div>
          <div className="flex items-center gap-1.5 text-[9px]">
            <span className="text-muted-foreground/50">ID:</span>
            <span className="text-foreground/60 font-mono text-[8px]">{unknownRecord.cameraId}</span>
          </div>
        </div>
      </div>

      {/* Track info */}
      <div className="px-4 py-3 space-y-2">
        <div className="text-[8px] text-muted-foreground/40 tracking-wider uppercase">Track Info</div>
        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-[9px]">
            <span className="text-muted-foreground/50">Track ID:</span>
            <span className="text-foreground/60 font-mono text-[8px]">{detection.trackId}</span>
          </div>
          <div className="flex items-center gap-1.5 text-[9px]">
            <span className="text-muted-foreground/50">Cache key:</span>
            <span className="text-foreground/60 font-mono text-[8px] truncate">{unknownRecord.key}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

export default LiveMatchesPanel;
