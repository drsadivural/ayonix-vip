/**
 * Hook to query real match events from verification_logs.
 */
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useTenant } from "@/contexts/TenantContext";

export interface MatchEventRow {
  id: string;
  tenant_id: string;
  person_id: string | null;
  camera_id: string | null;
  confidence: number;
  matched: boolean;
  mode: string;
  thumbnail_url: string | null;
  metadata: Record<string, unknown> | null;
  created_at: string;
}

export function useMatchesByPerson(personId: string | null, limit = 50) {
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";

  return useQuery({
    queryKey: ["match-history", tenantId, personId, limit],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("verification_logs")
        .select("*")
        .eq("tenant_id", tenantId)
        .eq("person_id", personId!)
        .eq("matched", true)
        .order("created_at", { ascending: false })
        .limit(limit);
      if (error) throw error;
      return (data ?? []) as MatchEventRow[];
    },
    enabled: !!tenantId && !!personId,
  });
}

export function useMatchDaysByPerson(personId: string | null) {
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";

  return useQuery({
    queryKey: ["match-days", tenantId, personId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("verification_logs")
        .select("created_at")
        .eq("tenant_id", tenantId)
        .eq("person_id", personId!)
        .eq("matched", true)
        .order("created_at", { ascending: false })
        .limit(500);
      if (error) throw error;

      // Group by date string
      const dayMap = new Map<string, number>();
      for (const row of data ?? []) {
        const day = new Date(row.created_at).toISOString().slice(0, 10);
        dayMap.set(day, (dayMap.get(day) ?? 0) + 1);
      }
      return dayMap;
    },
    enabled: !!tenantId && !!personId,
  });
}

export function useMatchesByPersonAndDate(personId: string | null, date: string | null) {
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";

  return useQuery({
    queryKey: ["match-by-date", tenantId, personId, date],
    queryFn: async () => {
      const startOfDay = `${date}T00:00:00.000Z`;
      const endOfDay = `${date}T23:59:59.999Z`;
      const { data, error } = await supabase
        .from("verification_logs")
        .select("*")
        .eq("tenant_id", tenantId)
        .eq("person_id", personId!)
        .eq("matched", true)
        .gte("created_at", startOfDay)
        .lte("created_at", endOfDay)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as MatchEventRow[];
    },
    enabled: !!tenantId && !!personId && !!date,
  });
}
