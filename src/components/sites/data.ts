/**
 * Sites, buildings, floors, their plans, where cameras are, camera groups and
 * who is limited to which sites, from the database
 * (supabase/migrations/20261229100000_enterprise_foundation.sql). Plain tables
 * under row-level security: the server decides who may read and write what.
 * No live channel is needed: the lists refresh on a timer and after a change.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { diffIds, planObjectPath, svgSize } from "./present";

export interface SiteRow {
  id: string;
  tenant_id: string;
  name: string;
  code: string | null;
  address: string | null;
  timezone: string | null;
  geo_lat: number | null;
  geo_lng: number | null;
}
export interface BuildingRow {
  id: string;
  tenant_id: string;
  site_id: string;
  name: string;
}
export interface FloorRow {
  id: string;
  tenant_id: string;
  building_id: string;
  name: string;
  level: number;
  plan_path: string | null;
  plan_width: number | null;
  plan_height: number | null;
}
/** A camera, as far as this page is concerned: what it is called, how it is, and where it is. */
export interface MapCamera {
  id: string;
  name: string;
  status: string | null;
  site_id: string | null;
  building_id: string | null;
  floor_id: string | null;
  map_x: number | null;
  map_y: number | null;
  map_heading: number | null;
  map_fov: number | null;
  map_range: number | null;
  geo_lat: number | null;
  geo_lng: number | null;
}
export interface GroupRow {
  id: string;
  tenant_id: string;
  name: string;
  description: string | null;
  camera_ids: string[];
}
export interface PersonRow {
  id: string;
  full_name: string | null;
  email: string | null;
}
export interface SiteAccessRow {
  user_id: string;
  site_id: string;
}
/** Which cameras have something open against them. */
export interface Indicators {
  alerts: Record<string, number>;
  incidents: Record<string, number>;
}

/** An error as the server worded it, with its code (PT402 licence, 42501 not allowed, 23505 already exists, …). */
export class ServerError extends Error {
  code: string | null;
  constructor(message: string, code?: string | null) {
    super(message);
    this.name = "ServerError";
    this.code = code ?? null;
  }
}

// These tables and columns are newer than the generated database types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

type Answer<T> = { data: T | null; error: { message: string; code?: string } | null };

async function must<T>(query: PromiseLike<Answer<T>>): Promise<T> {
  const { data, error } = await query;
  if (error) throw new ServerError(error.message, error.code);
  return data as T;
}

function useTenantId(): string {
  const { user } = useAuth();
  return user?.tenantId ?? "";
}

const CAMERA_COLUMNS = "id, name, status, site_id, building_id, floor_id, map_x, map_y, map_heading, map_fov, map_range, geo_lat, geo_lng";
const REFRESH_MS = 30_000;

// ── Reading ──────────────────────────────────────────────────────────────────

export interface Structure {
  sites: SiteRow[];
  buildings: BuildingRow[];
  floors: FloorRow[];
}

export function useStructure() {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: ["sites", "structure", tenantId],
    queryFn: async (): Promise<Structure> => {
      const [sites, buildings, floors] = await Promise.all([
        must<SiteRow[]>(db.from("sites").select("id, tenant_id, name, code, address, timezone, geo_lat, geo_lng").eq("tenant_id", tenantId).order("name")),
        must<BuildingRow[]>(db.from("buildings").select("id, tenant_id, site_id, name").eq("tenant_id", tenantId).order("name")),
        must<FloorRow[]>(db.from("floors").select("id, tenant_id, building_id, name, level, plan_path, plan_width, plan_height").eq("tenant_id", tenantId).order("level")),
      ]);
      return { sites: sites ?? [], buildings: buildings ?? [], floors: floors ?? [] };
    },
    enabled: !!tenantId,
    refetchInterval: 5 * 60_000,
  });
}

/** The company's cameras with where they are; refreshed so a status change shows on the plan. */
export function useMapCameras() {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: ["sites", "cameras", tenantId],
    queryFn: async () => (await must<MapCamera[]>(db.from("cameras").select(CAMERA_COLUMNS).eq("tenant_id", tenantId).order("name"))) ?? [],
    enabled: !!tenantId,
    refetchInterval: REFRESH_MS,
  });
}

