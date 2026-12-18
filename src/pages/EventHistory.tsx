import { useState, useRef, useCallback, useMemo, type KeyboardEvent } from "react";
import { Search, Radio, Loader2, Maximize2 } from "lucide-react";
import { EventFaceDialog } from "@/components/events/EventFaceDialog";
import { useI18n } from "@/contexts/I18nContext";
import { useEventHistory, type RealEvent } from "@/hooks/useEventHistory";
import { CATEGORY_STYLE, bestConfidence, camerasOf, categoryOf, groupByPerson, type EventRow, type PersonRow } from "@/lib/eventGroups";

type FilterType = "all" | "RECOGNIZED" | "UNKNOWN" | "DETECTED";

/** Face, time, camera, identity, category, confidence, type, and the "see it larger" mark. */
const COLUMNS = "grid-cols-[60px_140px_1fr_1fr_110px_120px_80px_40px]";

const EventHistory = () => {
  const [filter, setFilter] = useState<FilterType>("all");
  const [search, setSearch] = useState("");
  // The event shown large (click a row), by id: live events arriving at the
  // top do not swap it for another. With a person, it steps through that
  // person's matches; otherwise through all the events listed.
  const [viewing, setViewing] = useState<{ id: string; personId: string | null } | null>(null);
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

  const filtered = useMemo(
    () =>
      events.filter((e) => {
        if (filter !== "all" && e.eventType !== filter) return false;
        if (search) {
          const q = search.toLowerCase();
          return (
            (e.personName?.toLowerCase().includes(q)) ||
            e.cameraName.toLowerCase().includes(q) ||
            e.eventType.toLowerCase().includes(q) ||
            (categoryOf(e)?.toLowerCase().includes(q) ?? false)
          );
        }
        return true;
      }),
    [events, filter, search],
  );
  // Each person's matches in one row, where their newest match is.
  const rows = useMemo(() => groupByPerson(filtered), [filtered]);

  const personEvents = viewing?.personId
    ? rows.find((r): r is PersonRow => r.kind === "person" && r.personId === viewing.personId)?.events ?? []
    : null;
  const shown = personEvents ?? filtered;
  const viewingIndex = viewing ? shown.findIndex((e) => e.id === viewing.id) : -1;
  const showEvent = useCallback(
    (i: number | null) =>
      setViewing((v) => (i === null || !v ? null : shown[i] ? { id: shown[i].id, personId: v.personId } : null)),
    [shown],
  );
  const open = (row: EventRow) => {
    if (row.kind === "event") setViewing({ id: row.event.id, personId: null });
    // One match is an event like the others; several step through that person's.
    else setViewing({ id: row.events[0].id, personId: row.events.length > 1 ? row.personId : null });
  };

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

  const openOnKey = (e: KeyboardEvent<HTMLDivElement>, row: EventRow) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      open(row);
    }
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

  const categoryBadge = (category: string | null) =>
    category ? (
      <span className={`text-xs px-2 py-0.5 rounded ${CATEGORY_STYLE[category] ?? "bg-muted text-muted-foreground"}`}>{category}</span>
    ) : (
      <span className="text-sm text-muted-foreground">—</span>
    );

  const renderRow = (row: EventRow) => {
    const list = row.kind === "person" ? row.events : [row.event];
    const latest = list[0];
    const count = list.length;
    const cameras = camerasOf(list);
    const best = bestConfidence(list);
    const name = latest.personName || "Unknown";
    const label =
      count > 1
        ? `${name}, ${count} matches, latest ${formatTime(latest.timestamp)} at ${latest.cameraName}: see the faces larger`
        : `${name}, ${latest.cameraName}, ${formatTime(latest.timestamp)}: see the face larger`;
    return (
      <div
        role="button"
        tabIndex={0}
        className={`grid ${COLUMNS} gap-4 px-6 py-4 border-b border-border/30 hover:bg-accent/30 transition-colors cursor-pointer select-none focus-visible:outline-none focus-visible:bg-accent/30`}
        onClick={() => open(row)}
        onKeyDown={(e) => openOnKey(e, row)}
        aria-label={label}
        title={count > 1 ? "See the faces larger" : "See the face larger"}
        data-testid="event-row"
      >
        <span className="flex items-center justify-center">
          {latest.thumbnailUrl ? (
            <img src={latest.thumbnailUrl} alt="" className="w-10 h-10 rounded object-cover border border-border/50" />
          ) : (
            <div className="w-10 h-10 rounded bg-muted/50 border border-border/30" />
          )}
        </span>
        <span className="self-center min-w-0">
          <span className="block text-sm text-muted-foreground font-mono">{formatTime(latest.timestamp)}</span>
          {count > 1 && (
            <span className="block text-xs text-muted-foreground">first {formatTime(list[count - 1].timestamp)}</span>
          )}
        </span>
        <span className="self-center min-w-0" title={cameras.length > 1 ? cameras.join(", ") : undefined}>
          <span className="block truncate text-sm text-foreground">{latest.cameraName}</span>
          {cameras.length > 1 && (
            <span className="block text-xs text-muted-foreground">
              and {cameras.length - 1} more camera{cameras.length > 2 ? "s" : ""}
            </span>
          )}
        </span>
        <span className="self-center min-w-0">
          <span className={`block truncate text-sm ${!latest.personName ? "text-muted-foreground italic" : "text-foreground"}`}>{name}</span>
          {count > 1 && <span className="block text-xs text-muted-foreground">{count} matches</span>}
        </span>
        <span className="self-center">{categoryBadge(categoryOf(latest))}</span>
        <span className="text-sm text-muted-foreground self-center" title={count > 1 ? `The best of ${count} matches` : undefined}>
          {best > 0 ? `${(best * 100).toFixed(1)}%` : "—"}
        </span>
        <span className="self-center">{eventTypeBadge(latest)}</span>
        <Maximize2 className="w-4 h-4 text-muted-foreground self-center" strokeWidth={1.5} aria-hidden />
      </div>
    );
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
        <div className={`grid ${COLUMNS} gap-4 px-6 py-3 text-xs text-muted-foreground tracking-widest uppercase border-b border-border/50`}>
          <span></span>
          <span>{t("events.timestamp")}</span>
          <span>{t("events.camera")}</span>
          <span>{t("events.identity")}</span>
          <span>{t("events.category")}</span>
          <span>{t("events.confidence")}</span>
          <span>{t("events.type")}</span>
          <span />
        </div>

        {!loading && rows.length === 0 && (
          <div className="px-6 py-16 text-center text-muted-foreground text-sm">
            No events yet
          </div>
        )}

        {rows.map((row, idx) => (
          <div key={row.key} ref={idx === rows.length - 1 ? lastRowRef : undefined}>
            {renderRow(row)}
          </div>
        ))}

        {loading && (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
          </div>
        )}
      </div>

      <EventFaceDialog
        events={shown}
        index={viewingIndex >= 0 ? viewingIndex : null}
        onIndexChange={showEvent}
        scope={personEvents && personEvents[0] ? `matches of ${personEvents[0].personName || "this person"}` : undefined}
      />
    </div>
  );
};

export default EventHistory;
