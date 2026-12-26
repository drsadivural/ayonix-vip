import { useState, useRef, useCallback, useMemo, type KeyboardEvent } from "react";
import { Search, Radio, Loader2, Maximize2, RefreshCw, ScanSearch, X, UserPlus } from "lucide-react";
import { EnrolFaceDialog } from "@/components/cameras/EnrolFaceDialog";
import type { CameraFace } from "@/hooks/useCameraFaces";
import { EventFaceDialog } from "@/components/events/EventFaceDialog";
import { RescanDialog } from "@/components/events/RescanDialog";
import { PhotoSearchDialog, type PhotoSearchResult } from "@/components/events/PhotoSearchDialog";
import { DateRangeFilter } from "@/components/dates/DateRangeFilter";
import { useDateRangeParam } from "@/hooks/useDateRangeParam";
import { isWithin } from "@/lib/dateRange";
import { useI18n } from "@/contexts/I18nContext";
import { useAuth } from "@/contexts/AuthContext";
import { isOfflineMode } from "@/lib/offlineMode";
import { applyRescanTo, mapRow, useEventHistory, withFreshPhotos, type RealEvent, type RescanFound } from "@/hooks/useEventHistory";
import { EventThumb } from "@/components/events/EventThumb";
import { CATEGORY_STYLE, bestConfidence, camerasOf, categoryOf, groupByPerson, type EventRow, type PersonRow } from "@/lib/eventGroups";

/** A photo search's results: its events mapped as the list's, most alike first. */
type FoundByPhoto = Omit<PhotoSearchResult, "events"> & { events: RealEvent[] };

/** What a rescan said of a row's event, under its identity. */
function RescanNote({ events }: { events: RealEvent[] }) {
  const byRescan = events.filter((e) => e.original).length;
  if (events.length > 1) {
    return byRescan > 0 ? (
      <span className="flex items-center gap-1 text-xs text-brand"><RefreshCw className="h-3 w-3" strokeWidth={1.5} />{byRescan} found by rescan</span>
    ) : null;
  }
  const e = events[0];
  if (e.original) {
    return (
      <span className="flex items-center gap-1 text-xs text-brand" title={`Matched on a rescan, ${new Date(e.rescan!.at).toLocaleString()}`}>
        <RefreshCw className="h-3 w-3" strokeWidth={1.5} />Rescan · was {e.original.eventType === "UNKNOWN" ? "Unknown" : "unmatched"}
      </span>
    );
  }
  if (e.rescan?.personId && e.personId && e.rescan.personId !== e.personId) {
    return <span className="block truncate text-xs text-warning">Rescan: {e.rescan.personName || "someone else"}</span>;
  }
  return null;
}

type FilterType = "all" | "RECOGNIZED" | "UNKNOWN" | "DETECTED";

/** Face, time, camera, identity, category, confidence, type, and the "see it larger" mark. */
const COLUMNS = "grid-cols-[60px_140px_1fr_1fr_110px_120px_80px_40px]";

/** An event as the enrol dialog takes a face. */
function faceOf(e: RealEvent): CameraFace {
  return {
    id: e.id, at: e.timestamp, personId: e.personId, name: e.personName, matched: e.matched,
    confidence: e.confidence, photo: e.thumbnailUrl, event: e,
  };
}

