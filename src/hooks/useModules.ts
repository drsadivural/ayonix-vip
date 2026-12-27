import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";

/** The parts of the product a licence can include (edition_modules in the database). */
export type ModuleKey =
  | "live" | "image_match" | "video_match" | "enrollment" | "events" | "alerts"
  | "investigation" | "watchlists_advanced" | "alert_rules" | "incidents" | "reports" | "mobile"
  | "multi_site" | "edge_fleet" | "maps" | "integrations_enterprise" | "copilot" | "audit";

export interface Entitlements {
  edition: string | null;
  /** active, grace (expired, still working for a while), expired, trial or none. */
  state: "active" | "grace" | "expired" | "trial" | "none";
  modules: ModuleKey[];
  expires_at?: string;
  grace_until?: string;
  limits?: Record<string, number>;
}

/**
 * What this company's licence includes, as the server works it out
 * (tenant_entitlements). The server refuses what a licence does not cover
 * whatever the console shows; this is so the console can say so first.
 */
export function useModules() {
  const { user } = useAuth();
  const tenantId = user?.tenantId ?? null;
  const query = useQuery({
    queryKey: ["entitlements", tenantId],
    enabled: !!tenantId,
    staleTime: 60_000,
    queryFn: async (): Promise<Entitlements | null> => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data, error } = await (supabase as any).rpc("tenant_entitlements", { p_tenant: tenantId });
      if (error) throw error;
      return (data as Entitlements) ?? null;
    },
  });
  const modules = query.data?.modules ?? null;
  return {
    entitlements: query.data ?? null,
    loading: query.isLoading,
    /** True while unknown: the server decides, and a page should not flash "not included". */
    hasModule: (m: ModuleKey) => (modules ? modules.includes(m) : true),
  };
}