const tally = (rows: { camera_id: string | null }[] | null): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const r of rows ?? []) if (r.camera_id) out[r.camera_id] = (out[r.camera_id] ?? 0) + 1;
  return out;
};

/** Open alerts and (for who may see them) open incidents, by camera; refreshed every half minute. */
export function useIndicators(withIncidents: boolean) {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: ["sites", "indicators", tenantId, withIncidents],
    queryFn: async (): Promise<Indicators> => {
      const alerts = must<{ camera_id: string | null }[]>(
        db.from("alerts").select("camera_id").eq("tenant_id", tenantId).neq("status", "resolved").not("camera_id", "is", null),
      );
      const incidents = withIncidents
        ? must<{ camera_id: string | null }[]>(
            db.from("incidents").select("camera_id").eq("tenant_id", tenantId).not("status", "in", "(resolved,closed,false_positive)").not("camera_id", "is", null),
          ).catch(() => [])
        : Promise.resolve([]);
      const [a, i] = await Promise.all([alerts, incidents]);
      return { alerts: tally(a), incidents: tally(i) };
    },
    enabled: !!tenantId,
    refetchInterval: REFRESH_MS,
  });
}

/** A link to a floor's plan that works for an hour; asked for again before it runs out. */
export function usePlanUrl(path: string | null | undefined) {
  return useQuery({
    queryKey: ["site-plan-url", path],
    queryFn: async () => {
      const { data, error } = await supabase.storage.from("floor-plans").createSignedUrl(path!, 3600);
      if (error) throw new ServerError(error.message);
      return data.signedUrl;
    },
    enabled: !!path,
    staleTime: 45 * 60_000,
    refetchInterval: 45 * 60_000,
  });
}

export function useGroups() {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: ["sites", "groups", tenantId],
    queryFn: async (): Promise<GroupRow[]> => {
      const [groups, members] = await Promise.all([
        must<Omit<GroupRow, "camera_ids">[]>(db.from("camera_groups").select("id, tenant_id, name, description").eq("tenant_id", tenantId).order("name")),
        must<{ group_id: string; camera_id: string }[]>(db.from("camera_group_members").select("group_id, camera_id").eq("tenant_id", tenantId)),
      ]);
      return (groups ?? []).map((g) => ({ ...g, camera_ids: (members ?? []).filter((m) => m.group_id === g.id).map((m) => m.camera_id) }));
    },
    enabled: !!tenantId,
  });
}

/** The company's people and the sites each is limited to (nobody listed for a person: all sites). */
export function useSiteAccess(enabled: boolean) {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: ["sites", "access", tenantId],
    queryFn: async (): Promise<{ people: PersonRow[]; access: SiteAccessRow[] }> => {
      const [people, access] = await Promise.all([
        must<PersonRow[]>(db.from("profiles").select("id, full_name, email").eq("tenant_id", tenantId).order("full_name")),
        must<SiteAccessRow[]>(db.from("user_site_access").select("user_id, site_id").eq("tenant_id", tenantId)),
      ]);
      return { people: people ?? [], access: access ?? [] };
    },
    enabled: enabled && !!tenantId,
  });
}

// ── Writing ──────────────────────────────────────────────────────────────────

function useRefresh() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: ["sites"] });
}

export type SiteInput = Pick<SiteRow, "name" | "code" | "address" | "timezone" | "geo_lat" | "geo_lng">;
export type Level = "site" | "building" | "floor";
const TABLE: Record<Level, string> = { site: "sites", building: "buildings", floor: "floors" };

/** Create or change a site. More sites than the licence allows are refused by the server (PT402), in its own words. */
export function useSaveSite() {
  const tenantId = useTenantId();
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (v: { id?: string; input: SiteInput }) =>
      must<SiteRow>(
        v.id
          ? db.from("sites").update({ ...v.input, updated_at: new Date().toISOString() }).eq("id", v.id).select("id").single()
          : db.from("sites").insert({ tenant_id: tenantId, ...v.input }).select("id").single(),
      ),
    onSuccess: refresh,
  });
}

