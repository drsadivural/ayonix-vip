import { memo, useState, useMemo } from "react";
import {
  User, UserX, Camera, Clock, CalendarDays, MapPin,
  ChevronLeft, ChevronRight, X, Activity, Copy, ExternalLink,
  Eye, AlertTriangle, Maximize2,
} from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import type { LiveDetection, PersonCategory } from "@/types/verification";
import { CATEGORY_COLORS } from "@/types/verification";
import type { UnknownRecord } from "@/lib/faceProcessing";
import { useMatchesByPerson, useMatchDaysByPerson, useMatchesByPersonAndDate, type MatchEventRow } from "@/hooks/useMatchHistory";
import { usePersonThumbnail } from "@/hooks/usePersonThumbnail";
import { useCameras } from "@/hooks/useCameras";
import { toast } from "sonner";

interface AggregatedMatchRow {
  key: string;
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

export type DetailTarget =
  | { type: "aggregated-match"; row: AggregatedMatchRow }
  | { type: "unknown"; detection: LiveDetection; unknownRecord: UnknownRecord };

interface MatchInspectorModalProps {
  target: DetailTarget | null;
  onClose: () => void;
  /** live event rate for activity indicator */
  eventsPerSec: number;
}

const STATUS_CLASSES = {
  match: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
  noMatch: "bg-red-500/10 text-red-400/80 border-red-500/20",
};

const CATEGORY_BADGE_CLASSES: Record<PersonCategory, string> = {
  VIP: "bg-[rgba(201,168,76,0.15)] text-[#C9A84C] border-[#C9A84C]/30",
  Employee: "bg-[rgba(74,158,191,0.15)] text-[#4A9EBF] border-[#4A9EBF]/30",
  Guest: "bg-[rgba(122,138,122,0.15)] text-[#7A8A7A] border-[#7A8A7A]/30",
  Blacklist: "bg-[rgba(192,57,43,0.25)] text-[#C0392B] border-[#C0392B]/30",
};

const fmtTime = (ts: string | number) =>
  new Date(typeof ts === "string" ? ts : ts).toLocaleTimeString("en-US", {
    hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit",
  });

const fmtDateTime = (ts: string | number) => {
  const d = new Date(typeof ts === "string" ? ts : ts);
  return `${d.toLocaleDateString("en-US", { month: "short", day: "numeric" })} · ${fmtTime(ts)}`;
};

// ─── Main Modal ───

const MatchInspectorModal = memo(function MatchInspectorModal({
  target,
  onClose,
  eventsPerSec,
}: MatchInspectorModalProps) {
  if (!target) return null;

  return (
    <Dialog open={!!target} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-w-[1100px] w-[95vw] max-h-[85vh] bg-[hsl(0,0%,6%)] border-border/20 text-foreground p-0 gap-0 flex flex-col overflow-hidden"
      >
        <DialogTitle className="sr-only">
          {target.type === "aggregated-match" ? "Match Inspector" : "Event Inspector"}
        </DialogTitle>

        {target.type === "aggregated-match" ? (
          <MatchInspector row={target.row} onClose={onClose} eventsPerSec={eventsPerSec} />
        ) : (
          <UnknownInspector
            detection={target.detection}
            unknownRecord={target.unknownRecord}
            onClose={onClose}
            eventsPerSec={eventsPerSec}
          />
        )}
      </DialogContent>
    </Dialog>
  );
});

export default MatchInspectorModal;

// ─── Match Inspector ───

function MatchInspector({
  row,
  onClose,
  eventsPerSec,
}: {
  row: AggregatedMatchRow;
  onClose: () => void;
  eventsPerSec: number;
}) {
  const color = CATEGORY_COLORS[row.category];
  const isBlacklist = row.category === "Blacklist";
  const personId = row.personId;

  // Real data hooks
  const { data: matchHistory = [], isLoading: historyLoading } = useMatchesByPerson(personId, 50);
  const { data: matchDays } = useMatchDaysByPerson(personId);
  const { data: thumbnailUrl } = usePersonThumbnail(personId);
  const { data: cameras = [] } = useCameras();

  const cameraMap = useMemo(() => {
    const m = new Map<string, { name: string; type: string; ip: string | null }>();
    for (const c of cameras) m.set(c.id, { name: c.name, type: c.type, ip: c.ip });
    return m;
  }, [cameras]);

  const enrolledSrc = thumbnailUrl || row.enrolledThumbnail;
  const detectedSrc = row.lastDetectedFaceThumbnail;

  const handleCopy = () => {
    const text = `Person: ${row.personName}\nCategory: ${row.category}\nMatches: ${row.matchCount}\nBest: ${Math.round(row.bestSimilarity * 100)}%\nCamera: ${row.cameraName}\nID: ${row.personId}`;
    navigator.clipboard.writeText(text);
    toast.success("Details copied");
  };

  return (
    <div className="flex flex-col h-full max-h-[85vh]">
      {/* ── Sticky Header ── */}
      <div className={`flex items-center justify-between px-6 py-4 border-b border-border/20 flex-shrink-0 ${isBlacklist ? "bg-destructive/5" : ""}`}>
        <div className="flex items-center gap-3">
          <h2 className="text-[22px] font-semibold text-foreground tracking-tight">Match Inspector</h2>
          <span className={`text-[11px] px-2.5 py-1 rounded-full border font-medium ${STATUS_CLASSES.match}`}>
            MATCH
          </span>
          <span className={`text-[10px] px-2 py-0.5 rounded-full border font-semibold tracking-wider uppercase ${CATEGORY_BADGE_CLASSES[row.category]}`}>
            {row.category}
          </span>
        </div>
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-1.5">
            <span className="relative flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
              <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
            </span>
            <span className="text-[11px] text-emerald-500/70">Live · {eventsPerSec}/s</span>
          </div>
          <div className="text-[11px] text-muted-foreground/50 hidden md:block">
            <Camera className="w-3.5 h-3.5 inline mr-1" strokeWidth={1.5} />
            {row.cameraName}
            <span className="mx-2 text-muted-foreground/20">·</span>
            <Clock className="w-3.5 h-3.5 inline mr-1" strokeWidth={1.5} />
            {fmtTime(row.lastMatchedAt)}
          </div>
        </div>
      </div>

      {/* ── Body: 2 columns on desktop ── */}
      <div className="flex-1 overflow-y-auto min-h-0">
        <div className="flex flex-col md:flex-row gap-0 md:gap-0">
          {/* LEFT: Image Comparison */}
          <div className="md:w-[55%] p-6 border-b md:border-b-0 md:border-r border-border/15">
            <div className="flex flex-col sm:flex-row gap-6 items-center sm:items-start justify-center">
              {/* Enrolled */}
              <div className="flex flex-col items-center gap-3">
                <div
                  className="w-[200px] h-[200px] sm:w-[260px] sm:h-[260px] lg:w-[320px] lg:h-[320px] rounded-2xl overflow-hidden border border-border/20 flex items-center justify-center"
                  style={{ backgroundColor: `${color}10` }}
                >
                  {enrolledSrc ? (
                    <img src={enrolledSrc} alt={row.personName} className="w-full h-full object-cover" />
                  ) : (
                    <div className="flex flex-col items-center gap-2 text-muted-foreground/30">
                      <User className="w-16 h-16" strokeWidth={0.8} />
                      <span className="text-[11px]">No enrolled image</span>
                    </div>
                  )}
                </div>
                <span className="text-[11px] text-muted-foreground/50 uppercase tracking-[0.15em] font-medium">
                  Enrolled
                </span>
                <span className="text-[13px] text-foreground/70">{row.personName}</span>
              </div>

              {/* Detected */}
              <div className="flex flex-col items-center gap-3">
                <div className="w-[200px] h-[200px] sm:w-[260px] sm:h-[260px] lg:w-[320px] lg:h-[320px] rounded-2xl overflow-hidden border border-border/20 bg-muted/5 flex items-center justify-center">
                  {detectedSrc ? (
                    <img src={detectedSrc} alt="Detected face" className="w-full h-full object-cover" />
                  ) : (
                    <div className="flex flex-col items-center gap-2 text-muted-foreground/30">
                      <Camera className="w-16 h-16" strokeWidth={0.8} />
                      <span className="text-[11px]">No detected frame</span>
                    </div>
                  )}
                </div>
                <span className="text-[11px] text-muted-foreground/50 uppercase tracking-[0.15em] font-medium">
                  Detected
                </span>
                <span className="text-[13px] text-muted-foreground/60">{fmtTime(row.lastMatchedAt)}</span>
              </div>
            </div>
          </div>

          {/* RIGHT: Details + Tabs */}
          <div className="md:w-[45%] flex flex-col min-h-0">
            {/* Key stats */}
            <div className="p-6 space-y-5 border-b border-border/15">
              <h3 className="text-[22px] font-semibold text-foreground tracking-tight">{row.personName}</h3>

              <div className="grid grid-cols-2 gap-4">
                <StatCard label="Matches" value={String(row.matchCount)} accent />
                <StatCard label="Best Score" value={`${Math.round(row.bestSimilarity * 100)}%`} />
                <StatCard label="Last Score" value={`${Math.round(row.lastSimilarity * 100)}%`} />
                <StatCard label="Last Seen" value={fmtTime(row.lastMatchedAt)} />
              </div>

              <div className="flex items-center gap-2 text-[13px] text-muted-foreground/60">
                <Camera className="w-4 h-4" strokeWidth={1.5} />
                <span>{row.cameraName}</span>
              </div>
              <div className="text-[11px] text-muted-foreground/30 font-mono truncate">
                {row.personId}
              </div>
            </div>

            {/* Tabs */}
            <InspectorTabs
              recentEvents={row.recentEvents}
              matchHistory={matchHistory}
              historyLoading={historyLoading}
              matchDays={matchDays}
              cameraMap={cameraMap}
              currentCameraId={row.cameraId}
              currentCameraName={row.cameraName}
            />
          </div>
        </div>
      </div>

      {/* ── Sticky Footer ── */}
      <div className="flex items-center justify-between px-6 py-3 border-t border-border/20 bg-[hsl(0,0%,5%)] flex-shrink-0">
        <div className="flex items-center gap-2">
          <button
            onClick={handleCopy}
            className="flex items-center gap-1.5 text-[12px] text-muted-foreground/60 hover:text-foreground/80 transition-colors px-3 py-1.5 rounded-lg hover:bg-accent/15"
          >
            <Copy className="w-3.5 h-3.5" strokeWidth={1.5} />
            Copy details
          </button>
        </div>
        <button
          onClick={onClose}
          className="text-[12px] text-muted-foreground/50 hover:text-foreground/70 transition-colors px-4 py-1.5 rounded-lg hover:bg-accent/15"
        >
          Close
        </button>
      </div>
    </div>
  );
}

// ─── Unknown Inspector ───

function UnknownInspector({
  detection,
  unknownRecord,
  onClose,
  eventsPerSec,
}: {
  detection: LiveDetection;
  unknownRecord: UnknownRecord;
  onClose: () => void;
  eventsPerSec: number;
}) {
  const durationMs = unknownRecord.lastSeenAt - unknownRecord.firstSeenAt;
  const durationSec = Math.round(durationMs / 1000);
  const durationStr = durationSec < 60 ? `${durationSec}s` : `${Math.floor(durationSec / 60)}m ${durationSec % 60}s`;

  return (
    <div className="flex flex-col h-full max-h-[85vh]">
      {/* Header */}
      <div className="flex items-center justify-between px-6 py-4 border-b border-border/20 flex-shrink-0">
        <div className="flex items-center gap-3">
          <h2 className="text-[22px] font-semibold text-foreground tracking-tight">Event Inspector</h2>
          <span className={`text-[11px] px-2.5 py-1 rounded-full border font-medium ${STATUS_CLASSES.noMatch}`}>
            NO MATCH
          </span>
        </div>
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-1.5">
            <span className="relative flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
              <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
            </span>
            <span className="text-[11px] text-emerald-500/70">Live · {eventsPerSec}/s</span>
          </div>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto min-h-0">
        <div className="flex flex-col md:flex-row gap-0">
          {/* LEFT: Images */}
          <div className="md:w-[55%] p-6 border-b md:border-b-0 md:border-r border-border/15">
            <div className="flex flex-col sm:flex-row gap-6 items-center sm:items-start justify-center">
              {/* No match placeholder */}
              <div className="flex flex-col items-center gap-3">
                <div className="w-[200px] h-[200px] sm:w-[260px] sm:h-[260px] lg:w-[320px] lg:h-[320px] rounded-2xl overflow-hidden border border-border/20 bg-muted/5 flex items-center justify-center">
                  <div className="flex flex-col items-center gap-2 text-muted-foreground/20">
                    <UserX className="w-16 h-16" strokeWidth={0.8} />
                    <span className="text-[13px]">No match found</span>
                  </div>
                </div>
                <span className="text-[11px] text-muted-foreground/50 uppercase tracking-[0.15em] font-medium">Enrolled</span>
              </div>

              {/* Detected */}
              <div className="flex flex-col items-center gap-3">
                <div className="w-[200px] h-[200px] sm:w-[260px] sm:h-[260px] lg:w-[320px] lg:h-[320px] rounded-2xl overflow-hidden border border-border/20 bg-muted/5 flex items-center justify-center">
                  {unknownRecord.lastDetectedFaceThumbnail ? (
                    <img src={unknownRecord.lastDetectedFaceThumbnail} alt="Unknown face" className="w-full h-full object-cover" />
                  ) : (
                    <div className="flex flex-col items-center gap-2 text-muted-foreground/30">
                      <Camera className="w-16 h-16" strokeWidth={0.8} />
                      <span className="text-[11px]">No detected frame</span>
                    </div>
                  )}
                </div>
                <span className="text-[11px] text-muted-foreground/50 uppercase tracking-[0.15em] font-medium">Detected</span>
              </div>
            </div>
          </div>

          {/* RIGHT: Details */}
          <div className="md:w-[45%] p-6 space-y-5">
            <h3 className="text-[22px] font-semibold text-foreground tracking-tight">Unknown Person</h3>

            <div className="grid grid-cols-2 gap-4">
              <StatCard label="Seen" value={`${unknownRecord.count}×`} accent />
              <StatCard label="Duration" value={unknownRecord.count > 1 ? durationStr : "—"} />
              <StatCard label="First Seen" value={fmtDateTime(unknownRecord.firstSeenAt)} small />
              <StatCard label="Last Seen" value={fmtDateTime(unknownRecord.lastSeenAt)} small />
            </div>

            <div className="flex items-center gap-2 text-[13px] text-muted-foreground/60">
              <Camera className="w-4 h-4" strokeWidth={1.5} />
              <span>{unknownRecord.cameraName}</span>
            </div>
            <div className="text-[11px] text-muted-foreground/30 font-mono truncate">
              Track: {unknownRecord.key}
            </div>
          </div>
        </div>
      </div>

      {/* Footer */}
      <div className="flex items-center justify-end px-6 py-3 border-t border-border/20 bg-[hsl(0,0%,5%)] flex-shrink-0">
        <button
          onClick={onClose}
          className="text-[12px] text-muted-foreground/50 hover:text-foreground/70 transition-colors px-4 py-1.5 rounded-lg hover:bg-accent/15"
        >
          Close
        </button>
      </div>
    </div>
  );
}

// ─── Stat Card ───

function StatCard({ label, value, accent, small }: { label: string; value: string; accent?: boolean; small?: boolean }) {
  return (
    <div className="rounded-xl border border-border/15 bg-[hsl(0,0%,7%)] p-3.5">
      <div className="text-[10px] text-muted-foreground/40 uppercase tracking-[0.15em] mb-1">{label}</div>
      <div className={`font-semibold tracking-tight ${
        accent ? "text-primary text-[26px]" : small ? "text-foreground/80 text-[14px]" : "text-foreground/80 text-[22px]"
      }`}>
        {value}
      </div>
    </div>
  );
}

// ─── Inspector Tabs ───

function InspectorTabs({
  recentEvents,
  matchHistory,
  historyLoading,
  matchDays,
  cameraMap,
  currentCameraId,
  currentCameraName,
}: {
  recentEvents: LiveDetection[];
  matchHistory: MatchEventRow[];
  historyLoading: boolean;
  matchDays: Map<string, number> | undefined;
  cameraMap: Map<string, { name: string; type: string; ip: string | null }>;
  currentCameraId: string;
  currentCameraName: string;
}) {
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [calMonth, setCalMonth] = useState(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  });

