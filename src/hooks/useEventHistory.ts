import { useState, useEffect, useCallback, useRef } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useTenant } from "@/contexts/TenantContext";
import { isOfflineMode, API_BASE } from "@/lib/offlineMode";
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
  // Tracking fields
  trackId?: string | null;
  firstSeen?: string | null;
  lastSeen?: string | null;
  durationSeconds?: number;
  frameCount?: number;
  isStatic?: boolean;
}

const PAGE_SIZE = 50;

/** What an event row is read with: the person's name and tags too. */
export const EVENT_SELECT =
  "id, created_at, camera_id, confidence, matched, mode, thumbnail_url, metadata, person_id, persons(display_name, tags)";

export function mapRow(row: any): RealEvent {
  const meta = (row.metadata as Record<string, unknown>) || {};
  const cameraName = (meta.camera_name as string) || "Unknown Camera";
  let eventType: RealEvent["eventType"] = "DETECTED";
  if (row.matched && row.person_id) eventType = "RECOGNIZED";
  else if (!row.matched) eventType = "UNKNOWN";

  return {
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

export function useEventHistory() {
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";
  const [events, setEvents] = useState<RealEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasMore, setHasMore] = useState(true);
  const [isLive, setIsLive] = useState(false);
  const offsetRef = useRef(0);

  // ── Offline fetch ──
  const fetchEventsOffline = useCallback(async (reset = false) => {
    if (reset) {
      offsetRef.current = 0;
      setHasMore(true);
    }
    setLoading(true);
    try {
      const limit = PAGE_SIZE;
      const res = await fetch(`${API_BASE}/api/verification-logs?tenant_id=default&limit=${limit}`);
      if (!res.ok) throw new Error("Failed to fetch offline events");
      const data = await res.json();
      const mapped = (data || []).map(mapOfflineRow);
      if (reset) {
        setEvents(mapped);
      } else {
        setEvents((prev) => [...prev, ...mapped]);
      }
      offsetRef.current = mapped.length;
      setHasMore(mapped.length === PAGE_SIZE);
    } catch (err) {
      console.error("[EventHistory] Offline fetch error:", err);
    }
    setLoading(false);
  }, []);

  // ── Supabase fetch (online) ──
  const fetchEventsOnline = useCallback(async (reset = false) => {
    if (!tenantId) return;
    if (reset) {
      offsetRef.current = 0;
      setHasMore(true);
    }
    setLoading(true);
    const from = offsetRef.current;
    const to = from + PAGE_SIZE - 1;

    const { data, error } = await supabase
      .from("verification_logs")
      .select(EVENT_SELECT)
      .eq("tenant_id", tenantId)
      .order("created_at", { ascending: false })
      .range(from, to);

    if (error) {
      console.error("[EventHistory] Fetch error:", error.message);
      setLoading(false);
      return;
    }

    const mapped = await withFreshPhotos((data || []).map(mapRow));
    if (reset) {
      setEvents(mapped);
    } else {
      setEvents((prev) => [...prev, ...mapped]);
    }
    offsetRef.current = from + mapped.length;
    setHasMore(mapped.length === PAGE_SIZE);
    setLoading(false);
  }, [tenantId]);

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
          const { data } = await supabase
            .from("verification_logs")
            .select(EVENT_SELECT)
            .eq("id", payload.new.id)
            .single();

          if (data) {
            const [mapped] = await withFreshPhotos([mapRow(data)]);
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

  return { events, loading, hasMore, loadMore, isLive, refetch: () => fetchEvents(true) };
}
