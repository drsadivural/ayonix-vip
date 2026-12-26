import { memo, useState, useEffect, useRef, useCallback, useMemo } from "react";
import { User, AlertTriangle, Loader2, UserX, Search, ServerOff, Camera, ScanFace, CheckCircle2, HelpCircle, ShieldAlert } from "lucide-react";
import type { LiveDetection, PersonCategory } from "@/types/verification";
import type { RecognitionState } from "@/hooks/useWebcamRecognition";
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
type CategoryFilter = PersonCategory | "All";
const CATEGORY_FILTERS: CategoryFilter[] = ["All", "VIP", "Employee", "Guest", "Blacklist"];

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
  const [category, setCategory] = useState<CategoryFilter>("All");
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
  const engine = rs ? engineLabel(rs.provider === "fastapi" ? getCachedProvider().engine : null, rs.provider) : null;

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

  // Thumbnails scale with the panel: two photos and the text fit side by side.
  const thumbSize = Math.max(56, Math.min(110, Math.round(containerWidth * 0.2)));

  const matchesShown = aggregatedMatches.filter((r) => category === "All" || r.category === category);
  const unknownShown = category === "All" ? unknownRecords : [];
  type Item = { at: number; row?: AggregatedMatchRow; unknown?: UnknownRecord };
  const matchItems: Item[] = [
    ...matchesShown.map((row) => ({ at: row.lastMatchedAt, row })),
    ...unknownShown.map((u) => ({ at: u.lastSeenAt, unknown: u })),
  ].sort((a, b) => b.at - a.at);
  const eventItems = filteredDetections.filter((d) =>
    category === "All" ? true : d.face.recognition?.category === category,
  );

  const openUnknown = (u: UnknownRecord) => {
    const det = detections.find((d) => d.id === `unknown_${u.key}`) ?? unknownDetection(u);
    handleDoubleClickEvent(det, u);
  };

  return (
    <div ref={containerRef} className="w-full bg-card border-l border-border/40 flex flex-col h-full overflow-hidden" data-testid="recognition-feed">
      {/* Header */}
      <div className="px-4 pt-4 pb-2 flex items-center gap-2.5">
        <ScanFace className="w-6 h-6 text-foreground/90" strokeWidth={1.5} />
        <h2 className="text-lg font-semibold text-foreground">Recognition feed</h2>
        {engine && (
          <span className="ml-auto text-xs text-muted-foreground truncate" title={`Engine: ${engine}`}>{engine}</span>
        )}
      </div>

      {/* Matches / All events */}
      <div className="flex border-b border-border/40 px-2" role="tablist" aria-label="Recognition feed">
        {(["matches", "events"] as ViewMode[]).map((m) => (
          <button
            key={m}
            role="tab"
            aria-selected={viewMode === m}
            onClick={() => setViewMode(m)}
            className={`flex-1 py-2.5 text-sm text-center transition-colors border-b-2 -mb-px ${
              viewMode === m ? "text-foreground font-medium border-primary" : "text-foreground/70 border-transparent hover:text-foreground"
            }`}
          >
            {m === "matches" ? "Matches" : "All events"}
          </button>
        ))}
      </div>

      {/* Categories */}
      <div className="flex flex-wrap gap-2 px-3 py-3" role="group" aria-label="Category">
        {CATEGORY_FILTERS.map((c) => (
          <button
            key={c}
            type="button"
            aria-pressed={category === c}
            onClick={() => setCategory(c)}
            className={`h-8 px-3.5 rounded-full border text-sm transition-colors ${
              category === c ? "border-primary bg-primary/15 text-foreground" : "border-border/60 text-foreground/80 hover:bg-accent/30"
            }`}
          >
            {c}
          </button>
        ))}
      </div>

      {/* Disabled backend banner */}
      {rs?.status === "disabled" && <DisabledBanner />}

      {/* List */}
      <div className="flex-1 overflow-y-auto px-3 pb-3 space-y-3">
        {viewMode === "matches" ? (
          matchItems.length === 0 ? (
            <EmptyState rs={rs} viewMode="matches" />
          ) : (
            matchItems.map((it) =>
              it.row ? (
                <FeedCard
                  key={it.row.key}
                  kind={it.row.category === "Blacklist" ? "blacklist" : "match"}
                  category={it.row.category}
                  at={it.row.lastMatchedAt}
                  detected={it.row.lastDetectedFaceThumbnail}
                  personId={it.row.personId}
                  enrolled={it.row.enrolledThumbnail}
                  name={it.row.personName}
                  cameraName={it.row.cameraName}
                  count={it.row.matchCount}
                  similarity={it.row.lastSimilarity}
                  thumbSize={thumbSize}
                  onOpen={() => handleDoubleClickMatch(it.row!)}
                />
              ) : (
                <FeedCard
                  key={`u_${it.unknown!.key}`}
                  kind="unknown"
                  at={it.unknown!.lastSeenAt}
                  detected={it.unknown!.lastDetectedFaceThumbnail}
                  cameraName={it.unknown!.cameraName}
                  count={it.unknown!.count}
                  thumbSize={thumbSize}
                  onOpen={() => openUnknown(it.unknown!)}
                />
              ),
            )
          )
        ) : eventItems.length === 0 ? (
          <EmptyState rs={rs} viewMode="events" />
        ) : (
          eventItems.map((det) => {
            const rec = det.face.recognition;
            const unkRec = !rec ? unknownRecords.find((u) => det.id === `unknown_${u.key}`) : undefined;
            return rec ? (
              <FeedCard
                key={det.id}
                kind={rec.category === "Blacklist" ? "blacklist" : "match"}
                category={rec.category}
                at={det.timestamp}
                detected={det.detectedFaceThumbnail}
                personId={rec.personId}
                enrolled={rec.photoUrl}
                name={rec.name}
                cameraName={det.cameraName}
                similarity={rec.confidence}
                thumbSize={thumbSize}
                onOpen={() => handleDoubleClickEvent(det, unkRec)}
              />
            ) : (
              <FeedCard
                key={det.id}
                kind="unknown"
                at={det.timestamp}
                detected={unkRec?.lastDetectedFaceThumbnail || det.detectedFaceThumbnail}
                cameraName={det.cameraName}
                count={unkRec?.count}
                thumbSize={thumbSize}
                onOpen={() => handleDoubleClickEvent(det, unkRec)}
              />
            );
          })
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

/** A detection for an unknown face known only by its record (it has left the live list). */
function unknownDetection(u: UnknownRecord): LiveDetection {
  const p = { x: 0, y: 0 };
  return {
    id: `unknown_${u.key}`,
    trackId: u.key,
    cameraId: u.cameraId,
    cameraName: u.cameraName,
    timestamp: u.lastSeenAt,
    detectedFaceThumbnail: u.lastDetectedFaceThumbnail,
    face: {
      trackId: u.key,
      bbox: { x: 0, y: 0, w: 0, h: 0 },
      landmarks: { leftEye: p, rightEye: p, noseTip: p, mouthLeft: p, mouthRight: p },
      quality: 0,
      recognition: null,
    },
  };
}

const p2 = (n: number) => String(n).padStart(2, "0");
function stamp(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
}

/**
 * A card of the feed: who was seen (Match, with the enrolled photo beside the
 * face the camera saw) or an Unknown face, when, and on which camera.
 */
export function FeedCard({
  kind, category, at, detected, personId, enrolled, name, cameraName, count, similarity, thumbSize, onOpen,
}: {
  kind: "match" | "blacklist" | "unknown";
  category?: PersonCategory;
  at: number;
  detected?: string;
  personId?: string;
  enrolled?: string;
  name?: string;
  cameraName: string;
  count?: number;
  similarity?: number;
  thumbSize: number;
  onOpen: () => void;
}) {
  const known = kind !== "unknown";
  const size = Math.round(thumbSize * 1.1);
  return (
    <button
      type="button"
      onClick={onOpen}
      className={`w-full text-left rounded-md border p-3 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
        kind === "blacklist" ? "border-destructive/70 bg-destructive/5 hover:bg-destructive/10" : "border-border/60 bg-background/30 hover:bg-accent/20"
      }`}
      title="Open details"
      data-testid={`feed-card-${kind}`}
    >
      <div className="flex items-center gap-2 mb-2.5">
        {kind === "match" && <CheckCircle2 className="w-5 h-5 text-[hsl(var(--success))]" fill="currentColor" stroke="hsl(var(--card))" />}
        {kind === "blacklist" && <ShieldAlert className="w-5 h-5 text-destructive" />}
        {kind === "unknown" && <HelpCircle className="w-5 h-5 text-muted-foreground" />}
        <span className="text-sm font-semibold text-foreground">
          {known ? `Match (${category})` : "Unknown"}
        </span>
        <span className="ml-auto text-xs text-foreground/80 tabular-nums">{stamp(at)}</span>
      </div>
      <div className="flex items-stretch gap-3">
        <figure className="flex flex-col items-center gap-1 flex-shrink-0">
          <div className="rounded overflow-hidden bg-muted/30 flex items-center justify-center" style={{ width: known ? size : size * 1.15, height: size }}>
            {detected ? (
              <img src={detected} alt="Detected face" className="w-full h-full object-cover" />
            ) : (
              <UserX className="w-6 h-6 text-muted-foreground" strokeWidth={1.5} />
            )}
          </div>
          <figcaption className="text-xs text-foreground/80">Detected</figcaption>
        </figure>
        {known && (
          <figure className="flex flex-col items-center gap-1 flex-shrink-0">
            <FaceThumbnail personId={personId!} fallbackUrl={enrolled} alt={name ?? ""} size={size} />
            <figcaption className="text-xs text-foreground/80">Enrolled</figcaption>
          </figure>
        )}
        <div className="w-px bg-border/50 flex-shrink-0" />
        <div className="min-w-0 flex-1 flex flex-col justify-center gap-1">
          {/* The name wraps rather than truncating: it is what the operator is looking for. */}
          <span className="text-base font-semibold text-foreground break-words">{known ? name : "Unregistered person"}</span>
          <span className="text-sm text-foreground/80">
            {known ? category : "No matching face in database"}
          </span>
          {(similarity !== undefined || (count ?? 0) > 1) && (
            <span className="text-xs text-muted-foreground">
              {similarity !== undefined && `${Math.round(similarity * 100)}%`}
              {similarity !== undefined && (count ?? 0) > 1 && " · "}
              {(count ?? 0) > 1 && `${count}×`}
            </span>
          )}
          <span className="flex items-center gap-1.5 text-sm text-foreground/80 min-w-0">
            <Camera className="w-4 h-4 flex-shrink-0" strokeWidth={1.5} />
            <span className="truncate">{cameraName}</span>
          </span>
        </div>
      </div>
    </button>
  );
}

function DisabledBanner() {
  return (
    <div className="mx-3 mb-2 px-3 py-2.5 rounded border border-destructive/30 bg-destructive/5">
      <div className="flex items-start gap-2">
        <AlertTriangle className="w-4 h-4 text-destructive/70 flex-shrink-0 mt-0.5" strokeWidth={1.5} />
        <div className="space-y-1">
          <p className="text-sm text-destructive/90 font-medium">Recognition engine not configured</p>
          <p className="text-xs text-muted-foreground">
            Point the server at its recognition engine (INFERENCE_SERVER_URL) to enable recognition.
          </p>
        </div>
      </div>
    </div>
  );
}

function EmptyState({ rs, viewMode }: { rs?: RecognitionState; viewMode: ViewMode }) {
  const what = viewMode === "matches" ? "matches" : "events";
  let icon = <Search className="w-8 h-8 text-muted-foreground/40 mb-2" strokeWidth={1} />;
  let text = `No ${what} yet`;
  const hint: string | null = rs ? null : "Choose cameras to start monitoring";
  if (rs?.status === "disabled") {
    icon = <ServerOff className="w-8 h-8 text-muted-foreground/40 mb-2" strokeWidth={1} />;
    text = `Configure the engine to see ${what}`;
  } else if (rs) {
    if (rs.status === "no_face") { icon = <User className="w-8 h-8 text-muted-foreground/40 mb-2" strokeWidth={1} />; text = "No face detected"; }
    if (rs.status === "no_enrolled") { icon = <UserX className="w-8 h-8 text-muted-foreground/40 mb-2" strokeWidth={1} />; text = "No enrolled people"; }
    if (rs.status === "recognizing") { icon = <Loader2 className="w-6 h-6 text-primary/60 animate-spin mb-2" strokeWidth={1.5} />; text = "Recognizing…"; }
    if (rs.status === "error") { icon = <AlertTriangle className="w-8 h-8 text-destructive/40 mb-2" strokeWidth={1} />; text = rs.error || "Recognition error"; }
    if (rs.status === "idle") text = "Waiting for stream";
    if (rs.status === "loading_models") text = "Loading models…";
    if (rs.status === "unknown" || rs.status === "matched") text = `No recent ${what}`;
  }
  return (
    <div className="flex flex-col items-center justify-center py-16 text-center px-4">
      {icon}
      <p className="text-sm text-muted-foreground">{text}</p>
      {hint && <p className="text-xs text-muted-foreground/80 mt-1">{hint}</p>}
    </div>
  );
}

export default LiveMatchesPanel;
