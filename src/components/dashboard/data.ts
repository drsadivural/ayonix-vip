/**
 * The dashboard's figures and the places they can be narrowed to.
 * security_overview (supabase/migrations/20270103100000_overview_investigation.sql)
 * counts everything in the database for the place and period asked for; the
 * sites, buildings, floors and camera groups are plain tables
 * (20261229100000_enterprise_foundation.sql).
 */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useTenant } from "@/contexts/TenantContext";
import { hasPlace, periodBounds, type DashboardFilters, type SeriesPoint } from "./present";

export interface Overview {
  since: string;
  until: string;
  bucket: "hour" | "day";
  cameras: { total: number; online: number; offline: number; other: number };
  devices: { total: number; online: number; offline: number };
  events: { total: number; matched: number; unknown: number; people: number };
  watchlist: { potential: number; pending: number; confirmed: number; rejected: number; inconclusive: number };
  alerts: { open: number; under_review: number; critical_open: number; raised: number; resolved: number };
  /** Null when this person may not see incidents. */
  incidents: { open: number; escalated: number; unassigned: number; opened: number } | null;
  enrollment: { people: number; watchlist: number };
  series: SeriesPoint[];
  top_cameras: { camera_id: string; name: string; events: number; matched: number }[];
  license: { edition: string | null; state: string | null; expires_at: string | null };
}

export interface Place {
  id: string;
  name: string;
}
export interface Places {
  sites: Place[];
  buildings: (Place & { site_id: string })[];
  floors: (Place & { building_id: string; level: number })[];
  groups: Place[];
}

// These functions and tables are newer than the generated database types.
type Answer = PromiseLike<{ data: unknown; error: { message: string } | null }>;
interface Filter extends Answer {
  eq(column: string, value: string): Filter;
  order(column: string, opts?: { ascending: boolean }): Filter;
}
interface Untyped {
  rpc(fn: string, args: Record<string, unknown>): Answer;
  from(table: string): { select(columns: string): Filter };
}
const db = supabase as unknown as Untyped;

async function rows<T>(q: Answer): Promise<T[]> {
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data ?? []) as T[];
}

function useTenantId(): string {
  const { currentTenant } = useTenant();
  return currentTenant?.id ?? "";
}

/** The arguments security_overview is called with for these filters, now. */
export function overviewArgs(tenantId: string, f: DashboardFilters, now: Date = new Date()): Record<string, unknown> {
  const { since, until } = periodBounds(f, now);
  return {
    p_tenant: tenantId,
    p_since: since,
    p_until: until,
    p_site: f.site,
    p_building: f.building,
    p_floor: f.floor,
    p_group: f.group,
  };
}

/**
 * Every figure the dashboard shows, in one call. While another place or
 * period is being read the last answer is kept (the page dims it), and an
 * answer that is not an overview is an error: nothing is shown as zero
 * unless the database said zero. The page asks again every minute and when
 * new activity arrives.
 */
export function useOverview(filters: DashboardFilters) {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: ["dashboard", "overview", tenantId, filters],
    queryFn: async () => {
      const { data, error } = await db.rpc("security_overview", overviewArgs(tenantId, filters));
      if (error) throw new Error(error.message);
      const o = data as Overview | null;
      if (!o || typeof o !== "object" || !o.cameras || !o.events || !Array.isArray(o.series)) {
        throw new Error("The server did not answer with the dashboard figures.");
      }
      return o;
    },
    enabled: !!tenantId,
    placeholderData: keepPreviousData,
    // The page reads it again every minute and as events arrive (useRefreshSignal).
    retry: 1,
  });
}

/** The places and groups the filters offer. Row-level security leaves out what this person may not see. */
export function usePlaces() {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: ["dashboard", "places", tenantId],
    queryFn: async (): Promise<Places> => {
      const list = <T,>(table: string, columns: string, by = "name") =>
        rows<T>(db.from(table).select(columns).eq("tenant_id", tenantId).order(by));
      const [sites, buildings, floors, groups] = await Promise.all([
        list<Places["sites"][number]>("sites", "id,name"),
        list<Places["buildings"][number]>("buildings", "id,name,site_id"),
        list<Places["floors"][number]>("floors", "id,name,building_id,level", "level"),
        list<Places["groups"][number]>("camera_groups", "id,name"),
      ]);
      return { sites, buildings, floors, groups };
    },
    enabled: !!tenantId,
    staleTime: 5 * 60_000,
  });
}

/**
 * The cameras of the chosen place, for the chart's tooltip to show that
 * place's faces only. Null when no place is chosen (every camera) or while
 * it is not known yet.
 */
export function useScopeCameras(filters: DashboardFilters): string[] | null {
  const tenantId = useTenantId();
  const { site, building, floor, group } = filters;
  const narrowed = hasPlace(filters);
  const { data } = useQuery({
    queryKey: ["dashboard", "scope-cameras", tenantId, site, building, floor, group],
    queryFn: async () => {
      let q = db.from("cameras").select("id").eq("tenant_id", tenantId);
      if (site) q = q.eq("site_id", site);
      if (building) q = q.eq("building_id", building);
      if (floor) q = q.eq("floor_id", floor);
      const cameras = (await rows<{ id: string }>(q)).map((c) => c.id);
      if (!group) return cameras;
      const members = await rows<{ camera_id: string }>(db.from("camera_group_members").select("camera_id").eq("group_id", group));
      const inGroup = new Set(members.map((m) => m.camera_id));
      return cameras.filter((c) => inGroup.has(c));
    },
    enabled: !!tenantId && narrowed,
    staleTime: 5 * 60_000,
  });
  return narrowed ? data ?? null : null;
}
