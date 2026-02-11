import { supabase } from "@/integrations/supabase/client";
import { useTenant } from "@/contexts/TenantContext";
import { useQuery, useMutation } from "@tanstack/react-query";

const FUNC_URL = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/verification-api`;

async function callApi(path: string, options: RequestInit = {}) {
  const res = await fetch(`${FUNC_URL}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
      ...options.headers,
    },
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "API error");
  return data;
}

export function useVerify() {
  const { currentTenant } = useTenant();
  return useMutation({
    mutationFn: async (params: { person_id: string; embedding: number[]; threshold?: number }) =>
      callApi("/verify", {
        method: "POST",
        body: JSON.stringify({ tenant_id: currentTenant?.id, ...params }),
      }),
  });
}

export function useIdentify() {
  const { currentTenant } = useTenant();
  return useMutation({
    mutationFn: async (params: { embedding: number[]; threshold?: number; camera_id?: string; thumbnail_url?: string }) =>
      callApi("/identify", {
        method: "POST",
        body: JSON.stringify({ tenant_id: currentTenant?.id, ...params }),
      }),
  });
}

export function useRegisterEmbedding() {
  const { currentTenant } = useTenant();
  return useMutation({
    mutationFn: async (params: { person_id: string; embedding: number[]; model_version?: string }) =>
      callApi("/register", {
        method: "POST",
        body: JSON.stringify({ tenant_id: currentTenant?.id, ...params }),
      }),
  });
}

export function useVerificationLogs(cameraId?: string) {
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";

  return useQuery({
    queryKey: ["verification-logs", tenantId, cameraId],
    queryFn: async () => {
      const params = new URLSearchParams({ tenant_id: tenantId, limit: "50" });
      if (cameraId) params.set("camera_id", cameraId);
      return callApi(`/logs?${params}`);
    },
    enabled: !!tenantId,
    refetchInterval: 5000,
  });
}

export function useSearchPersons(query: string) {
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";

  return useQuery({
    queryKey: ["persons-search", tenantId, query],
    queryFn: async () => {
      const params = new URLSearchParams({ tenant_id: tenantId });
      if (query) params.set("q", query);
      return callApi(`/persons/search?${params}`);
    },
    enabled: !!tenantId && query.length >= 2,
  });
}
