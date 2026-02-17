import { useState, useEffect, useCallback, useRef } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useTenant } from "@/contexts/TenantContext";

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
  matched: boolean;
  metadata: Record<string, unknown> | null;
}

const PAGE_SIZE = 50;

function mapRow(row: any): RealEvent {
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
    thumbnailUrl: row.thumbnail_url,
    matched: row.matched,
    metadata: meta,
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

  // Initial fetch
  const fetchEvents = useCallback(async (reset = false) => {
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
      .select("id, created_at, camera_id, confidence, matched, mode, thumbnail_url, metadata, person_id, persons(display_name, tags)")
      .eq("tenant_id", tenantId)
      .order("created_at", { ascending: false })
      .range(from, to);

    if (error) {
      console.error("[EventHistory] Fetch error:", error.message);
      setLoading(false);
      return;
    }

    const mapped = (data || []).map(mapRow);
    if (reset) {
      setEvents(mapped);
    } else {
      setEvents((prev) => [...prev, ...mapped]);
    }
    offsetRef.current = from + mapped.length;
    setHasMore(mapped.length === PAGE_SIZE);
    setLoading(false);
  }, [tenantId]);

  // Load more (pagination)
  const loadMore = useCallback(() => {
    if (!loading && hasMore) fetchEvents(false);
  }, [loading, hasMore, fetchEvents]);

  // Initial load
  useEffect(() => {
    fetchEvents(true);
  }, [fetchEvents]);

  // Realtime subscription
  useEffect(() => {
    if (!tenantId) return;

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
          // Fetch the full row with person join
          const { data } = await supabase
            .from("verification_logs")
            .select("id, created_at, camera_id, confidence, matched, mode, thumbnail_url, metadata, person_id, persons(display_name, tags)")
            .eq("id", payload.new.id)
            .single();

          if (data) {
            const mapped = mapRow(data);
            setEvents((prev) => {
              // Dedup by id
              if (prev.some((e) => e.id === mapped.id)) return prev;
              // Prepend and cap at 500 in memory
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
