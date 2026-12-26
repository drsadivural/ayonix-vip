import { useState, useEffect, useCallback, useRef } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useTenant } from "@/contexts/TenantContext";
import { isOfflineMode, API_BASE } from "@/lib/offlineMode";
import { isWithin, type DateBounds } from "@/lib/dateRange";
import { photoUrl, signPhotoPath, storagePathOf } from "@/lib/eventPhotos";

export interface RealEvent {
  id: string;
  timestamp: string;
  cameraId: string | null;
  cameraName: string;
  eventType: "RECOGNIZED" | "UNKNOWN" | "DETECTED";
  personId: string | null;
  personName: string | null;
  personTags: string[];
  confidence: number;
  thumbnailUrl: string | null;
  /** The photo's storage path, when known: a new link can be signed from it. */
  thumbnailPath?: string | null;
  matched: boolean;
  metadata: Record<string, unknown> | null;
  /** The event's last rescan (Event History's Rescan), when it had one. */
  rescan?: Rescan | null;
  /** The event's own result, when it matched nobody and a rescan found who it was. */
  original?: { personId: string | null; eventType: RealEvent["eventType"]; confidence: number } | null;
  /** How alike its face is to a searched one (Search by photo). */
  similarity?: number | null;
  // Tracking fields
  trackId?: string | null;
  firstSeen?: string | null;
  lastSeen?: string | null;
  durationSeconds?: number;
  frameCount?: number;
  isStatic?: boolean;
}

/** What a rescan found: who (nobody: null), how surely, and when; or why it could not look. */
export interface Rescan {
  personId: string | null;
  personName: string | null;
  personTags: string[];
  confidence: number | null;
  at: string;
  missing: "no_photo" | "no_face" | null;
}

const PAGE_SIZE = 50;

/** What an event row is read with: the person's name and tags too. */
export const EVENT_SELECT =
  "id, created_at, camera_id, confidence, matched, mode, thumbnail_url, metadata, person_id, persons(display_name, tags)";

/**
 * Event History reads its last rescan as well (event_faces, never the
 * template). As gateway-api's search by photo reads them (_shared/events.ts).
 */
export const EVENT_HISTORY_SELECT =
  `${EVENT_SELECT}, event_faces(rematch_person_id, rematch_confidence, rematched_at, missing, persons(display_name, tags))`;

/** The rescan an event row carries (one-to-one: an object, or a list of one). */
function rescanOf(row: any): Rescan | null {
  const f = Array.isArray(row?.event_faces) ? row.event_faces[0] : row?.event_faces;
  if (!f?.rematched_at) return null;
  return {
    personId: f.rematch_person_id ?? null,
    personName: f.persons?.display_name ?? null,
    personTags: f.persons?.tags ?? [],
    confidence: typeof f.rematch_confidence === "number" ? f.rematch_confidence : null,
    at: f.rematched_at,
    missing: f.missing === "no_photo" || f.missing === "no_face" ? f.missing : null,
  };
}

export function mapRow(row: any): RealEvent {
  const meta = (row.metadata as Record<string, unknown>) || {};
  const cameraName = (meta.camera_name as string) || "Unknown Camera";
  let eventType: RealEvent["eventType"] = "DETECTED";
  if (row.matched && row.person_id) eventType = "RECOGNIZED";
  else if (!row.matched) eventType = "UNKNOWN";

  const event: RealEvent = {
    id: row.id,
    timestamp: row.created_at,
    cameraId: row.camera_id,
    cameraName,
    eventType,
    personId: row.person_id,
    personName: row.persons?.display_name ?? null,
    personTags: row.persons?.tags ?? [],
    confidence: row.confidence,
    thumbnailUrl: photoUrl(row.thumbnail_url),
    thumbnailPath: storagePathOf(row.thumbnail_url, meta),
    matched: row.matched,
    metadata: meta,
    rescan: rescanOf(row),
  };
  if (typeof row.similarity === "number") event.similarity = row.similarity;
  return withRescan(event);
}

/**
 * An event that matched nobody, which a rescan found the person of, shows
 * that person (and keeps its own result as `original`). One that matched
 * someone keeps its match: a rescan that disagrees is shown beside it.
 */
export function withRescan(e: RealEvent): RealEvent {
  const r = e.rescan;
  if (!r?.personId || e.personId) return e;
  return {
    ...e,
    original: { personId: e.personId, eventType: e.eventType, confidence: e.confidence },
    eventType: "RECOGNIZED",
    personId: r.personId,
    personName: r.personName,
    personTags: r.personTags,
    confidence: r.confidence ?? 0,
  };
}

