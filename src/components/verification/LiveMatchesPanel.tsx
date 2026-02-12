import { memo, useState, useEffect, useRef, useCallback, useMemo } from "react";
import { User, AlertTriangle, Loader2, UserX, Search, Server, ServerOff, Clock, Camera, Eye, Maximize2, Activity } from "lucide-react";
import type { LiveDetection, PersonCategory } from "@/types/verification";
import { CATEGORY_COLORS } from "@/types/verification";
import type { RecognitionState, InferenceProvider } from "@/hooks/useWebcamRecognition";
import type { UnknownRecord } from "@/lib/faceProcessing";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import MatchDetailPanel from "./MatchDetailPanel";

interface LiveMatchesPanelProps {
  detectionsRef: React.MutableRefObject<LiveDetection[]>;
  recognitionState?: RecognitionState;
  unknownRecordsRef?: React.MutableRefObject<UnknownRecord[]>;
  onClickDetection?: (detection: LiveDetection) => void;
}

type ViewMode = "matches" | "events";

// ─── Aggregated Match Row ───

interface AggregatedMatchRow {
  key: string; // personId or personId|cameraId
  personId: string;
  personName: string;
  category: PersonCategory;
  cameraId: string;
  cameraName: string;
  matchCount: number;
  lastMatchedAt: number;
  bestSimilarity: number;
  lastSimilarity: number;
  enrolledThumbnail?: string;
  lastDetectedFaceThumbnail?: string;
  recentEvents: LiveDetection[];
}

/** Detail popup can show either a matched person or an unknown event */
type DetailTarget =
  | { type: "aggregated-match"; row: AggregatedMatchRow }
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

