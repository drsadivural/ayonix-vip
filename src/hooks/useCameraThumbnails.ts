import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useTenant } from "@/contexts/TenantContext";
import { isOfflineMode } from "@/lib/offlineMode";
import { photoUrl } from "@/hooks/useCameraFaces";

/** A camera's last frame: where it is, and when it was taken. */
export interface CameraThumb {
  url: string;
  at: string;
}

export type CameraThumbs = Record<string, CameraThumb>;

/** The devices send each camera's last frame every minute: read as often. */
export const THUMBNAIL_REFRESH_MS = 60_000;

interface Row {
  camera_id: string;
  url: string | null;
  taken_at: string;
}

// camera_thumbnails (migration 20261221100000) is newer than the generated types.
interface Untyped {
  from(table: string): {
    select(columns: string): {
      eq(column: string, value: string): PromiseLike<{ data: unknown; error: { message: string } | null }>;
    };
  };
}
const db = supabase as unknown as Untyped;

const NONE: CameraThumbs = {};

export function thumbsByCamera(rows: Row[] | null | undefined): CameraThumbs {
  const out: CameraThumbs = {};
  for (const row of rows ?? []) {
    const url = photoUrl(row.url);
    if (url) out[row.camera_id] = { url, at: row.taken_at };
  }
  return out;
}

/**
 * The company's cameras' last frames (gateway-api stores one per camera as
 * its AI box reads it), by camera id; read again every minute. None in
 * offline mode, where the inference server serves each camera's frame itself.
 */
export function useCameraThumbnails(): CameraThumbs {
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";
  const { data } = useQuery({
    queryKey: ["camera-thumbnails", tenantId],
    enabled: !isOfflineMode && !!tenantId,
    refetchInterval: THUMBNAIL_REFRESH_MS,
    retry: false,
    queryFn: async () => {
      const { data, error } = await db.from("camera_thumbnails").select("camera_id, url, taken_at").eq("tenant_id", tenantId);
      if (error) throw new Error(error.message);
      return thumbsByCamera(data as Row[] | null);
    },
  });
  return data ?? NONE;
}
