/**
 * The dashboard's live activity: the company's latest recognition events,
 * newest first, each with its face photo (a link signed now: stored links
 * expire) and who it was. New events arrive as they are recorded (realtime);
 * the list is also read again every 30 seconds, in case realtime is down.
 * Offline, the inference server's events are read every 5 seconds.
 *
 * With `matchedOnly`, only matches (a person recognised): the latest ones are
 * asked for, so the list is full even when most events are unknown faces.
 */
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useTenant } from "@/contexts/TenantContext";
import { API_BASE, isOfflineMode } from "@/lib/offlineMode";
import { EVENT_SELECT, mapOfflineRow, mapRow, withFreshPhotos, type RealEvent } from "@/hooks/useEventHistory";

export const LIVE_ACTIVITY_SIZE = 20;
export const LIVE_ACTIVITY_REFRESH_MS = 30_000;
const OFFLINE_REFRESH_MS = 5_000;

/** Both lists as one: each event once (the newer copy), newest first, at most `limit`. */
export function mergeEvents(newer: RealEvent[], older: RealEvent[], limit: number): RealEvent[] {
  const seen = new Set<string>();
  const out: RealEvent[] = [];
  for (const e of [...newer, ...older]) {
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    out.push(e);
  }
  out.sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
  return out.slice(0, limit);
}

/** Whether an event is a match: a person was recognised. */
export function isMatch(e: Pick<RealEvent, "matched" | "personId">): boolean {
  return e.matched && !!e.personId;
}

export function useLiveActivity(
  limit = LIVE_ACTIVITY_SIZE,
  { matchedOnly = false }: { matchedOnly?: boolean } = {},
): { events: RealEvent[]; loading: boolean; live: boolean } {
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";
  const [events, setEvents] = useState<RealEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [live, setLive] = useState(false);

  useEffect(() => {
    setEvents([]);
    if (!isOfflineMode && !tenantId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    let current = true;

    const read = async () => {
      try {
        let rows: RealEvent[];
        if (isOfflineMode) {
          // The offline API cannot filter: more are read, the matches kept.
          const res = await fetch(`${API_BASE}/api/verification-logs?tenant_id=default&limit=${matchedOnly ? limit * 5 : limit}`);
          if (!res.ok) return;
          rows = ((await res.json()) || []).map(mapOfflineRow);
          if (matchedOnly) rows = rows.filter(isMatch).slice(0, limit);
        } else {
          let q = supabase.from("verification_logs").select(EVENT_SELECT).eq("tenant_id", tenantId);
          if (matchedOnly) q = q.eq("matched", true).not("person_id", "is", null);
          const { data, error } = await q.order("created_at", { ascending: false }).limit(limit);
          if (error) return;
          rows = await withFreshPhotos((data ?? []).map(mapRow));
        }
        // The rows read are what is there now; an event that came in while
        // they were read (realtime, newer than all of them) stays.
        const newest = rows.length ? Date.parse(rows[0].timestamp) : -Infinity;
        if (current) setEvents((prev) => mergeEvents(rows, prev.filter((e) => Date.parse(e.timestamp) > newest), limit));
      } catch {
        // Not reachable just now: the next read tries again.
      } finally {
        if (current) setLoading(false);
      }
    };

    void read();
    const timer = setInterval(() => void read(), isOfflineMode ? OFFLINE_REFRESH_MS : LIVE_ACTIVITY_REFRESH_MS);

    if (isOfflineMode) {
      return () => {
        current = false;
        clearInterval(timer);
      };
    }

    const channel = supabase
      .channel(`dashboard-live-activity-${tenantId}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "verification_logs", filter: `tenant_id=eq.${tenantId}` },
        async (payload) => {
          const id = (payload.new as { id?: string } | null)?.id;
          if (!id) return;
          const { data } = await supabase.from("verification_logs").select(EVENT_SELECT).eq("id", id).maybeSingle();
          if (!data || !current) return;
          if (matchedOnly && !isMatch(mapRow(data))) return;
          const [event] = await withFreshPhotos([mapRow(data)]);
          if (current) setEvents((prev) => mergeEvents([event], prev, limit));
        },
      )
      .subscribe((status) => {
        if (current) setLive(status === "SUBSCRIBED");
      });

    return () => {
      current = false;
      clearInterval(timer);
      setLive(false);
      void supabase.removeChannel(channel);
    };
  }, [tenantId, limit, matchedOnly]);

  return { events, loading, live };
}