  const personId = recentEvents[0]?.face.recognition?.personId ?? null;
  const { data: dayMatches = [] } = useMatchesByPersonAndDate(personId, selectedDate);

  const camInfo = cameraMap.get(currentCameraId);

  return (
    <Tabs defaultValue="recent" className="flex-1 flex flex-col min-h-0">
      <TabsList className="mx-6 mt-4 bg-[hsl(0,0%,8%)] border border-border/15 h-9">
        <TabsTrigger value="recent" className="text-[11px] data-[state=active]:bg-[hsl(0,0%,12%)]">Recent Matches</TabsTrigger>
        <TabsTrigger value="calendar" className="text-[11px] data-[state=active]:bg-[hsl(0,0%,12%)]">Calendar</TabsTrigger>
        <TabsTrigger value="camera" className="text-[11px] data-[state=active]:bg-[hsl(0,0%,12%)]">Camera</TabsTrigger>
      </TabsList>

      <TabsContent value="recent" className="flex-1 overflow-y-auto px-6 pb-4 max-h-[300px]">
        {recentEvents.length === 0 && !historyLoading && (
          <div className="text-[13px] text-muted-foreground/40 text-center py-8">No events recorded</div>
        )}
        {recentEvents.map((ev, i) => (
          <div key={ev.id + i} className="flex items-center gap-4 py-3 border-b border-border/10 last:border-0">
            <div className="w-10 h-10 rounded-lg overflow-hidden border border-border/20 bg-muted/10 flex-shrink-0">
              {ev.detectedFaceThumbnail ? (
                <img src={ev.detectedFaceThumbnail} alt="" className="w-full h-full object-cover" />
              ) : (
                <User className="w-5 h-5 text-muted-foreground/20 m-auto mt-2.5" strokeWidth={1.5} />
              )}
            </div>
            <div className="flex-1 min-w-0">
              <div className="text-[14px] text-foreground/80 font-medium">
                {fmtTime(ev.timestamp)}
              </div>
              <div className="flex items-center gap-3 text-[12px] text-muted-foreground/50 mt-0.5">
                <span>{ev.cameraName}</span>
                <span>·</span>
                <span>{Math.round((ev.face.recognition?.confidence ?? 0) * 100)}%</span>
              </div>
            </div>
          </div>
        ))}
        {/* DB match history below live events */}
        {matchHistory.length > 0 && (
          <>
            <div className="text-[10px] text-muted-foreground/30 uppercase tracking-wider mt-4 mb-2">
              Database History ({matchHistory.length})
            </div>
            {matchHistory.slice(0, 20).map((m) => {
              const cam = m.camera_id ? cameraMap.get(m.camera_id) : null;
              const camName = cam?.name ?? "Webcam";
              return (
                <div key={m.id} className="flex items-center gap-4 py-2.5 border-b border-border/10 last:border-0">
                  <div className="w-8 h-8 rounded overflow-hidden border border-border/20 bg-muted/10 flex-shrink-0">
                    {m.thumbnail_url ? (
                      <img src={m.thumbnail_url} alt="" className="w-full h-full object-cover" />
                    ) : (
                      <User className="w-4 h-4 text-muted-foreground/20 m-auto mt-2" strokeWidth={1.5} />
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="text-[13px] text-foreground/70">{fmtDateTime(m.created_at)}</div>
                    <div className="text-[11px] text-muted-foreground/50">
                      {camName} · {Math.round(m.confidence * 100)}%
                    </div>
                  </div>
                </div>
              );
            })}
          </>
        )}
      </TabsContent>

      <TabsContent value="calendar" className="px-6 pb-4 overflow-y-auto max-h-[300px]">
        {selectedDate ? (
          <div>
            <button
              onClick={() => setSelectedDate(null)}
              className="flex items-center gap-1 text-[12px] text-muted-foreground/60 hover:text-foreground/70 mb-3"
            >
              <ChevronLeft className="w-3.5 h-3.5" /> Back to calendar
            </button>
            <div className="text-[13px] text-foreground/70 mb-3">{selectedDate} — {dayMatches.length} match(es)</div>
            {dayMatches.map((m) => {
              const cam = m.camera_id ? cameraMap.get(m.camera_id) : null;
              return (
                <div key={m.id} className="flex items-center gap-3 py-2 border-b border-border/10 last:border-0">
                  <div className="text-[13px] text-foreground/70">{fmtTime(m.created_at)}</div>
                  <div className="text-[11px] text-muted-foreground/50">{cam?.name ?? "Webcam"}</div>
                  <div className="text-[11px] text-muted-foreground/40 ml-auto">{Math.round(m.confidence * 100)}%</div>
                </div>
              );
            })}
          </div>
        ) : (
          <InspectorCalendar
            matchDays={matchDays}
            calMonth={calMonth}
            onMonthChange={setCalMonth}
            onSelectDate={setSelectedDate}
          />
        )}
      </TabsContent>

      <TabsContent value="camera" className="px-6 pb-4">
        <div className="space-y-4 pt-2">
          <div className="rounded-xl border border-border/15 bg-[hsl(0,0%,7%)] p-5 space-y-3">
            <div className="flex items-center gap-2 text-[16px] text-foreground/80 font-medium">
              <Camera className="w-5 h-5" strokeWidth={1.5} />
              {currentCameraName}
            </div>
            {camInfo && (
              <div className="space-y-2 text-[13px]">
                <div className="flex items-center gap-2 text-muted-foreground/60">
                  <span className="text-muted-foreground/40 w-14">Type</span>
                  <span>{camInfo.type}</span>
                </div>
                {camInfo.ip && (
                  <div className="flex items-center gap-2 text-muted-foreground/60">
                    <span className="text-muted-foreground/40 w-14">IP</span>
                    <span className="font-mono text-[12px]">{camInfo.ip}</span>
                  </div>
                )}
                <div className="flex items-center gap-2 text-muted-foreground/60">
                  <span className="text-muted-foreground/40 w-14">ID</span>
                  <span className="font-mono text-[11px] text-muted-foreground/40 truncate">{currentCameraId}</span>
                </div>
              </div>
            )}
            {!camInfo && currentCameraId === "webcam" && (
              <div className="text-[13px] text-muted-foreground/50">Local browser webcam</div>
            )}
          </div>
        </div>
      </TabsContent>
    </Tabs>
  );
}

// ─── Inspector Calendar ───

function InspectorCalendar({
  matchDays,
  calMonth,
  onMonthChange,
  onSelectDate,
}: {
  matchDays: Map<string, number> | undefined;
  calMonth: { year: number; month: number };
  onMonthChange: (m: { year: number; month: number }) => void;
  onSelectDate: (date: string) => void;
}) {
  const { year, month } = calMonth;
  const firstDay = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const monthName = new Date(year, month).toLocaleDateString("en-US", { month: "long", year: "numeric" });

  const cells: (number | null)[] = [];
  for (let i = 0; i < firstDay; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(d);

  const prevMonth = () => onMonthChange(month === 0 ? { year: year - 1, month: 11 } : { year, month: month - 1 });
  const nextMonth = () => onMonthChange(month === 11 ? { year: year + 1, month: 0 } : { year, month: month + 1 });

  return (
    <div className="pt-2">
      <div className="flex items-center justify-between mb-4">
        <button onClick={prevMonth} className="p-1.5 hover:bg-accent/20 rounded-lg transition-colors">
          <ChevronLeft className="w-4 h-4 text-muted-foreground" strokeWidth={1.5} />
        </button>
        <span className="text-[14px] text-foreground/80 font-medium">{monthName}</span>
        <button onClick={nextMonth} className="p-1.5 hover:bg-accent/20 rounded-lg transition-colors">
          <ChevronRight className="w-4 h-4 text-muted-foreground" strokeWidth={1.5} />
        </button>
      </div>
      <div className="grid grid-cols-7 gap-1 text-center">
        {["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map(d => (
          <div key={d} className="text-[11px] text-muted-foreground/40 py-1.5">{d}</div>
        ))}
        {cells.map((day, i) => {
          if (day === null) return <div key={`e${i}`} />;
          const dateStr = `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
          const count = matchDays?.get(dateStr) ?? 0;
          const hasMatches = count > 0;
          return (
            <button
              key={dateStr}
              onClick={() => hasMatches && onSelectDate(dateStr)}
              disabled={!hasMatches}
              className={`py-2 text-[13px] rounded-lg relative transition-colors ${
                hasMatches
                  ? "text-foreground font-medium hover:bg-primary/20 cursor-pointer"
                  : "text-muted-foreground/25 cursor-default"
              }`}
            >
              {day}
              {hasMatches && (
                <span className="absolute bottom-0.5 left-1/2 -translate-x-1/2 w-1.5 h-1.5 rounded-full bg-primary" />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
