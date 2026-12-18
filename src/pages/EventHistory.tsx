import { useState, useRef, useCallback } from "react";
import { Search, ChevronDown, Radio, Loader2, Maximize2 } from "lucide-react";
import { EventFaceDialog } from "@/components/events/EventFaceDialog";
import { useI18n } from "@/contexts/I18nContext";
import { useEventHistory, type RealEvent } from "@/hooks/useEventHistory";

type FilterType = "all" | "RECOGNIZED" | "UNKNOWN" | "DETECTED";

const EventHistory = () => {
  const [filter, setFilter] = useState<FilterType>("all");
  const [search, setSearch] = useState("");
  const [expandedRow, setExpandedRow] = useState<string | null>(null);
  // The event shown large (double-click a row): by id, so live events
  // arriving at the top do not swap it for another.
  const [viewingId, setViewingId] = useState<string | null>(null);
  const { t } = useI18n();
  const { events, loading, hasMore, loadMore, isLive } = useEventHistory();

  // Sentinel ref for infinite scroll
  const observer = useRef<IntersectionObserver | null>(null);
  const lastRowRef = useCallback(
    (node: HTMLDivElement | null) => {
      if (loading) return;
      if (observer.current) observer.current.disconnect();
      observer.current = new IntersectionObserver((entries) => {
        if (entries[0].isIntersecting && hasMore) loadMore();
      });
      if (node) observer.current.observe(node);
    },
    [loading, hasMore, loadMore]
  );

  const filtered = events.filter((e) => {
    if (filter !== "all" && e.eventType !== filter) return false;
    if (search) {
      const q = search.toLowerCase();
      return (
        (e.personName?.toLowerCase().includes(q)) ||
        e.cameraName.toLowerCase().includes(q) ||
        e.eventType.toLowerCase().includes(q)
      );
    }
    return true;
  });

  const viewingIndex = viewingId ? filtered.findIndex((e) => e.id === viewingId) : -1;
  const showEvent = useCallback(
    (i: number | null) => setViewingId(i === null ? null : filtered[i]?.id ?? null),
    [filtered],
  );

  const filterButtons: { label: string; value: FilterType }[] = [
    { label: t("events.all"), value: "all" },
    { label: t("events.matches"), value: "RECOGNIZED" },
    { label: t("events.detections"), value: "DETECTED" },
    { label: t("events.alerts"), value: "UNKNOWN" },
  ];

  const formatTime = (iso: string) => {
    const d = new Date(iso);
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  };

  const formatFullTime = (iso: string) => {
    const d = new Date(iso);
    return d.toLocaleString();
  };

  const eventTypeBadge = (e: RealEvent) => {
    switch (e.eventType) {
      case "RECOGNIZED":
        return <span className="text-xs px-2 py-0.5 rounded bg-success/20 text-success">{t("events.matches")}</span>;
      case "UNKNOWN":
        return <span className="text-xs px-2 py-0.5 rounded bg-destructive/20 text-destructive">Unknown</span>;
      default:
        return <span className="text-xs px-2 py-0.5 rounded bg-muted text-muted-foreground">{t("events.detections")}</span>;
    }
  };

  return (
    <div className="space-y-10">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-4xl font-display tracking-wide text-foreground">{t("events.title")}</h1>
          <p className="text-muted-foreground text-sm mt-2 tracking-wide">
            {events.length} {t("events.eventsRecorded")}
          </p>
        </div>
        {isLive && (
          <div className="flex items-center gap-2 text-success text-xs font-medium">
            <Radio className="w-3.5 h-3.5 animate-pulse" />
            Live
          </div>
        )}
      </div>

      <div className="flex items-center gap-4 opacity-0 animate-fade-in">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" strokeWidth={1.5} />
          <input
            placeholder={t("events.searchEvents")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full bg-card border border-border rounded pl-10 pr-4 py-2.5 text-sm text-foreground focus:border-primary/50 focus:outline-none transition-colors"
          />
        </div>
        <div className="flex gap-2">
          {filterButtons.map((f) => (
            <button
              key={f.value}
              onClick={() => setFilter(f.value)}
              className={`px-3 py-1.5 text-xs rounded border transition-colors ${
                filter === f.value
                  ? "border-primary/50 text-foreground bg-primary/10"
                  : "border-border text-muted-foreground hover:text-foreground"
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      <div className="glass-card rounded overflow-hidden opacity-0 animate-fade-in" style={{ animationDelay: "150ms" }}>
        <div className="grid grid-cols-[60px_140px_1fr_1fr_100px_80px_40px] gap-4 px-6 py-3 text-xs text-muted-foreground tracking-widest uppercase border-b border-border/50">
          <span></span>
          <span>{t("events.timestamp")}</span>
          <span>{t("events.camera")}</span>
          <span>{t("events.identity")}</span>
          <span>{t("events.confidence")}</span>
          <span>{t("events.type")}</span>
          <span />
        </div>

        {!loading && filtered.length === 0 && (
          <div className="px-6 py-16 text-center text-muted-foreground text-sm">
            No events yet
          </div>
        )}

        {filtered.map((event, idx) => (
          <div
            key={event.id}
            ref={idx === filtered.length - 1 ? lastRowRef : undefined}
          >
            <div
              className="grid grid-cols-[60px_140px_1fr_1fr_100px_80px_40px] gap-4 px-6 py-4 border-b border-border/30 hover:bg-accent/30 transition-colors cursor-pointer select-none"
              onClick={() => setExpandedRow(expandedRow === event.id ? null : event.id)}
              onDoubleClick={() => setViewingId(event.id)}
              title="Double-click to see the face larger"
              data-testid="event-row"
            >
              <span className="flex items-center justify-center">
                {event.thumbnailUrl ? (
                  <img
                    src={event.thumbnailUrl}
                    alt=""
                    className="w-10 h-10 rounded object-cover border border-border/50"
                  />
                ) : (
                  <div className="w-10 h-10 rounded bg-muted/50 border border-border/30" />
                )}
              </span>
              <span className="text-sm text-muted-foreground font-mono self-center">{formatTime(event.timestamp)}</span>
              <span className="text-sm text-foreground self-center">{event.cameraName}</span>
              <span className={`text-sm self-center ${!event.personName ? "text-muted-foreground italic" : "text-foreground"}`}>
                {event.personName || "Unknown"}
              </span>
              <span className="text-sm text-muted-foreground self-center">
                {event.confidence > 0 ? `${(event.confidence * 100).toFixed(1)}%` : "—"}
              </span>
              <span className="self-center">{eventTypeBadge(event)}</span>
              <ChevronDown
                className={`w-4 h-4 text-muted-foreground transition-transform self-center ${expandedRow === event.id ? "rotate-180" : ""}`}
                strokeWidth={1.5}
              />
            </div>
            {expandedRow === event.id && (
              <div className="px-6 py-4 bg-accent/20 border-b border-border/30 text-sm text-muted-foreground space-y-1 animate-fade-in">
                <p>{t("events.fullTimestamp")}: {formatFullTime(event.timestamp)}</p>
                <p>{t("events.camera")}: {event.cameraName}</p>
                {event.personName && <p>Person: {event.personName}</p>}
                {event.personTags.length > 0 && <p>Tags: {event.personTags.join(", ")}</p>}
                {event.confidence > 0 && <p>Confidence: {(event.confidence * 100).toFixed(2)}%</p>}
                {(event.durationSeconds ?? 0) > 0 && (
                  <p>Duration: {(event.durationSeconds ?? 0).toFixed(1)}s ({event.frameCount ?? 1} frames)</p>
                )}
                {event.isStatic && (
                  <p className="text-amber-500">⚠ Static face (poster/photo detected)</p>
                )}
                {/* Ternary rather than `&&`: metadata.source is unknown, and a
                    falsy-but-renderable value (0, "") would be rendered raw. */}
                {event.metadata?.source ? <p>Source: {String(event.metadata.source)}</p> : null}
                {event.trackId && <p className="font-mono text-xs">Track: {event.trackId}</p>}
                <button
                  type="button"
                  onClick={() => setViewingId(event.id)}
                  className="mt-2 inline-flex items-center gap-1.5 rounded border border-border px-2.5 py-1 text-xs text-foreground hover:bg-accent"
                >
                  <Maximize2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                  See the face larger
                </button>
              </div>
            )}
          </div>
        ))}

        {loading && (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
          </div>
        )}
      </div>

      <EventFaceDialog events={filtered} index={viewingIndex >= 0 ? viewingIndex : null} onIndexChange={showEvent} />
    </div>
  );
};

export default EventHistory;
