/**
 * Recognition events of a time window, for the Live cameras timeline: each
 * open camera's events between `from` and `to`, newest last. While the
 * window follows the live time it is read again every few seconds.
 *
 * Events without a camera came from this console's webcam; they are counted
 * under "webcam", the id the webcam tile has.
 */
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useTenant } from "@/contexts/TenantContext";
import { isOfflineMode } from "@/lib/offlineMode";
import { EVENT_HISTORY_SELECT, mapRow, type RealEvent } from "@/hooks/useEventHistory";

/** The most events read for one window. */
export const TIMELINE_EVENT_LIMIT = 2000;
/** How often a live window is read again. */
const LIVE_REFRESH_MS = 10_000;

/** The tile an event belongs to: its camera, or the webcam. */
export function tileOf(e: Pick<RealEvent, "cameraId">): string {
  return e.cameraId ?? "webcam";
}

export function useTimelineEvents(from: number, to: number, live: boolean) {
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";
  const [events, setEvents] = useState<RealEvent[]>([]);
  const [loading, setLoading] = useState(false);
  // A live window moves every second: it is read by the minute, not each move.
  const fromKey = live ? Math.floor(from / 60_000) : from;
  const toKey = live ? Math.floor(to / 60_000) : to;

  useEffect(() => {
    if (isOfflineMode || !tenantId) {
      setEvents([]);
      return;
    }
    let stop = false;
    const read = async () => {
      setLoading(true);
      const until = live ? Date.now() + 60_000 : to;
      const { data, error } = await supabase
        .from("verification_logs")
        .select(EVENT_HISTORY_SELECT)
        .eq("tenant_id", tenantId)
        .gte("created_at", new Date(from).toISOString())
        .lt("created_at", new Date(until).toISOString())
        .order("created_at", { ascending: true })
        .limit(TIMELINE_EVENT_LIMIT);
      if (stop) return;
      setLoading(false);
      if (error) {
        console.error("[Timeline] events:", error.message);
        return;
      }
      setEvents((data || []).map(mapRow));
    };
    void read();
    const iv = live ? setInterval(read, LIVE_REFRESH_MS) : undefined;
    return () => {
      stop = true;
      if (iv) clearInterval(iv);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read by the minute while live
  }, [tenantId, fromKey, toKey, live]);

  return { events, loading };
}