/**
 * Events with photo links that work now: a stored link expires (the webcam's
 * lasted ten minutes), so a new one is signed from the photo's path, for the
 * whole page in one request. As stored where that cannot be done.
 */
export async function withFreshPhotos(events: RealEvent[]): Promise<RealEvent[]> {
  const links = await Promise.all(events.map((e) => (e.thumbnailPath ? signPhotoPath(e.thumbnailPath) : null)));
  return events.map((e, i) => (links[i] ? { ...e, thumbnailUrl: links[i] } : e));
}

/** Map an offline API verification_log row to RealEvent */
export function mapOfflineRow(row: any): RealEvent {
  let meta: Record<string, unknown> = {};
  try {
    meta = typeof row.metadata === "string" ? JSON.parse(row.metadata) : (row.metadata || {});
  } catch { /* ignore */ }

  const cameraName = (meta.camera_name as string) || row.camera_id || "Unknown Camera";
  const matched = row.matched === 1 || row.matched === true;
  let eventType: RealEvent["eventType"] = "DETECTED";
  if (matched && row.person_id) eventType = "RECOGNIZED";
  else if (!matched) eventType = "UNKNOWN";

  // In offline mode, thumbnail_url is a relative path like /api/events/<id>/thumbnail
  // Prefix with API_BASE so the browser can fetch it
  let thumbnailUrl = row.thumbnail_url || row.thumbnail_path || null;
  if (thumbnailUrl && !thumbnailUrl.startsWith("http") && !thumbnailUrl.startsWith("data:")) {
    thumbnailUrl = `${API_BASE}${thumbnailUrl}`;
  }

  return {
    id: row.id,
    timestamp: row.created_at,
    cameraId: row.camera_id,
    cameraName,
    eventType,
    personId: row.person_id,
    personName: row.person_name ?? null,
    personTags: row.person_tags ?? [],
    confidence: row.confidence,
    thumbnailUrl,
    matched,
    metadata: meta,
    trackId: row.track_id ?? null,
    firstSeen: row.first_seen ?? null,
    lastSeen: row.last_seen ?? null,
    durationSeconds: row.duration_seconds ?? 0,
    frameCount: row.frame_count ?? 1,
    isStatic: !!row.is_static,
  };
}

/** The most events read at once from an offline server, which cannot read by date: the dates choose among them. */
const OFFLINE_DATED = 1000;