export function useSaveBuilding() {
  const tenantId = useTenantId();
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (v: { id?: string; siteId: string; name: string }) =>
      must<BuildingRow>(
        v.id
          ? db.from("buildings").update({ name: v.name, updated_at: new Date().toISOString() }).eq("id", v.id).select("id").single()
          : db.from("buildings").insert({ tenant_id: tenantId, site_id: v.siteId, name: v.name }).select("id").single(),
      ),
    onSuccess: refresh,
  });
}

export function useSaveFloor() {
  const tenantId = useTenantId();
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (v: { id?: string; buildingId: string; name: string; level: number }) =>
      must<FloorRow>(
        v.id
          ? db.from("floors").update({ name: v.name, level: v.level, updated_at: new Date().toISOString() }).eq("id", v.id).select("id").single()
          : db.from("floors").insert({ tenant_id: tenantId, building_id: v.buildingId, name: v.name, level: v.level }).select("id").single(),
      ),
    onSuccess: refresh,
  });
}

/**
 * Delete a site, building or floor (what is inside goes with it; cameras stay
 * and become unplaced). Cameras on the floors that go are taken off them
 * first: left to the database, deleting a building or site with a camera on
 * one of its floors is refused ("that floor belongs to another company"),
 * because the camera still names a floor that is already gone when its
 * building is cleared.
 */
export function useDeleteNode() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: async (v: { level: Level; id: string; planPaths: string[]; cameraIds: string[] }) => {
      if (v.cameraIds.length && v.level !== "floor") {
        const patch = v.level === "site" ? { floor_id: null, building_id: null } : { floor_id: null };
        await must(db.from("cameras").update(patch).in("id", v.cameraIds).select("id"));
      }
      const rows = await must<{ id: string }[]>(db.from(TABLE[v.level]).delete().eq("id", v.id).select("id"));
      // Nothing deleted and no error: row-level security kept the row.
      if (!rows?.length) throw new ServerError("not allowed", "42501");
      if (v.planPaths.length) await supabase.storage.from("floor-plans").remove(v.planPaths).catch(() => undefined);
    },
    onSettled: refresh,
  });
}

export type CameraPatch = Partial<Pick<MapCamera, "site_id" | "building_id" | "floor_id" | "map_x" | "map_y" | "map_heading" | "map_fov" | "map_range" | "geo_lat" | "geo_lng">>;

/** Save where one camera is and what it sees, to its own row. Shown at once; put back if the server refuses. */
export function useSaveCamera() {
  const tenantId = useTenantId();
  const queryClient = useQueryClient();
  const key = ["sites", "cameras", tenantId];
  return useMutation({
    mutationFn: async (v: { id: string; patch: CameraPatch }) => {
      const rows = await must<MapCamera[]>(db.from("cameras").update(v.patch).eq("id", v.id).select(CAMERA_COLUMNS));
      if (!rows?.length) throw new ServerError("not allowed", "42501");
      return rows[0];
    },
    onMutate: async (v) => {
      await queryClient.cancelQueries({ queryKey: key });
      const before = queryClient.getQueryData<MapCamera[]>(key);
      queryClient.setQueryData<MapCamera[]>(key, (list) => (list ?? []).map((c) => (c.id === v.id ? { ...c, ...v.patch } : c)));
      return { before };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.before) queryClient.setQueryData(key, ctx.before);
    },
    onSuccess: (row) => {
      // The server fills in the building and site of a floor, and clears the plan position off a floor.
      queryClient.setQueryData<MapCamera[]>(key, (list) => (list ?? []).map((c) => (c.id === row.id ? row : c)));
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: key }),
  });
}

