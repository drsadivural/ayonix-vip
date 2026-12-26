/** The Calendar's data: each day's counts for a month's page, and one day's records. */
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useTenant } from "@/contexts/TenantContext";
import { isOfflineMode } from "@/lib/offlineMode";
import { boundsOf, type DateBounds } from "@/lib/dateRange";
import { EVENT_SELECT, mapRow, withFreshPhotos, type RealEvent } from "@/hooks/useEventHistory";
import type { AlertRow } from "@/components/alerts/data";
import type { RunKind } from "@/lib/activityLog";

/** The most records of each kind listed for a day. */
export const DAY_LIMIT = 100;
const REFRESH_MS = 60_000;

export interface DayCounts {
  events: number;
  enrolled: number;
  processing: number;
  alerts: number;
}

export interface RunRow {
  id: string;
  kind: RunKind;
  file_name: string | null;
  faces: number | null;
  matched: number | null;
  details: Record<string, unknown>;
  created_at: string;
}

export interface EnrolledRow {
  id: string;
  display_name: string;
  tags: string[] | null;
  created_at: string;
}

export interface DayRecords {
  events: RealEvent[];
  enrolled: EnrolledRow[];
  runs: RunRow[];
  alerts: AlertRow[];
}

type Answer = PromiseLike<{ data: unknown; error: { message: string } | null }>;
interface Rows {
  eq(c: string, v: string): Rows;
  gte(c: string, v: string): Rows;
  lt(c: string, v: string): Rows;
  order(c: string, o: { ascending: boolean }): Rows;
  limit(n: number): Answer;
}
// The table and the function are newer than the generated database types.
const db = supabase as unknown as {
  rpc(fn: string, args: Record<string, unknown>): Answer;
  from(table: string): { select(columns: string): Rows };
};

const useTenantId = () => useTenant().currentTenant?.id ?? "";

export function useActivityDays(bounds: DateBounds) {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: ["calendar", "days", tenantId, bounds.from, bounds.to],
    queryFn: async () => {
      const { data, error } = await db.rpc("activity_days", {
        p_tenant: tenantId, p_from: bounds.from, p_to: bounds.to,
        p_tz: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
      });
      if (error) throw new Error(error.message);
      const out: Record<string, DayCounts> = {};
      for (const r of (data ?? []) as Record<string, string | number>[]) {
        const n = (k: string) => Number(r[k]) || 0;
        out[String(r.day)] = {
          events: n("matches") + n("unknown"),
          enrolled: n("enrolled"),
          processing: n("videos") + n("images") + n("searches") + n("batches"),
          alerts: n("alerts"),
        };
      }
      return out;
    },
    enabled: !isOfflineMode && !!tenantId,
    refetchInterval: REFRESH_MS,
  });
}

export function useDayRecords(day: string) {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: ["calendar", "day", tenantId, day],
    queryFn: async (): Promise<DayRecords> => {
      const { from, to } = boundsOf({ from: day, to: day })!;
      const read = async (table: string, columns: string) => {
        const { data, error } = await db.from(table).select(columns)
          .eq("tenant_id", tenantId).gte("created_at", from).lt("created_at", to)
          .order("created_at", { ascending: false }).limit(DAY_LIMIT);
        if (error) throw new Error(error.message);
        return (data ?? []) as unknown[];
      };
      const [events, enrolled, runs, alerts] = await Promise.all([
        read("verification_logs", EVENT_SELECT).then((rows) => withFreshPhotos(rows.map(mapRow))),
        read("persons", "id, display_name, tags, created_at"),
        read("processing_runs", "id, kind, file_name, faces, matched, details, created_at"),
        read("alerts", "*"),
      ]);
      return { events, enrolled: enrolled as EnrolledRow[], runs: runs as RunRow[], alerts: alerts as AlertRow[] };
    },
    enabled: !isOfflineMode && !!tenantId,
    refetchInterval: REFRESH_MS,
  });
}
