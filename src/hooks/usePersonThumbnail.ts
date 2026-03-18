/**
 * Fetches the most recent enrollment image URL for a given person.
 * Used to show enrolled thumbnails in Live Matches.
 */
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useTenant } from "@/contexts/TenantContext";
import { resolveEnrollmentImageUrl } from "@/lib/enrollmentImages";

export function usePersonThumbnail(personId: string | null) {
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";

  return useQuery({
    queryKey: ["person-thumbnail", tenantId, personId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("enrollment_images")
        .select("image_url")
        .eq("tenant_id", tenantId)
        .eq("person_id", personId!)
        .order("created_at", { ascending: false })
        .limit(1);
      if (error) throw error;
      const rawUrl = data?.[0]?.image_url ?? null;
      if (!rawUrl) return null;
      return resolveEnrollmentImageUrl(rawUrl);
    },
    enabled: !!tenantId && !!personId,
    staleTime: 5 * 60 * 1000,
  });
}

/**
 * Non-hook version: fetch enrollment thumbnail URL for a personId.
 * Used inside recognition loop (can't use hooks there).
 */
const thumbnailCache = new Map<string, { url: string | null; ts: number }>();

export async function fetchPersonThumbnailUrl(
  tenantId: string,
  personId: string
): Promise<string | null> {
  const cached = thumbnailCache.get(personId);
  if (cached && Date.now() - cached.ts < 5 * 60 * 1000) return cached.url;

  try {
    const { data } = await supabase
      .from("enrollment_images")
      .select("image_url")
      .eq("tenant_id", tenantId)
      .eq("person_id", personId)
      .order("created_at", { ascending: false })
      .limit(1);
    const rawUrl = data?.[0]?.image_url ?? null;
    if (!rawUrl) {
      thumbnailCache.set(personId, { url: null, ts: Date.now() });
      return null;
    }
    const url = await resolveEnrollmentImageUrl(rawUrl);
    thumbnailCache.set(personId, { url, ts: Date.now() });
    return url;
  } catch {
    return null;
  }
}