const EventHistory = () => {
  const [filter, setFilter] = useState<FilterType>("all");
  const [search, setSearch] = useState("");
  // The event shown large (click a row), by id: live events arriving at the
  // top do not swap it for another. With a person, it steps through that
  // person's matches; otherwise through all the events listed.
  const [viewing, setViewing] = useState<{ id: string; personId: string | null } | null>(null);
  const { t } = useI18n();
  const { hasPermission } = useAuth();
  const { range, bounds, setRange } = useDateRangeParam();
  const { events, loading, hasMore, loadMore, isLive, applyRescan, tenantId } = useEventHistory(bounds);
  // Past dates get no new events.
  const liveNow = isLive && isWithin(new Date().toISOString(), bounds);
  const [rescanOpen, setRescanOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  // The events a searched face appears in; null: all events.
  const [found, setFound] = useState<FoundByPhoto | null>(null);
  const canRescan = !isOfflineMode && hasPermission("manage_settings");
  // An event's face can be added to someone's enrolment (or as a new person)
  // by whoever manages enrolment: the same as a face on the Cameras page.
  const canEnrol = !isOfflineMode && hasPermission("manage_enrollment") && !!tenantId;
  const [enrolling, setEnrolling] = useState<CameraFace | null>(null);
  const enrolEvent = useCallback((e: RealEvent) => setEnrolling(faceOf(e)), []);

  const onRescanPage = useCallback((page: RescanFound[]) => {
    applyRescan(page);
    setFound((f) => (f ? { ...f, events: applyRescanTo(f.events, page) } : f));
  }, [applyRescan]);
  const onPhotoResult = useCallback(async (result: PhotoSearchResult) => {
    const mapped = await withFreshPhotos(result.events.map(mapRow));
    setFound({ ...result, events: mapped });
    setViewing(null);
  }, []);

  // Sentinel ref for infinite scroll
  const observer = useRef<IntersectionObserver | null>(null);
  const lastRowRef = useCallback(
    (node: HTMLDivElement | null) => {
      if (loading) return;
      if (observer.current) observer.current.disconnect();
      observer.current = new IntersectionObserver((entries) => {
        if (entries[0].isIntersecting && hasMore && !found) loadMore();
      });
      if (node) observer.current.observe(node);
    },
    [loading, hasMore, loadMore, found]
  );

  const listed = found ? found.events : events;
  const filtered = useMemo(
    () =>
      listed.filter((e) => {
        if (found && !isWithin(e.timestamp, bounds)) return false;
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
    [listed, filter, search, found, bounds],
  );
  // Each person's matches in one row, where their newest match is; a photo
  // search's events each in its own, most alike first.
  const rows = useMemo<EventRow[]>(
    () => (found ? filtered.map((e) => ({ kind: "event", key: `event:${e.id}`, event: e })) : groupByPerson(filtered)),
    [filtered, found],
  );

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

  const today = new Date().toDateString();
  const formatTime = (iso: string) => {
    const d = new Date(iso);
    // A time alone is today's; another day's event says which day.
    if (d.toDateString() !== today) return d.toLocaleString([], { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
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
          <EventThumb event={latest} />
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
          <RescanNote events={list} />
        </span>
        <span className="self-center">{categoryBadge(categoryOf(latest))}</span>
        {found ? (
          <span className="text-sm text-foreground self-center" title="How alike its face is to the searched one">
            {latest.similarity != null ? `${(latest.similarity * 100).toFixed(1)}%` : "—"}
          </span>
        ) : (
          <span className="text-sm text-muted-foreground self-center" title={count > 1 ? `The best of ${count} matches` : undefined}>
            {best > 0 ? `${(best * 100).toFixed(1)}%` : "—"}
          </span>
        )}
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
        <div className="flex items-center gap-3">
          {liveNow && (
            <div className="flex items-center gap-2 text-success text-xs font-medium">
              <Radio className="w-3.5 h-3.5 animate-pulse" />
              Live
            </div>
          )}
          {!isOfflineMode && (
            <button type="button" onClick={() => setSearchOpen(true)}
              className="flex items-center gap-2 px-4 py-2 text-sm border border-border text-foreground rounded hover:bg-accent transition-colors">
              <ScanSearch className="w-4 h-4" strokeWidth={1.5} />{t("events.searchByPhoto")}
            </button>
          )}
          {canRescan && (
            <button type="button" onClick={() => setRescanOpen(true)}
              className="flex items-center gap-2 px-4 py-2 text-sm border border-border text-foreground rounded hover:bg-accent transition-colors">
              <RefreshCw className="w-4 h-4" strokeWidth={1.5} />{t("events.rescan")}
            </button>
          )}
        </div>
      </div>

      {found && (
        <div className="glass-card rounded p-4 flex items-center gap-4 opacity-0 animate-fade-in" data-testid="photo-search-banner">
          <img src={found.photo} alt="The searched face" className="h-14 w-14 shrink-0 rounded object-cover border border-border/50" />
          <div className="min-w-0 flex-1">
            <p className="text-sm text-foreground">
              {found.events.length === 0
                ? "No events with this face"
                : `${found.events.length.toLocaleString()} event${found.events.length === 1 ? "" : "s"} with this face`}
              <span className="text-muted-foreground">
                {" "}· {{ "24h": t("events.period24h"), "7d": t("events.period7d"), "30d": t("events.period30d"), all: t("events.periodAll") }[found.period]}
                {" "}· {found.closeness === "close" ? t("events.closeMatches") : t("events.moreResults")}
              </span>
            </p>
            {found.indexed < found.total && (
              <p className="text-xs text-muted-foreground mt-1">
                {found.indexed.toLocaleString()} of {found.total.toLocaleString()} events in this period could be searched.
                {canRescan ? " Rescan all events of the period to search the others too." : " An administrator's rescan of all events makes the others searchable."}
              </p>
            )}
          </div>
          <button type="button" onClick={() => { setFound(null); setViewing(null); }}
            className="flex shrink-0 items-center gap-1.5 rounded border border-border px-3 py-1.5 text-xs text-foreground hover:bg-accent">
            <X className="h-3.5 w-3.5" strokeWidth={1.5} />{t("events.clearSearch")}
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-4 opacity-0 animate-fade-in">
        <div className="relative flex-1 min-w-[12rem] max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" strokeWidth={1.5} />
          <input
            placeholder={t("events.searchEvents")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full bg-card border border-border rounded pl-10 pr-4 py-2.5 text-sm text-foreground focus:border-primary/50 focus:outline-none transition-colors"
          />
        </div>
        <DateRangeFilter value={range} onChange={setRange} />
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
          <span>{found ? t("events.similarity") : t("events.confidence")}</span>
          <span>{t("events.type")}</span>
          <span />
        </div>

        {!loading && rows.length === 0 && (
          <div className="px-6 py-16 text-center text-muted-foreground text-sm">
            {found ? "No events with this face in this period" : range ? t("dates.none") : "No events yet"}
          </div>
        )}

        {rows.map((row, idx) => (
          <div key={row.key} ref={idx === rows.length - 1 ? lastRowRef : undefined}>
            {renderRow(row)}
          </div>
        ))}

        {loading && !found && (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
          </div>
        )}
      </div>

      {canRescan && (
        <RescanDialog open={rescanOpen} onOpenChange={setRescanOpen} tenantId={tenantId} onPage={onRescanPage} />
      )}
      {!isOfflineMode && (
        <PhotoSearchDialog open={searchOpen} onOpenChange={setSearchOpen} tenantId={tenantId}
          onResult={(r) => { void onPhotoResult(r); }} />
      )}

      <EventFaceDialog
        events={shown}
        index={viewingIndex >= 0 ? viewingIndex : null}
        onIndexChange={showEvent}
        scope={personEvents && personEvents[0] ? `matches of ${personEvents[0].personName || "this person"}` : undefined}
        actions={canEnrol ? (event) => (
          <button type="button" onClick={() => enrolEvent(event)} data-testid="event-enrol"
            className="flex items-center gap-1.5 rounded bg-primary px-3 py-1.5 text-sm text-primary-foreground hover:opacity-90 transition-opacity">
            <UserPlus className="h-4 w-4" strokeWidth={1.5} /> Add to enrollment
          </button>
        ) : undefined}
      />
      {enrolling && canEnrol && <EnrolFaceDialog face={enrolling} tenantId={tenantId} onClose={() => setEnrolling(null)} />}
    </div>
  );
};

export default EventHistory;