/** The picture's size in pixels, as the browser reads it (an SVG that states none: from its own text). */
export async function imageSize(file: File): Promise<{ width: number; height: number }> {
  const url = URL.createObjectURL(file);
  try {
    const size = await new Promise<{ width: number; height: number }>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
      img.onerror = () => reject(new Error("unreadable"));
      img.src = url;
    });
    if (file.type === "image/svg+xml") {
      const stated = svgSize(await file.text());
      if (stated) return stated;
    }
    if (size.width > 0 && size.height > 0) return size;
    return { width: 1000, height: 750 };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Put a plan image in the floor-plans bucket and record it on the floor; the image it replaces is removed. */
export function useUploadPlan() {
  const tenantId = useTenantId();
  const refresh = useRefresh();
  return useMutation({
    mutationFn: async (v: { floor: FloorRow; file: File }) => {
      const size = await imageSize(v.file);
      const path = planObjectPath(tenantId, v.floor.id, v.file.type);
      const up = await supabase.storage.from("floor-plans").upload(path, v.file, { contentType: v.file.type, upsert: false });
      if (up.error) throw new ServerError(up.error.message);
      try {
        const rows = await must<{ id: string }[]>(
          db.from("floors").update({ plan_path: path, plan_width: size.width, plan_height: size.height, updated_at: new Date().toISOString() }).eq("id", v.floor.id).select("id"),
        );
        if (!rows?.length) throw new ServerError("not allowed", "42501");
      } catch (e) {
        await supabase.storage.from("floor-plans").remove([path]).catch(() => undefined);
        throw e;
      }
      if (v.floor.plan_path && v.floor.plan_path !== path) {
        await supabase.storage.from("floor-plans").remove([v.floor.plan_path]).catch(() => undefined);
      }
    },
    onSuccess: refresh,
  });
}

/** Take a floor's plan away. Cameras keep their places, for the next plan. */
export function useRemovePlan() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: async (floor: FloorRow) => {
      const rows = await must<{ id: string }[]>(
        db.from("floors").update({ plan_path: null, plan_width: null, plan_height: null, updated_at: new Date().toISOString() }).eq("id", floor.id).select("id"),
      );
      if (!rows?.length) throw new ServerError("not allowed", "42501");
      if (floor.plan_path) await supabase.storage.from("floor-plans").remove([floor.plan_path]).catch(() => undefined);
    },
    onSuccess: refresh,
  });
}

export function useSaveGroup() {
  const tenantId = useTenantId();
  const refresh = useRefresh();
  return useMutation({
    mutationFn: async (v: { id?: string; name: string; description: string | null; cameraIds: string[]; before: string[] }) => {
      const group = await must<{ id: string }>(
        v.id
          ? db.from("camera_groups").update({ name: v.name, description: v.description, updated_at: new Date().toISOString() }).eq("id", v.id).select("id").single()
          : db.from("camera_groups").insert({ tenant_id: tenantId, name: v.name, description: v.description }).select("id").single(),
      );
      const { add, remove } = diffIds(v.before, v.cameraIds);
      if (remove.length) await must(db.from("camera_group_members").delete().eq("group_id", group.id).in("camera_id", remove));
      if (add.length) await must(db.from("camera_group_members").insert(add.map((camera_id) => ({ group_id: group.id, camera_id, tenant_id: tenantId }))));
    },
    onSettled: refresh,
  });
}

export function useDeleteGroup() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: async (id: string) => {
      const rows = await must<{ id: string }[]>(db.from("camera_groups").delete().eq("id", id).select("id"));
      if (!rows?.length) throw new ServerError("not allowed", "42501");
    },
    onSuccess: refresh,
  });
}

/** Limit a person to these sites; none means every site. */
export function useSaveSiteAccess() {
  const tenantId = useTenantId();
  const { user } = useAuth();
  const refresh = useRefresh();
  return useMutation({
    mutationFn: async (v: { userId: string; siteIds: string[]; before: string[] }) => {
      const { add, remove } = diffIds(v.before, v.siteIds);
      if (add.length) {
        await must(db.from("user_site_access").insert(add.map((site_id) => ({ user_id: v.userId, site_id, tenant_id: tenantId, granted_by: user?.id ?? null }))));
      }
      if (remove.length) await must(db.from("user_site_access").delete().eq("user_id", v.userId).in("site_id", remove));
    },
    onSettled: refresh,
  });
}