const MAX_RECENT_EVENTS = 20;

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
  const [eventsPerSec, setEventsPerSec] = useState(0);

  // Track event rate
  const eventCountRef = useRef(0);
  const prevDetCountRef = useRef(0);

  // Aggregated matches store (persists across renders, keyed by personId)
  const aggregatedMapRef = useRef(new Map<string, AggregatedMatchRow>());

  // Poll detections from refs — recognition loop is NOT affected by modal state
  useEffect(() => {
    const iv = setInterval(() => {
      const current = [...detectionsRef.current].slice(0, 50);
      setDetections(current);
      if (unknownRecordsRef) {
        setUnknownRecords([...unknownRecordsRef.current]);
      }

      // Update aggregated matches from current detections
      const map = aggregatedMapRef.current;
      for (const det of current) {
        const rec = det.face.recognition;
        if (!rec) continue;
        const key = rec.personId; // aggregate per person across cameras
        const existing = map.get(key);
        if (existing) {
          // Only count if this is a newer event than what we last saw
          if (det.timestamp > existing.lastMatchedAt) {
            existing.matchCount += 1;
            existing.lastMatchedAt = det.timestamp;
            existing.lastSimilarity = rec.confidence;
            existing.bestSimilarity = Math.max(existing.bestSimilarity, rec.confidence);
            existing.lastDetectedFaceThumbnail = det.detectedFaceThumbnail;
            existing.cameraId = det.cameraId;
            existing.cameraName = det.cameraName;
            // Push to recent events (cap at MAX_RECENT_EVENTS)
            existing.recentEvents.unshift(det);
            if (existing.recentEvents.length > MAX_RECENT_EVENTS) {
              existing.recentEvents.length = MAX_RECENT_EVENTS;
            }
          }
        } else {
          map.set(key, {
            key,
            personId: rec.personId,
            personName: rec.name,
            category: rec.category as PersonCategory,
            cameraId: det.cameraId,
            cameraName: det.cameraName,
            matchCount: 1,
            lastMatchedAt: det.timestamp,
            bestSimilarity: rec.confidence,
            lastSimilarity: rec.confidence,
            enrolledThumbnail: rec.photoUrl,
            lastDetectedFaceThumbnail: det.detectedFaceThumbnail,
            recentEvents: [det],
          });
        }
      }

      // Track event rate
      eventCountRef.current += Math.abs(current.length - prevDetCountRef.current);
      prevDetCountRef.current = current.length;
    }, 500);
    return () => clearInterval(iv);
  }, [detectionsRef, unknownRecordsRef]);

  // Events/sec counter
  useEffect(() => {
    const iv = setInterval(() => {
      setEventsPerSec(eventCountRef.current);
      eventCountRef.current = 0;
    }, 1000);
    return () => clearInterval(iv);
  }, []);

  const rs = recognitionState;
  const providerInfo = rs ? PROVIDER_LABELS[rs.provider] : null;

  // Build aggregated matches list sorted by lastMatchedAt desc
  const aggregatedMatches = useMemo(() => {
    // Force re-derive from map on each detections update
    void detections;
    return Array.from(aggregatedMapRef.current.values())
      .sort((a, b) => b.lastMatchedAt - a.lastMatchedAt);
  }, [detections]);

  const filteredDetections = viewMode === "events" ? detections : [];

  const handleDoubleClickMatch = useCallback((row: AggregatedMatchRow) => {
    console.log("DOUBLE_CLICK_OPEN", row.key);
    setDetailTarget({ type: "aggregated-match", row });
  }, []);

  const handleDoubleClickEvent = useCallback((det: LiveDetection, unkRec?: UnknownRecord) => {
    console.log("DOUBLE_CLICK_OPEN", det.id);
    if (det.face.recognition) {
      // Find aggregated row for this person
      const row = aggregatedMapRef.current.get(det.face.recognition.personId);
      if (row) {
        setDetailTarget({ type: "aggregated-match", row });
      }
    } else {
      const fallbackRecord: UnknownRecord = unkRec ?? {
        key: det.trackId ?? det.id,
        firstSeenAt: det.timestamp,
        lastSeenAt: det.timestamp,
        count: 1,
        cameraId: det.cameraId,
        cameraName: det.cameraName,
        lastDetectedFaceThumbnail: det.detectedFaceThumbnail ?? "",
      };
      setDetailTarget({ type: "unknown", detection: det, unknownRecord: fallbackRecord });
    }
  }, []);

  return (
    <div className="w-[280px] bg-[hsl(0,0%,6%)] border-l border-border/30 flex flex-col h-full">
      {/* Header */}
      <div className="px-4 py-3 border-b border-border/20">
        <div className="flex items-center justify-between">
          <span className="text-[10px] text-muted-foreground tracking-[0.2em] uppercase">
            Live Feed
          </span>
          <div className="flex items-center gap-2">
            <span className="flex items-center gap-1 text-[9px] text-green-500/70">
              <Activity className="w-3 h-3" strokeWidth={1.5} />
              {eventsPerSec}/s
            </span>
            <span className="text-[10px] text-muted-foreground/50">
              {viewMode === "matches" ? aggregatedMatches.length : filteredDetections.length} items
            </span>
          </div>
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

      {/* List */}
      <div className="flex-1 overflow-y-auto">
        {viewMode === "matches" ? (
          aggregatedMatches.length === 0 ? (
            <EmptyState rs={rs} viewMode="matches" />
          ) : (
            aggregatedMatches.map((row) => (
              <AggregatedMatchRowComponent
                key={row.key}
                row={row}
                onDoubleClick={() => handleDoubleClickMatch(row)}
                onViewClick={() => handleDoubleClickMatch(row)}
              />
            ))
          )
        ) : (
          filteredDetections.length === 0 ? (
            <EmptyState rs={rs} viewMode="events" />
          ) : (
            filteredDetections.map((det) => {
              const unkRec = !det.face.recognition
                ? unknownRecords.find((u) => det.id === `unknown_${u.key}`)
                : undefined;
              return (
                <DetectionRow
                  key={det.id}
                  detection={det}
                  viewMode="events"
                  unknownRecord={unkRec}
                  onDoubleClick={() => handleDoubleClickEvent(det, unkRec)}
                  onViewClick={() => handleDoubleClickEvent(det, unkRec)}
                />
              );
            })
          )
        )}
      </div>

      {/* Inspection Modal — rendered outside list, does NOT block live updates */}
      <InspectionModal
        target={detailTarget}
        onClose={() => setDetailTarget(null)}
        detections={detections}
      />
    </div>
  );
});

