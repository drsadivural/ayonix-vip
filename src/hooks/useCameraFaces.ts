import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useTenant } from "@/contexts/TenantContext";
import { isOfflineMode } from "@/lib/offlineMode";
import { photoUrl } from "@/lib/eventPhotoStore";
import { EVENT_SELECT, mapRow, type RealEvent } from "@/hooks/useEventHistory";

/** A face a camera saw, and who it was (one of its events in verification_logs). */
export interface CameraFace {
  id: string;
  at: string;
  personId: string | null;
  name: string | null;
  matched: boolean;
  confidence: number;
  photo: string | null;
  /** The whole event, as Event History reads it: what the face's details show. */
  event?: RealEvent;
}

/** Event History's columns: the list needs fewer, the details all of them. */
const SELECT = EVENT_SELECT;

interface Row {
  id: string;
  created_at: string;
  person_id: string | null;
  matched: boolean | null;
  confidence: number | null;
  thumbnail_url: string | null;
  persons?: { display_name: string | null } | null;
}

/** The photo's address: the functions store it relative to the API's. */
export { photoUrl };

export function mapFace(row: Row): CameraFace {
  const matched = !!row.matched && !!row.person_id;
  return {
    id: row.id,
    at: row.created_at,
    personId: row.person_id,
    name: matched ? row.persons?.display_name ?? null : null,
    matched,
    confidence: Number(row.confidence) || 0,
    photo: photoUrl(row.thumbnail_url),
  };
}

/** A face with its whole event, for its details. */
function withEvent(row: Row): CameraFace {
  return { ...mapFace(row), event: mapRow(row) };
}

/**
 * The latest faces one camera saw, newest first, and each new one as it is
 * recorded (realtime): what the camera's live view shows beside the video.
 */
export function useCameraFaces(cameraId: string | null, limit = 20) {
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";
  const [faces, setFaces] = useState<CameraFace[]>([]);
  const [loading, setLoading] = useState(true);
  const [live, setLive] = useState(false);

  useEffect(() => {
    setFaces([]);
    if (isOfflineMode || !cameraId || !tenantId) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    supabase
      .from("verification_logs")
      .select(SELECT)
      .eq("tenant_id", tenantId)
      .eq("camera_id", cameraId)
      .order("created_at", { ascending: false })
      .limit(limit)
      .then(({ data }) => {
        if (cancelled) return;
        setFaces(((data ?? []) as Row[]).map(withEvent));
        setLoading(false);
      });

    const channel = supabase
      .channel(`camera-faces-${cameraId}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "verification_logs", filter: `camera_id=eq.${cameraId}` },
        async (payload) => {
          const { data } = await supabase.from("verification_logs").select(SELECT).eq("id", payload.new.id).maybeSingle();
          if (!data || cancelled) return;
          const face = withEvent(data as Row);
          setFaces((prev) => (prev.some((f) => f.id === face.id) ? prev : [face, ...prev].slice(0, limit)));
        },
      )
      .subscribe((status) => {
        if (!cancelled) setLive(status === "SUBSCRIBED");
      });

    return () => {
      cancelled = true;
      setLive(false);
      supabase.removeChannel(channel);
    };
  }, [cameraId, tenantId, limit]);

  return { faces, loading, live };
}
