/**
 * What the live view reads and writes beyond the cameras themselves: saved
 * layouts (supabase/migrations/20270106100000_live_layouts.sql), the sites
 * and camera groups to filter by, and whether anybody is enrolled.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import type { GridPreset } from "@/types/verification";
import { cleanTiles, GRID_SHAPES, type Tiles } from "@/lib/liveLayout";

// These tables and functions are newer than the generated database types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

export class LiveServerError extends Error {
  constructor(message: string, public code?: string) { super(message); }
}
type Answer<T> = { data: T | null; error: { message: string; code?: string } | null };
async function must<T>(query: PromiseLike<Answer<T>>): Promise<T> {
  const { data, error } = await query;
  if (error) throw new LiveServerError(error.message, error.code);
  return data as T;
}

function useTenantId(): string {
  const { user } = useAuth();
  return user?.tenantId ?? "";
}

export interface SavedLayout {
  id: string;
  name: string;
  layout: GridPreset;
  tiles: Tiles;
  shared: boolean;
  mine: boolean;
  owner: string;
  updated_at: string;
}

/** A row from the server made safe to use: an unknown grid is dropped. */
export function toSavedLayout(row: Record<string, unknown>): SavedLayout | null {
  const layout = String(row.layout ?? "");
  if (typeof row.id !== "string" || !(layout in GRID_SHAPES)) return null;
  return {
    id: row.id,
    name: String(row.name ?? ""),
    layout: layout as GridPreset,
    tiles: cleanTiles(row.tiles, GRID_SHAPES[layout as GridPreset].places),
    shared: row.shared === true,
    mine: row.mine === true,
    owner: String(row.owner ?? ""),
    updated_at: String(row.updated_at ?? ""),
  };
}

const layoutsKey = (tenantId: string) => ["live", "layouts", tenantId];

export function useSavedLayouts(enabled = true) {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: layoutsKey(tenantId),
    queryFn: async (): Promise<SavedLayout[]> => {
      const rows = await must<Record<string, unknown>[]>(db.rpc("live_layout_list", { p_tenant: tenantId }));
      return (rows ?? []).map(toSavedLayout).filter((l): l is SavedLayout => l !== null);
    },
    enabled: enabled && !!tenantId,
    staleTime: 30_000,
  });
}

export interface LayoutInput { id?: string | null; name: string; layout: GridPreset; tiles: Tiles; shared: boolean }

export function useSaveLayout() {
  const tenantId = useTenantId();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: LayoutInput) =>
      must<string>(db.rpc("live_layout_save", {
        p_tenant: tenantId, p_id: input.id ?? null, p_name: input.name, p_layout: input.layout, p_tiles: input.tiles, p_shared: input.shared,
      })),
    onSuccess: () => qc.invalidateQueries({ queryKey: layoutsKey(tenantId) }),
  });
}

export function useDeleteLayout() {
  const tenantId = useTenantId();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => must<null>(db.rpc("live_layout_delete", { p_id: id })),
    onSuccess: () => qc.invalidateQueries({ queryKey: layoutsKey(tenantId) }),
  });
}

export interface LivePlaces {
  sites: Array<{ id: string; name: string }>;
  groups: Array<{ id: string; name: string; cameraIds: string[] }>;
}

/** The sites and camera groups, to filter the camera list by. Empty when there are none or they cannot be read. */
export function useLivePlaces(enabled = true) {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: ["live", "places", tenantId],
    queryFn: async (): Promise<LivePlaces> => {
      const [sites, groups, members] = await Promise.all([
        must<LivePlaces["sites"]>(db.from("sites").select("id, name").eq("tenant_id", tenantId).order("name")),
        must<Array<{ id: string; name: string }>>(db.from("camera_groups").select("id, name").eq("tenant_id", tenantId).order("name")),
        must<Array<{ group_id: string; camera_id: string }>>(db.from("camera_group_members").select("group_id, camera_id").eq("tenant_id", tenantId)),
      ]);
      return {
        sites: sites ?? [],
        groups: (groups ?? []).map((g) => ({ ...g, cameraIds: (members ?? []).filter((m) => m.group_id === g.id).map((m) => m.camera_id) })),
      };
    },
    enabled: enabled && !!tenantId,
    staleTime: 60_000,
    retry: false,
  });
}

/** How many people are enrolled, or null while that is not known. */
export function useEnrolledCount(): number | null {
  const tenantId = useTenantId();
  const { data } = useQuery({
    queryKey: ["live", "enrolled", tenantId],
    queryFn: async (): Promise<number | null> => {
      const { count, error } = await db.from("persons").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId);
      return error || typeof count !== "number" ? null : count;
    },
    enabled: !!tenantId,
    staleTime: 60_000,
    refetchInterval: 60_000,
    retry: false,
  });
  return data ?? null;
}
