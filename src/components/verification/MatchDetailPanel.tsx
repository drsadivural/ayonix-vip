import { memo, useState, useMemo } from "react";
import { ArrowLeft, User, AlertTriangle, MapPin, Camera, Clock, CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import type { LiveDetection, PersonCategory } from "@/types/verification";
import { CATEGORY_COLORS } from "@/types/verification";
import { useMatchesByPerson, useMatchDaysByPerson, useMatchesByPersonAndDate, type MatchEventRow } from "@/hooks/useMatchHistory";
import { usePersonThumbnail } from "@/hooks/usePersonThumbnail";
import { useCameras } from "@/hooks/useCameras";

interface MatchDetailPanelProps {
  detection: LiveDetection;
  allDetections: LiveDetection[];
  onBack: () => void;
}

const CATEGORY_BADGE: Record<PersonCategory, string> = {
  // Category colours, darkened in the light theme so the text keeps its
  // contrast on a light card (the dark-tuned gold was ~2.3:1 on white).
  VIP: "bg-[rgba(201,168,76,0.15)] text-[#8A6D1F] dark:text-[#C9A84C]",
  Employee: "bg-[rgba(74,158,191,0.15)] text-[#2C6A85] dark:text-[#4A9EBF]",
  Guest: "bg-[rgba(122,138,122,0.18)] text-[#4C5C4C] dark:text-[#7A8A7A]",
  Blacklist: "bg-[rgba(192,57,43,0.18)] text-[#A3301F] dark:text-[#C0392B]",
};

type DetailTab = "history" | "calendar";

const MatchDetailPanel = memo(function MatchDetailPanel({
  detection,
  onBack,
}: MatchDetailPanelProps) {
  const rec = detection.face.recognition;
  const personId = rec?.personId ?? null;

  const [activeTab, setActiveTab] = useState<DetailTab>("history");
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [selectedMatchEvent, setSelectedMatchEvent] = useState<MatchEventRow | null>(null);
  const [calMonth, setCalMonth] = useState(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  });

  // Real data hooks
  const { data: matchHistory = [], isLoading: historyLoading } = useMatchesByPerson(personId, 50);
  const { data: matchDays } = useMatchDaysByPerson(personId);
  const { data: dayMatches = [] } = useMatchesByPersonAndDate(personId, selectedDate);
  const { data: thumbnailUrl } = usePersonThumbnail(personId);
  const { data: cameras = [] } = useCameras();

  const cameraMap = useMemo(() => {
    const m = new Map<string, { name: string; type: string; ip: string | null }>();
    for (const c of cameras) m.set(c.id, { name: c.name, type: c.type, ip: c.ip });
    return m;
  }, [cameras]);

  if (!rec) return null;

  const color = CATEGORY_COLORS[rec.category];
  const isBlacklist = rec.category === "Blacklist";

  const fmtTime = (ts: string | number) => {
    const d = typeof ts === "string" ? new Date(ts) : new Date(ts);
    return d.toLocaleTimeString("en-US", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
  };

  const fmtDate = (ts: string | number) => {
    const d = typeof ts === "string" ? new Date(ts) : new Date(ts);
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  };

  const bestScore = matchHistory.length > 0
    ? Math.max(...matchHistory.map(h => h.confidence))
    : rec.confidence;

  // Camera info for selected match event
  const selectedCamera = selectedMatchEvent?.camera_id
    ? cameraMap.get(selectedMatchEvent.camera_id)
    : null;
  const selectedCameraName = selectedMatchEvent
    ? (selectedCamera?.name ?? (selectedMatchEvent.metadata as Record<string, unknown>)?.camera_name as string ?? "Unknown")
    : null;

  return (
    <div className="flex flex-col h-full">
      {/* Back button */}
      <button
        onClick={() => {
          if (selectedMatchEvent) { setSelectedMatchEvent(null); return; }
          if (selectedDate) { setSelectedDate(null); return; }
          onBack();
        }}
        className="flex items-center gap-1.5 px-4 py-2.5 text-10 text-muted-foreground hover:text-foreground transition-colors border-b border-border/20"
      >
        <ArrowLeft className="w-3 h-3" strokeWidth={1.5} />
        {selectedMatchEvent ? "Back to day" : selectedDate ? "Back to calendar" : "Back to matches"}
      </button>

      {/* Camera info panel for selected match event */}
      {selectedMatchEvent && (
        <div className="flex-1 overflow-y-auto">
          <div className="px-4 py-3 border-b border-border/20">
            <span className="text-8 text-muted-foreground/70 tracking-wider uppercase">Match Event Details</span>
          </div>
          <div className="px-4 py-3 space-y-3">
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 text-9">
                <Clock className="w-3 h-3 text-muted-foreground/70" strokeWidth={1.5} />
                <span className="text-foreground/80">{fmtDate(selectedMatchEvent.created_at)} · {fmtTime(selectedMatchEvent.created_at)}</span>
              </div>
              <div className="flex items-center gap-1.5 text-9">
                <span className="text-muted-foreground/75">Score:</span>
                <span className="text-foreground/80 font-medium">{Math.round(selectedMatchEvent.confidence * 100)}%</span>
              </div>
            </div>

            <div className="border-t border-border/10 pt-3">
              <span className="text-8 text-muted-foreground/70 tracking-wider uppercase block mb-2">Camera Info</span>
              <div className="space-y-1.5">
                <div className="flex items-center gap-1.5 text-9">
                  <Camera className="w-3 h-3 text-muted-foreground/70" strokeWidth={1.5} />
                  <span className="text-foreground/80">{selectedCameraName}</span>
                </div>
                {selectedMatchEvent.camera_id && (
                  <div className="flex items-center gap-1.5 text-9">
                    <span className="text-muted-foreground/75">ID:</span>
                    <span className="text-foreground/60 font-mono text-8">{selectedMatchEvent.camera_id}</span>
                  </div>
                )}
                {selectedCamera && (
                  <>
                    <div className="flex items-center gap-1.5 text-9">
                      <span className="text-muted-foreground/75">Type:</span>
                      <span className="text-foreground/80">{selectedCamera.type}</span>
                    </div>
                    {selectedCamera.ip && (
                      <div className="flex items-center gap-1.5 text-9">
                        <MapPin className="w-3 h-3 text-muted-foreground/70" strokeWidth={1.5} />
                        <span className="text-foreground/80">{selectedCamera.ip}</span>
                      </div>
                    )}
                  </>
                )}
                {!selectedMatchEvent.camera_id && (
                  <div className="text-9 text-muted-foreground/75">
                    Source: {((selectedMatchEvent.metadata as Record<string, unknown>)?.source as string) ?? "webcam"}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Person header (always visible unless viewing a match event) */}
      {!selectedMatchEvent && (
        <>
          <div className={`px-4 py-4 border-b border-border/20 ${isBlacklist ? "bg-destructive/5" : ""}`}>
            <div className="flex items-center gap-3">
              <div
                className="w-12 h-12 rounded-lg flex-shrink-0 flex items-center justify-center overflow-hidden"
                style={{ backgroundColor: `${color}20` }}
              >
                {thumbnailUrl ? (
                  <img src={thumbnailUrl} alt={rec.name} className="w-full h-full rounded-lg object-cover" />
                ) : rec.photoUrl ? (
                  <img src={rec.photoUrl} alt={rec.name} className="w-full h-full rounded-lg object-cover" />
                ) : isBlacklist ? (
                  <AlertTriangle className="w-5 h-5 text-destructive" strokeWidth={1.5} />
                ) : (
                  <User className="w-5 h-5" strokeWidth={1.5} style={{ color }} />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="text-sm text-foreground font-semibold truncate">{rec.name}</h3>
                <span
                  className={`inline-block text-8 px-1.5 py-0.5 rounded tracking-wider uppercase font-semibold mt-1 ${CATEGORY_BADGE[rec.category]}`}
                >
                  {rec.category}
                </span>
              </div>
            </div>
            <div className="flex items-center gap-4 mt-3 text-9">
              <span className="text-muted-foreground/80">
                Best score: <span className="text-foreground/80 font-medium">{Math.round(bestScore * 100)}%</span>
              </span>
              <span className="text-muted-foreground/80">
                Seen: <span className="text-foreground/80 font-medium">{matchHistory.length}×</span>
              </span>
            </div>
            {personId && (
              <div className="text-8 text-muted-foreground/70 mt-1 font-mono truncate">{personId}</div>
            )}
          </div>

          {/* Tab selector */}
          <div className="flex border-b border-border/20">
            <button
              onClick={() => { setActiveTab("history"); setSelectedDate(null); }}
              className={`flex-1 py-2 text-9 tracking-wider uppercase text-center transition-colors ${
                activeTab === "history" ? "text-foreground border-b-2 border-primary" : "text-muted-foreground/75 hover:text-muted-foreground"
              }`}
            >
              Last Matches
            </button>
            <button
              onClick={() => setActiveTab("calendar")}
              className={`flex-1 py-2 text-9 tracking-wider uppercase text-center transition-colors ${
                activeTab === "calendar" ? "text-foreground border-b-2 border-primary" : "text-muted-foreground/75 hover:text-muted-foreground"
              }`}
            >
              <CalendarDays className="w-3 h-3 inline mr-1" strokeWidth={1.5} />
              Calendar
            </button>
          </div>

          {/* Tab content */}
          <div className="flex-1 overflow-y-auto">
            {activeTab === "history" && !selectedDate && (
              <MatchHistoryList
                matches={matchHistory}
                loading={historyLoading}
                cameraMap={cameraMap}
                onSelectMatch={setSelectedMatchEvent}
              />
            )}
            {activeTab === "calendar" && !selectedDate && (
              <MatchCalendar
                matchDays={matchDays}
                calMonth={calMonth}
                onMonthChange={setCalMonth}
                onSelectDate={(d) => setSelectedDate(d)}
              />
            )}
            {selectedDate && (
              <>
                <div className="px-4 py-2 border-b border-border/10">
                  <span className="text-9 text-muted-foreground/80">{fmtDate(selectedDate + "T00:00:00Z")} — {dayMatches.length} match(es)</span>
                </div>
                <MatchHistoryList
                  matches={dayMatches}
                  loading={false}
                  cameraMap={cameraMap}
                  onSelectMatch={setSelectedMatchEvent}
                />
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
});

// ─── Sub-components ───

function MatchHistoryList({
  matches,
  loading,
  cameraMap,
  onSelectMatch,
}: {
  matches: MatchEventRow[];
  loading: boolean;
  cameraMap: Map<string, { name: string; type: string; ip: string | null }>;
  onSelectMatch: (m: MatchEventRow) => void;
}) {
  if (loading) {
    return (
      <div className="flex items-center justify-center h-20 text-10 text-muted-foreground/70">
        Loading match history…
      </div>
    );
  }

  if (matches.length === 0) {
    return (
      <div className="flex items-center justify-center h-20 text-10 text-muted-foreground/70">
        No matches yet
      </div>
    );
  }

  const fmtTime = (ts: string) =>
    new Date(ts).toLocaleTimeString("en-US", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });

  const fmtDate = (ts: string) =>
    new Date(ts).toLocaleDateString("en-US", { month: "short", day: "numeric" });

  return (
    <>
      {matches.map((m) => {
        const cam = m.camera_id ? cameraMap.get(m.camera_id) : null;
        const camName = cam?.name ?? ((m.metadata as Record<string, unknown>)?.camera_name as string) ?? "Webcam";
        return (
          <button
            key={m.id}
            onClick={() => onSelectMatch(m)}
            className="w-full px-4 py-3 border-b border-border/10 hover:bg-accent/10 transition-colors text-left"
          >
            <div className="space-y-1">
              <div className="flex items-center gap-1.5 text-9">
                <Clock className="w-3 h-3 text-muted-foreground/70" strokeWidth={1.5} />
                <span className="text-muted-foreground/70">{fmtDate(m.created_at)} · {fmtTime(m.created_at)}</span>
              </div>
              <div className="flex items-center gap-1.5 text-9">
                <Camera className="w-3 h-3 text-muted-foreground/70" strokeWidth={1.5} />
                <span className="text-muted-foreground/70">{camName}</span>
              </div>
              <div className="flex items-center gap-1.5 text-9">
                <MapPin className="w-3 h-3 text-muted-foreground/70" strokeWidth={1.5} />
                <span className="text-muted-foreground/75">Score: {Math.round(m.confidence * 100)}%</span>
              </div>
            </div>
          </button>
        );
      })}
    </>
  );
}

function MatchCalendar({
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

  const prevMonth = () => {
    if (month === 0) onMonthChange({ year: year - 1, month: 11 });
    else onMonthChange({ year, month: month - 1 });
  };
  const nextMonth = () => {
    if (month === 11) onMonthChange({ year: year + 1, month: 0 });
    else onMonthChange({ year, month: month + 1 });
  };

  return (
    <div className="px-3 py-3">
      <div className="flex items-center justify-between mb-3">
        <button onClick={prevMonth} className="p-1 hover:bg-accent/20 rounded transition-colors">
          <ChevronLeft className="w-3.5 h-3.5 text-muted-foreground" strokeWidth={1.5} />
        </button>
        <span className="text-10 text-foreground/80 font-medium">{monthName}</span>
        <button onClick={nextMonth} className="p-1 hover:bg-accent/20 rounded transition-colors">
          <ChevronRight className="w-3.5 h-3.5 text-muted-foreground" strokeWidth={1.5} />
        </button>
      </div>
      <div className="grid grid-cols-7 gap-px text-center">
        {["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map(d => (
          <div key={d} className="text-7 text-muted-foreground/70 py-1">{d}</div>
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
              className={`py-1 text-9 rounded relative transition-colors ${
                hasMatches
                  ? "text-foreground font-medium hover:bg-primary/20 cursor-pointer"
                  : "text-muted-foreground/70 cursor-default"
              }`}
            >
              {day}
              {hasMatches && (
                <span className="absolute bottom-0 left-1/2 -translate-x-1/2 w-1 h-1 rounded-full bg-primary" />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export default MatchDetailPanel;