// ─── Inspection Modal (Dialog — does NOT block recognition) ───

function InspectionModal({
  target,
  onClose,
  detections,
}: {
  target: DetailTarget | null;
  onClose: () => void;
  detections: LiveDetection[];
}) {
  if (!target) return null;

  return (
    <Dialog open={!!target} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-2xl bg-[hsl(0,0%,7%)] border-border/30 text-foreground p-0 gap-0">
        <DialogTitle className="sr-only">Event Inspection</DialogTitle>
        {target.type === "aggregated-match" && (
          <AggregatedMatchDetail row={target.row} />
        )}
        {target.type === "unknown" && (
          <UnknownDetail detection={target.detection} unknownRecord={target.unknownRecord} />
        )}
      </DialogContent>
    </Dialog>
  );
}

// ─── Aggregated Match Detail (inside modal) ───

function AggregatedMatchDetail({ row }: { row: AggregatedMatchRow }) {
  const color = CATEGORY_COLORS[row.category];
  const isBlacklist = row.category === "Blacklist";

  return (
    <div className="flex flex-col max-h-[80vh]">
      {/* Header with side-by-side large images */}
      <div className={`p-5 border-b border-border/20 ${isBlacklist ? "bg-destructive/5" : ""}`}>
        <div className="flex items-center gap-1.5 mb-3">
          <span className="text-[10px] text-green-500/70 tracking-wider uppercase font-semibold">Match</span>
          <span className={`text-[8px] px-1.5 py-0.5 rounded tracking-wider uppercase font-semibold ${CATEGORY_BADGE_CLASSES[row.category]}`}>
            {row.category}
          </span>
        </div>

        <div className="flex gap-4 items-start">
          {/* Enrolled thumbnail */}
          <div className="flex flex-col items-center gap-1.5">
            <div
              className="w-[120px] h-[120px] rounded-lg overflow-hidden border border-border/20 flex items-center justify-center"
              style={{ backgroundColor: `${color}15` }}
            >
              {row.enrolledThumbnail ? (
                <img src={row.enrolledThumbnail} alt={row.personName} className="w-full h-full object-cover" />
              ) : (
                <User className="w-10 h-10" strokeWidth={1} style={{ color }} />
              )}
            </div>
            <span className="text-[8px] text-muted-foreground/50 uppercase tracking-wider">Enrolled</span>
          </div>

          {/* Detected face thumbnail */}
          <div className="flex flex-col items-center gap-1.5">
            <div className="w-[120px] h-[120px] rounded-lg overflow-hidden border border-border/20 bg-muted/10 flex items-center justify-center">
              {row.lastDetectedFaceThumbnail ? (
                <img src={row.lastDetectedFaceThumbnail} alt="Detected face" className="w-full h-full object-cover" />
              ) : (
                <User className="w-10 h-10 text-muted-foreground/20" strokeWidth={1} />
              )}
            </div>
            <span className="text-[8px] text-muted-foreground/50 uppercase tracking-wider">Detected</span>
          </div>

          {/* Details */}
          <div className="flex-1 min-w-0 space-y-2 pt-1">
            <h3 className="text-base text-foreground font-semibold truncate">{row.personName}</h3>
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-[10px]">
                <span className="text-muted-foreground/60">Matches:</span>
                <span className="text-foreground font-bold text-sm">{row.matchCount}</span>
              </div>
              <div className="flex items-center gap-2 text-[10px]">
                <span className="text-muted-foreground/60">Best score:</span>
                <span className="text-foreground/80 font-medium">{Math.round(row.bestSimilarity * 100)}%</span>
              </div>
              <div className="flex items-center gap-2 text-[10px]">
                <span className="text-muted-foreground/60">Last score:</span>
                <span className="text-foreground/80">{Math.round(row.lastSimilarity * 100)}%</span>
              </div>
              <div className="flex items-center gap-2 text-[10px]">
                <Camera className="w-3 h-3 text-muted-foreground/40" strokeWidth={1.5} />
                <span className="text-foreground/80">{row.cameraName}</span>
              </div>
              <div className="flex items-center gap-2 text-[10px]">
                <Clock className="w-3 h-3 text-muted-foreground/40" strokeWidth={1.5} />
                <span className="text-muted-foreground/70">
                  {new Date(row.lastMatchedAt).toLocaleTimeString("en-US", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" })}
                </span>
              </div>
            </div>
            <div className="text-[8px] text-muted-foreground/30 font-mono truncate pt-1">{row.personId}</div>
          </div>
        </div>
      </div>

      {/* Recent events list */}
      <div className="px-4 py-2 border-b border-border/10">
        <span className="text-[8px] text-muted-foreground/40 tracking-wider uppercase">
          Recent Events ({row.recentEvents.length})
        </span>
      </div>
      <div className="flex-1 overflow-y-auto max-h-[300px]">
        {row.recentEvents.map((ev, i) => (
          <div key={ev.id + i} className="flex items-center gap-3 px-4 py-2 border-b border-border/10 hover:bg-accent/10">
            <div className="w-8 h-8 rounded overflow-hidden border border-border/20 bg-muted/10 flex-shrink-0">
              {ev.detectedFaceThumbnail ? (
                <img src={ev.detectedFaceThumbnail} alt="" className="w-full h-full object-cover" />
              ) : (
                <User className="w-4 h-4 text-muted-foreground/20 m-auto" strokeWidth={1.5} />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 text-[9px]">
                <Clock className="w-3 h-3 text-muted-foreground/40" strokeWidth={1.5} />
                <span className="text-muted-foreground/70">
                  {new Date(ev.timestamp).toLocaleTimeString("en-US", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" })}
                </span>
              </div>
              <div className="flex items-center gap-2 text-[9px]">
                <Camera className="w-3 h-3 text-muted-foreground/40" strokeWidth={1.5} />
                <span className="text-muted-foreground/60">{ev.cameraName}</span>
                <span className="text-muted-foreground/40">·</span>
                <span className="text-muted-foreground/50">{Math.round((ev.face.recognition?.confidence ?? 0) * 100)}%</span>
              </div>
            </div>
          </div>
        ))}
        {row.recentEvents.length === 0 && (
          <div className="text-[10px] text-muted-foreground/40 text-center py-6">No events recorded</div>
        )}
      </div>
    </div>
  );
}

// ─── Unknown Detail (inside modal) ───

function UnknownDetail({ detection, unknownRecord }: { detection: LiveDetection; unknownRecord: UnknownRecord }) {
  const fmtDateTime = (ts: number) =>
    new Date(ts).toLocaleString("en-US", { month: "short", day: "numeric", hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });

  const durationMs = unknownRecord.lastSeenAt - unknownRecord.firstSeenAt;
  const durationSec = Math.round(durationMs / 1000);
  const durationStr = durationSec < 60 ? `${durationSec}s` : `${Math.floor(durationSec / 60)}m ${durationSec % 60}s`;

  return (
    <div className="flex flex-col">
      <div className="p-5 border-b border-border/20">
        <div className="flex items-center gap-1.5 mb-3">
          <span className="text-[10px] text-muted-foreground/50 tracking-wider uppercase font-semibold">No Match</span>
        </div>

        <div className="flex gap-4 items-start">
          {/* No enrolled face */}
          <div className="flex flex-col items-center gap-1.5">
            <div className="w-[120px] h-[120px] rounded-lg overflow-hidden border border-border/20 bg-muted/10 flex items-center justify-center">
              <UserX className="w-10 h-10 text-muted-foreground/20" strokeWidth={1} />
            </div>
            <span className="text-[8px] text-muted-foreground/50 uppercase tracking-wider">No match</span>
          </div>

          {/* Detected face */}
          <div className="flex flex-col items-center gap-1.5">
            <div className="w-[120px] h-[120px] rounded-lg overflow-hidden border border-border/20 bg-muted/10 flex items-center justify-center">
              {unknownRecord.lastDetectedFaceThumbnail ? (
                <img src={unknownRecord.lastDetectedFaceThumbnail} alt="Unknown face" className="w-full h-full object-cover" />
              ) : (
                <User className="w-10 h-10 text-muted-foreground/20" strokeWidth={1} />
              )}
            </div>
            <span className="text-[8px] text-muted-foreground/50 uppercase tracking-wider">Detected</span>
          </div>

          {/* Stats */}
          <div className="flex-1 min-w-0 space-y-2 pt-1">
            <h3 className="text-base text-foreground font-semibold">Unknown Person</h3>
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-[10px]">
                <Eye className="w-3 h-3 text-muted-foreground/40" strokeWidth={1.5} />
                <span className="text-foreground/80">Seen <span className="font-bold">{unknownRecord.count}×</span></span>
              </div>
              <div className="flex items-center gap-2 text-[10px]">
                <Clock className="w-3 h-3 text-muted-foreground/40" strokeWidth={1.5} />
                <span className="text-muted-foreground/70">First: {fmtDateTime(unknownRecord.firstSeenAt)}</span>
              </div>
              <div className="flex items-center gap-2 text-[10px]">
                <Clock className="w-3 h-3 text-muted-foreground/40" strokeWidth={1.5} />
                <span className="text-muted-foreground/70">Last: {fmtDateTime(unknownRecord.lastSeenAt)}</span>
              </div>
              {unknownRecord.count > 1 && (
                <div className="flex items-center gap-2 text-[10px]">
                  <span className="text-muted-foreground/50">Duration: <span className="text-foreground/70">{durationStr}</span></span>
                </div>
              )}
              <div className="flex items-center gap-2 text-[10px]">
                <Camera className="w-3 h-3 text-muted-foreground/40" strokeWidth={1.5} />
                <span className="text-foreground/80">{unknownRecord.cameraName}</span>
              </div>
            </div>
            <div className="text-[8px] text-muted-foreground/30 font-mono truncate pt-1">
              Track: {unknownRecord.key}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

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

// ─── Aggregated Match Row Component ───

function AggregatedMatchRowComponent({
  row,
  onDoubleClick,
  onViewClick,
}: {
  row: AggregatedMatchRow;
  onDoubleClick: () => void;
  onViewClick: () => void;
}) {
  const isBlacklist = row.category === "Blacklist";
  const color = CATEGORY_COLORS[row.category];

  const time = new Date(row.lastMatchedAt).toLocaleTimeString("en-US", {
    hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit",
  });

  return (
    <div
      onDoubleClick={onDoubleClick}
      className={`group w-full px-3 py-2.5 text-left border-b border-border/10 transition-all duration-150 select-none cursor-pointer ${
        isBlacklist
          ? "bg-destructive/5 hover:bg-destructive/15 hover:border-destructive/20"
          : "hover:bg-accent/25 hover:border-border/25"
      }`}
      title="Double-click for details"
    >
      <div className="flex items-start gap-2">
        {/* Two thumbnails side by side */}
        <div className="flex gap-1 flex-shrink-0">
          <div
            className="w-[30px] h-[30px] rounded flex items-center justify-center overflow-hidden border border-border/20"
            style={{ backgroundColor: `${color}15` }}
          >
            {row.enrolledThumbnail ? (
              <img src={row.enrolledThumbnail} alt={row.personName} className="w-full h-full object-cover" />
            ) : (
              <User className="w-3 h-3" strokeWidth={1.5} style={{ color }} />
            )}
          </div>
          <div className="w-[30px] h-[30px] rounded flex items-center justify-center overflow-hidden border border-border/20 bg-muted/10">
            {row.lastDetectedFaceThumbnail ? (
              <img src={row.lastDetectedFaceThumbnail} alt="Detected" className="w-full h-full object-cover" />
            ) : (
              <User className="w-3 h-3 text-muted-foreground/20" strokeWidth={1.5} />
            )}
          </div>
        </div>

        {/* Text */}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] text-foreground/90 font-medium truncate">{row.personName}</span>
            <span className={`text-[7px] px-1 py-0.5 rounded tracking-wider uppercase font-semibold ${CATEGORY_BADGE_CLASSES[row.category]}`}>
              {row.category}
            </span>
          </div>
          <div className="flex items-center gap-2 mt-0.5">
            <span className="text-[9px] text-primary/80 font-semibold">
              Matches: {row.matchCount}
            </span>
            <span className="text-[9px] text-muted-foreground/30">·</span>
            <span className="text-[9px] text-muted-foreground/40">
              {Math.round(row.lastSimilarity * 100)}%
            </span>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[9px] text-muted-foreground/50">{row.cameraName}</span>
            <span className="text-[9px] text-muted-foreground/30">{time}</span>
          </div>
        </div>

        {/* View button (touch fallback) */}
        <button
          onClick={(e) => { e.stopPropagation(); onViewClick(); }}
          className="opacity-0 group-hover:opacity-100 p-1 hover:bg-accent/20 rounded transition-opacity flex-shrink-0"
          title="View details"
        >
          <Maximize2 className="w-3 h-3 text-muted-foreground/60" strokeWidth={1.5} />
        </button>
      </div>
    </div>
  );
}

// ─── Raw Event Row (for All Events view) ───

function DetectionRow({
  detection,
  viewMode,
  unknownRecord,
  onDoubleClick,
  onViewClick,
}: {
  detection: LiveDetection;
  viewMode: ViewMode;
  unknownRecord?: UnknownRecord;
  onDoubleClick: () => void;
  onViewClick: () => void;
}) {
  const rec = detection.face.recognition;
  const isMatch = rec !== null;
  const isBlacklist = rec?.category === "Blacklist";
  const isUnknown = !isMatch && unknownRecord;

  const time = new Date(detection.timestamp).toLocaleTimeString("en-US", {
    hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit",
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
        <div className="flex gap-1 flex-shrink-0">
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
              <UserX className="w-3 h-3 text-muted-foreground/30" strokeWidth={1.5} />
            )}
          </div>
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

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] text-foreground/90 font-medium truncate">
              {isMatch ? rec!.name : "Unknown"}
            </span>
            {isMatch && (
              <span className={`text-[7px] px-1 py-0.5 rounded tracking-wider uppercase font-semibold ${CATEGORY_BADGE_CLASSES[rec!.category]}`}>
                {rec!.category}
              </span>
            )}
            {!isMatch && (
              <span className="text-[7px] px-1 py-0.5 rounded tracking-wider uppercase font-semibold bg-muted/20 text-muted-foreground/50">
                No match
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 mt-0.5">
            <span className="text-[9px] text-muted-foreground/50">{detection.cameraName}</span>
            {isMatch && (
              <>
                <span className="text-[9px] text-muted-foreground/30">·</span>
                <span className="text-[9px] text-muted-foreground/40">{Math.round(rec!.confidence * 100)}%</span>
              </>
            )}
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[9px] text-muted-foreground/30">{time}</span>
            {isUnknown && unknownRecord!.count > 1 && (
              <span className="text-[8px] text-muted-foreground/40">
                Seen {unknownRecord!.count}×
              </span>
            )}
          </div>
        </div>

        {/* View button (touch fallback) */}
        <button
          onClick={(e) => { e.stopPropagation(); onViewClick(); }}
          className="opacity-0 group-hover:opacity-100 p-1 hover:bg-accent/20 rounded transition-opacity flex-shrink-0"
          title="View details"
        >
          <Maximize2 className="w-3 h-3 text-muted-foreground/60" strokeWidth={1.5} />
        </button>
      </div>
    </div>
  );
}

export default LiveMatchesPanel;
