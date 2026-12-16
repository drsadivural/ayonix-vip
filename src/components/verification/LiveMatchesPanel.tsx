import { memo, useState, useEffect, useRef, useCallback, useMemo } from "react";
import { User, AlertTriangle, Loader2, UserX, Search, Server, ServerOff, Clock, Camera, Eye, Maximize2, Activity } from "lucide-react";
import type { LiveDetection, PersonCategory } from "@/types/verification";
import { CATEGORY_COLORS } from "@/types/verification";
import type { RecognitionState, InferenceProvider } from "@/hooks/useWebcamRecognition";
import type { UnknownRecord } from "@/lib/faceProcessing";
import MatchInspectorModal, { type DetailTarget } from "./MatchInspectorModal";
import { FaceThumbnail } from "./FaceThumbnail";
import { getCachedProvider } from "@/lib/preloader";
import { engineLabel } from "@/lib/engineInfo";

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

// DetailTarget is imported from MatchInspectorModal
const CATEGORY_BADGE_CLASSES: Record<PersonCategory, string> = {
  // Category colours, darkened in the light theme so the text keeps its
  // contrast on a light card (the dark-tuned gold was ~2.3:1 on white).
  VIP: "bg-[rgba(201,168,76,0.15)] text-[#8A6D1F] dark:text-[#C9A84C]",
  Employee: "bg-[rgba(74,158,191,0.15)] text-[#2C6A85] dark:text-[#4A9EBF]",
  Guest: "bg-[rgba(122,138,122,0.18)] text-[#4C5C4C] dark:text-[#7A8A7A]",
  Blacklist: "bg-[rgba(192,57,43,0.18)] text-[#A3301F] dark:text-[#C0392B]",
};