/** The company's events, newest first: all of them, or those of `bounds`. */
export function useEventHistory(bounds: DateBounds | null = null) {
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";
  const [events, setEvents] = useState<RealEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasMore, setHasMore] = useState(true);
  const [isLive, setIsLive] = useState(false);
  const offsetRef = useRef(0);
  // Only the latest read counts: one begun for other dates is dropped.
  const readRef = useRef(0);
  const after = bounds?.from ?? null;
  const before = bounds?.to ?? null;

  // ── Offline fetch ──
  const fetchEventsOffline = useCallback(async (reset = false) => {
    if (reset) {
      offsetRef.current = 0;
      setHasMore(true);
    }
    setLoading(true);
    const read = ++readRef.current;
    try {
      const limit = after ? OFFLINE_DATED : PAGE_SIZE;
      const res = await fetch(`${API_BASE}/api/verification-logs?tenant_id=default&limit=${limit}`);
      if (!res.ok) throw new Error("Failed to fetch offline events");
      const data = await res.json();
      if (read !== readRef.current) return;
      const mapped = (data || []).map(mapOfflineRow)
        .filter((e: RealEvent) => isWithin(e.timestamp, after && before ? { from: after, to: before } : null));
      if (reset) {
        setEvents(mapped);
      } else {
        setEvents((prev) => [...prev, ...mapped]);
      }
      offsetRef.current = mapped.length;
      setHasMore(!after && mapped.length === PAGE_SIZE);
    } catch (err) {
      console.error("[EventHistory] Offline fetch error:", err);
    }
    if (read === readRef.current) setLoading(false);
  }, [after, before]);

  // ── Supabase fetch (online) ──
  const fetchEventsOnline = useCallback(async (reset = false) => {
    if (!tenantId) return;
    if (reset) {
      offsetRef.current = 0;
      setHasMore(true);
    }
    setLoading(true);
    const read = ++readRef.current;
    const from = offsetRef.current;
    const to = from + PAGE_SIZE - 1;

    let query = supabase
      .from("verification_logs")
      .select(EVENT_HISTORY_SELECT)
      .eq("tenant_id", tenantId);
    if (after) query = query.gte("created_at", after);
    if (before) query = query.lt("created_at", before);
    const { data, error } = await query
      .order("created_at", { ascending: false })
      .range(from, to);
    if (read !== readRef.current) return;

    if (error) {
      console.error("[EventHistory] Fetch error:", error.message);
      setLoading(false);
      return;
    }

    const mapped = await withFreshPhotos((data || []).map(mapRow));
    if (read !== readRef.current) return;
    if (reset) {
      setEvents(mapped);
    } else {
      setEvents((prev) => [...prev, ...mapped]);
    }
    offsetRef.current = from + mapped.length;
    setHasMore(mapped.length === PAGE_SIZE);
    setLoading(false);
  }, [tenantId, after, before]);

  const fetchEvents = isOfflineMode ? fetchEventsOffline : fetchEventsOnline;

  // Load more (pagination)
  const loadMore = useCallback(() => {
    if (!loading && hasMore) fetchEvents(false);
  }, [loading, hasMore, fetchEvents]);

  // Initial load
  useEffect(() => {
    fetchEvents(true);
  }, [fetchEvents]);

  // Offline polling (no realtime subscription available)
  useEffect(() => {
    if (!isOfflineMode) return;
    const interval = setInterval(() => {
      fetchEventsOffline(true);
    }, 5000);
    setIsLive(true);
    return () => {
      clearInterval(interval);
      setIsLive(false);
    };
  }, [fetchEventsOffline]);

  // Realtime subscription (online only)
  const datesRef = useRef(bounds);
  datesRef.current = bounds;
  useEffect(() => {
    if (isOfflineMode || !tenantId) return;

    const channel = supabase
      .channel("event-history-realtime")
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "verification_logs",
          filter: `tenant_id=eq.${tenantId}`,
        },
        async (payload) => {
          if (!isWithin(payload.new.created_at ?? new Date().toISOString(), datesRef.current)) return;
          const { data } = await supabase
            .from("verification_logs")
            .select(EVENT_HISTORY_SELECT)
            .eq("id", payload.new.id)
            .single();

          if (data) {
            const [mapped] = await withFreshPhotos([mapRow(data)]);
            if (!isWithin(mapped.timestamp, datesRef.current)) return;
            setEvents((prev) => {
              if (prev.some((e) => e.id === mapped.id)) return prev;
              return [mapped, ...prev].slice(0, 500);
            });
          }
        }
      )
      .subscribe((status) => {
        setIsLive(status === "SUBSCRIBED");
      });

    return () => {
      supabase.removeChannel(channel);
      setIsLive(false);
    };
  }, [tenantId]);

  /** What a rescan found, shown on the events listed (its own results are kept as they were). */
  const applyRescan = useCallback((found: RescanFound[]) => {
    if (found.length) setEvents((prev) => applyRescanTo(prev, found));
  }, []);

  return { events, loading, hasMore, loadMore, isLive, refetch: () => fetchEvents(true), applyRescan, tenantId };
}

/** Events with what a rescan found for them (the others as they were). */
export function applyRescanTo(events: RealEvent[], found: RescanFound[], at = new Date().toISOString()): RealEvent[] {
  const byId = new Map(found.filter((f) => !f.error).map((f) => [f.id, f]));
  if (!byId.size) return events;
  return events.map((e) => {
    const f = byId.get(e.id);
    if (!f) return e;
    // A person found by an earlier rescan gives way to what this one found.
    const own: RealEvent = e.original ? { ...e, ...e.original, personName: null, personTags: [], original: null } : e;
    return withRescan({
      ...own,
      rescan: {
        personId: f.person?.id ?? null,
        personName: f.person?.display_name ?? null,
        personTags: f.person?.tags ?? [],
        confidence: f.confidence,
        at,
        missing: f.missing,
      },
    });
  });
}

/** One event's rescan, as gateway-api answers it (_shared/events.ts RescanResult). */
export interface RescanFound {
  id: string;
  before: string | null;
  person: { id: string; display_name: string; tags: string[] } | null;
  confidence: number | null;
  missing: "no_photo" | "no_face" | null;
  changed: boolean;
  error?: string;
}