// The badge's colour per backend; its text names the engine (engineLabel).
const PROVIDER_COLORS: Record<InferenceProvider, string> = {
  huggingface: "text-yellow-700 dark:text-yellow-500",
  fastapi: "text-blue-700 dark:text-blue-400",
  disabled: "text-destructive/70",
  checking: "text-muted-foreground/75",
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
        const key = rec.personId;
        const existing = map.get(key);
        if (existing) {
          // Matches are published before the person's enrolment photo has
          // loaded; pick it up on a later poll rather than only at creation.
          if (!existing.enrolledThumbnail && rec.photoUrl) existing.enrolledThumbnail = rec.photoUrl;
          if (det.timestamp > existing.lastMatchedAt) {
            existing.matchCount += 1;
            existing.lastMatchedAt = det.timestamp;
            existing.lastSimilarity = rec.confidence;
            existing.bestSimilarity = Math.max(existing.bestSimilarity, rec.confidence);
            existing.lastDetectedFaceThumbnail = det.detectedFaceThumbnail;
            existing.cameraId = det.cameraId;
            existing.cameraName = det.cameraName;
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
    }, 50);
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
  const providerInfo = rs
    ? {
        label: engineLabel(rs.provider === "fastapi" ? getCachedProvider().engine : null, rs.provider),
        color: PROVIDER_COLORS[rs.provider] ?? PROVIDER_COLORS.checking,
      }
    : null;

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

  // Measure container width for proportional scaling
  const containerRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(360);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setContainerWidth(entry.contentRect.width);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Derive proportional sizes from container width
  const thumbSize = Math.max(64, Math.min(140, Math.round(containerWidth * 0.22)));
  const isWide = containerWidth >= 400;
  const isExtraWide = containerWidth >= 700;

  return (
    <div ref={containerRef} className="w-full bg-card border-l border-border/30 flex flex-col h-full overflow-hidden">
      {/* Header */}
      <div className="px-4 py-3 border-b border-border/20">
        <div className="flex items-center justify-between">
          <span className="text-10 text-muted-foreground tracking-[0.2em] uppercase">
            Live Feed
          </span>
          <div className="flex items-center gap-2">
            <span className="flex items-center gap-1 text-9 text-green-500/70">
              <Activity className="w-3 h-3" strokeWidth={1.5} />
              {eventsPerSec}/s
            </span>
            <span className="text-10 text-muted-foreground/75">
              {viewMode === "matches" ? aggregatedMatches.length : filteredDetections.length} items
            </span>
          </div>
        </div>
        {providerInfo && (
          <div className="flex items-center gap-1.5 mt-1.5">
            {rs?.provider === "disabled" ? (
              <ServerOff className="w-3 h-3 text-destructive/50" strokeWidth={1.5} />
            ) : (
              <Server className="w-3 h-3 text-muted-foreground/70" strokeWidth={1.5} />
            )}
            <span className={`text-9 ${providerInfo.color}`}>
              Backend: {providerInfo.label}
            </span>
            {rs && "facesProcessed" in rs && (rs as any).facesProcessed > 0 && (
              <span className="text-9 text-muted-foreground/70 ml-auto">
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
          className={`flex-1 py-2 text-9 tracking-wider uppercase text-center transition-colors ${
            viewMode === "matches"
              ? "text-foreground border-b-2 border-primary"
              : "text-muted-foreground/75 hover:text-muted-foreground"
          }`}
        >
          All Matches
        </button>
        <button
          onClick={() => setViewMode("events")}
          className={`flex-1 py-2 text-9 tracking-wider uppercase text-center transition-colors ${
            viewMode === "events"
              ? "text-foreground border-b-2 border-primary"
              : "text-muted-foreground/75 hover:text-muted-foreground"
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
          ) : isExtraWide ? (
            /* Grid layout when extra wide */
            <div
              className="grid gap-2 p-2"
              style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${Math.max(320, thumbSize * 2 + 200)}px, 1fr))` }}
            >
              {aggregatedMatches.map((row) => (
                <AggregatedMatchRowComponent
                  key={row.key}
                  row={row}
                  thumbSize={thumbSize}
                  isWide={isWide}
                  onDoubleClick={() => handleDoubleClickMatch(row)}
                  onViewClick={() => handleDoubleClickMatch(row)}
                />
              ))}
            </div>
          ) : (
            aggregatedMatches.map((row) => (
              <AggregatedMatchRowComponent
                key={row.key}
                row={row}
                thumbSize={thumbSize}
                isWide={isWide}
                onDoubleClick={() => handleDoubleClickMatch(row)}
                onViewClick={() => handleDoubleClickMatch(row)}
              />
            ))
          )
        ) : (
          filteredDetections.length === 0 ? (
            <EmptyState rs={rs} viewMode="events" />
          ) : isExtraWide ? (
            <div
              className="grid gap-2 p-2"
              style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${Math.max(240, thumbSize * 4)}px, 1fr))` }}
            >
              {filteredDetections.map((det) => {
                const unkRec = !det.face.recognition
                  ? unknownRecords.find((u) => det.id === `unknown_${u.key}`)
                  : undefined;
                return (
                  <DetectionRow
                    key={det.id}
                    detection={det}
                    viewMode="events"
                    thumbSize={thumbSize}
                    isWide={isWide}
                    unknownRecord={unkRec}
                    onDoubleClick={() => handleDoubleClickEvent(det, unkRec)}
                    onViewClick={() => handleDoubleClickEvent(det, unkRec)}
                  />
                );
              })}
            </div>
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
                  thumbSize={thumbSize}
                  isWide={isWide}
                  unknownRecord={unkRec}
                  onDoubleClick={() => handleDoubleClickEvent(det, unkRec)}
                  onViewClick={() => handleDoubleClickEvent(det, unkRec)}
                />
              );
            })
          )
        )}
      </div>

      {/* Inspection Modal — premium inspector, does NOT block live updates */}
      <MatchInspectorModal
        target={detailTarget}
        onClose={() => setDetailTarget(null)}
        eventsPerSec={eventsPerSec}
      />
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
          <p className="text-10 text-destructive/80 font-medium">Recognition engine not configured</p>
          <p className="text-9 text-muted-foreground/75 leading-relaxed">
            Point the server at its recognition engine to enable recognition:
          </p>
          <div className="space-y-0.5">
            <code className="text-8 text-muted-foreground/80 bg-muted/20 px-1 py-0.5 rounded block">INFERENCE_SERVER_URL</code>
            <code className="text-8 text-muted-foreground/80 bg-muted/20 px-1 py-0.5 rounded block">INFERENCE_SERVER_TOKEN</code>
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
              <span className="text-11 text-foreground/90 font-semibold truncate block">{rs.currentMatch.name}</span>
              <span className={`text-8 px-1.5 py-0.5 rounded tracking-wider uppercase font-semibold ${CATEGORY_BADGE_CLASSES[rs.currentMatch.category]}`}>
                {rs.currentMatch.category}
              </span>
            </div>
          </div>
          <div className="flex items-center gap-3 text-9">
            <span className="text-muted-foreground/80">Score: <span className="text-foreground/80 font-medium">{(rs.currentMatch.confidence * 100).toFixed(1)}%</span></span>
            <span className="text-muted-foreground/70">Threshold: {(rs.threshold * 100).toFixed(0)}%</span>
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-2 py-1">
          {rs.status === "recognizing" && <Loader2 className="w-3.5 h-3.5 text-primary/50 animate-spin" />}
          <span className="text-10 text-muted-foreground/75">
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
          <span className="text-8 text-muted-foreground/70 tracking-wider uppercase">Top matches</span>
          {rs.topMatches.slice(0, 5).map((m, i) => (
            <div key={m.personId} className="flex items-center justify-between text-9">
              <span className="text-muted-foreground/70 truncate">{i + 1}. {m.name}</span>
              <span className="text-muted-foreground/75">{(m.confidence * 100).toFixed(1)}%</span>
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
          <p className="text-11 text-muted-foreground/70">Configure backend to see {viewMode === "matches" ? "matches" : "events"}</p>
        </>
      ) : rs ? (
        <>
          {rs.status === "no_face" && <User className="w-8 h-8 text-muted-foreground/15 mb-2" strokeWidth={1} />}
          {rs.status === "no_enrolled" && <UserX className="w-8 h-8 text-muted-foreground/15 mb-2" strokeWidth={1} />}
          {rs.status === "recognizing" && <Loader2 className="w-6 h-6 text-primary/50 animate-spin mb-2" strokeWidth={1.5} />}
          {rs.status === "error" && <AlertTriangle className="w-8 h-8 text-destructive/30 mb-2" strokeWidth={1} />}
          {(rs.status === "idle" || rs.status === "loading_models" || rs.status === "unknown" || rs.status === "matched") && <Search className="w-8 h-8 text-muted-foreground/15 mb-2" strokeWidth={1} />}
          <p className="text-11 text-muted-foreground/70 mt-1">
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
          <p className="text-11 text-muted-foreground/70">No {viewMode === "matches" ? "matches" : "events"} yet</p>
          <p className="text-9 text-muted-foreground/70 mt-1">Select cameras to start monitoring</p>
        </>
      )}
    </div>
  );
}

// ─── Aggregated Match Row Component ───

function AggregatedMatchRowComponent({
  row,
  thumbSize = 44,
  isWide = false,
  onDoubleClick,
  onViewClick,
}: {
  row: AggregatedMatchRow;
  thumbSize?: number;
  isWide?: boolean;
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
      <div className="flex items-start gap-3">
        {/* Enrolled thumbnail + captured face crop, side-by-side */}
        <div className="flex-shrink-0 flex items-center gap-1.5">
          <FaceThumbnail
            personId={row.personId}
            fallbackUrl={row.enrolledThumbnail}
            alt={row.personName}
            size={thumbSize}
            tint={color}
          />
          <div
            className="rounded-md flex items-center justify-center overflow-hidden border border-border/20 bg-muted/10"
            style={{ width: thumbSize, height: thumbSize, backgroundColor: `${color}15` }}
          >
            {row.lastDetectedFaceThumbnail ? (
              <img
                src={row.lastDetectedFaceThumbnail}
                alt="Captured face"
                className="w-full h-full object-cover"
              />
            ) : (
              <User className="w-5 h-5" strokeWidth={1.5} style={{ color }} />
            )}
          </div>
        </div>

        {/* Text */}
        <div className="min-w-0 flex-1">
          {/* The name wraps rather than truncating: it is what the operator
              is looking for, and at the app's text size a short card cut
              "Colin Powell" down to "Colin ...". */}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-sm text-foreground/90 font-semibold break-words min-w-0">{row.personName}</span>
            <span className={`text-8 px-1.5 py-0.5 rounded tracking-wider uppercase font-semibold ${CATEGORY_BADGE_CLASSES[row.category]}`}>
              {row.category}
            </span>
          </div>
          <div className="flex items-center gap-2 mt-1">
            <span className="text-11 text-primary/80 font-semibold">
              Matches: {row.matchCount}
            </span>
            <span className="text-11 text-muted-foreground/70">·</span>
            <span className="text-11 text-muted-foreground/75">
              {Math.round(row.lastSimilarity * 100)}%
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-x-2 mt-0.5">
            <span className="text-10 text-muted-foreground/75">{row.cameraName}</span>
            <span className="text-10 text-muted-foreground/70 whitespace-nowrap">{time}</span>
          </div>
        </div>

        {/* View button (touch fallback) */}
        <button
          onClick={(e) => { e.stopPropagation(); onViewClick(); }}
          className="opacity-0 group-hover:opacity-100 p-1 hover:bg-accent/20 rounded transition-opacity flex-shrink-0"
          title="View details"
        >
          <Maximize2 className="w-3 h-3 text-muted-foreground/80" strokeWidth={1.5} />
        </button>
      </div>
    </div>
  );
}

// ─── Raw Event Row (for All Events view) ───

function DetectionRow({
  detection,
  viewMode,
  thumbSize = 44,
  isWide = false,
  unknownRecord,
  onDoubleClick,
  onViewClick,
}: {
  detection: LiveDetection;
  viewMode: ViewMode;
  thumbSize?: number;
  isWide?: boolean;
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
        <div className="flex-shrink-0">
          {isMatch ? (
            <FaceThumbnail
              personId={rec!.personId}
              fallbackUrl={rec!.photoUrl}
              alt={rec!.name}
              size={thumbSize}
              tint={CATEGORY_COLORS[rec!.category]}
            />
          ) : (
            <div
              className="rounded flex items-center justify-center overflow-hidden border border-border/20 bg-muted/10"
              style={{ width: thumbSize, height: thumbSize }}
            >
              {(isUnknown ? unknownRecord!.lastDetectedFaceThumbnail : detection.detectedFaceThumbnail) ? (
                <img
                  src={isUnknown ? unknownRecord!.lastDetectedFaceThumbnail : detection.detectedFaceThumbnail}
                  alt="Detected face"
                  className="w-full h-full object-cover"
                />
              ) : (
                <UserX className="w-4 h-4 text-muted-foreground/70" strokeWidth={1.5} />
              )}
            </div>
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="text-11 text-foreground/90 font-medium truncate">
              {isMatch ? rec!.name : "Unknown"}
            </span>
            {isMatch && (
              <span className={`text-7 px-1 py-0.5 rounded tracking-wider uppercase font-semibold ${CATEGORY_BADGE_CLASSES[rec!.category]}`}>
                {rec!.category}
              </span>
            )}
            {!isMatch && (
              <span className="text-7 px-1 py-0.5 rounded tracking-wider uppercase font-semibold bg-muted/20 text-muted-foreground/75">
                No match
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 mt-0.5">
            <span className="text-9 text-muted-foreground/75">{detection.cameraName}</span>
            {isMatch && (
              <>
                <span className="text-9 text-muted-foreground/70">·</span>
                <span className="text-9 text-muted-foreground/70">{Math.round(rec!.confidence * 100)}%</span>
              </>
            )}
          </div>
          <div className="flex items-center gap-2">
            <span className="text-9 text-muted-foreground/70">{time}</span>
            {isUnknown && unknownRecord!.count > 1 && (
              <span className="text-8 text-muted-foreground/70">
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
          <Maximize2 className="w-3 h-3 text-muted-foreground/80" strokeWidth={1.5} />
        </button>
      </div>
    </div>
  );
}

export default LiveMatchesPanel;
