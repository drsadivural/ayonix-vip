import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useTenant } from "@/contexts/TenantContext";
import { toast } from "sonner";

const API_BASE = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/gateway-api`;
const ANON_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

async function getHeaders() {
  const base: Record<string, string> = {
    "Content-Type": "application/json",
    apikey: ANON_KEY,
  };
  const { data: { session } } = await supabase.auth.getSession();
  if (session?.access_token) {
    base["Authorization"] = `Bearer ${session.access_token}`;
  } else {
    base["Authorization"] = `Bearer ${ANON_KEY}`;
  }
  return base;
}

async function api(path: string, opts: RequestInit = {}) {
  const hdrs = await getHeaders();
  const res = await fetch(`${API_BASE}${path}`, { ...opts, headers: { ...hdrs, ...(opts.headers || {}) } });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Request failed");
  return data;
}

export interface Gateway {
  id: string;
  tenant_id: string;
  name: string;
  os: string | null;
  version: string | null;
  status: string;
  last_seen_at: string | null;
  created_at: string;
}

export interface GatewayCommand {
  id: string;
  tenant_id: string;
  gateway_id: string;
  command_type: string;
  params: Record<string, unknown>;
  status: string;
  result: unknown;
  error: string | null;
  created_at: string;
  updated_at: string;
}

export function useGateways() {
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";
  return useQuery({
    queryKey: ["gateways", tenantId],
    queryFn: () => api(`/gateways?tenant_id=${tenantId}`) as Promise<Gateway[]>,
    enabled: !!tenantId,
    refetchInterval: 15000, // auto-refresh status
  });
}

export function useOnlineGateways() {
  const { data: gateways = [] } = useGateways();
  return gateways.filter(g => g.status === "ONLINE");
}

export function useGeneratePairingCode() {
  const qc = useQueryClient();
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";
  return useMutation({
    mutationFn: () => api("/pairing-codes", { method: "POST", body: JSON.stringify({ tenant_id: tenantId }) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["pairing-codes", tenantId] });
      toast.success("Pairing code generated");
    },
    onError: (e: Error) => toast.error(e.message),
  });
}

export function usePairingCodes() {
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";
  return useQuery({
    queryKey: ["pairing-codes", tenantId],
    queryFn: () => api(`/pairing-codes?tenant_id=${tenantId}`),
    enabled: !!tenantId,
  });
}

export function useRenameGateway() {
  const qc = useQueryClient();
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";
  return useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) =>
      api(`/gateways/${id}`, { method: "PATCH", body: JSON.stringify({ name }) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["gateways", tenantId] });
      toast.success("Gateway renamed");
    },
    onError: (e: Error) => toast.error(e.message),
  });
}

export function useRevokeGateway() {
  const qc = useQueryClient();
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";
  return useMutation({
    mutationFn: (id: string) => api(`/gateways/${id}/revoke`, { method: "POST" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["gateways", tenantId] });
      toast.success("Gateway revoked");
    },
    onError: (e: Error) => toast.error(e.message),
  });
}

// Gateway commands
export function useCreateCommand() {
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";
  return useMutation({
    mutationFn: (cmd: { gateway_id: string; command_type: string; params?: Record<string, unknown> }) =>
      api("/commands", { method: "POST", body: JSON.stringify({ tenant_id: tenantId, ...cmd }) }) as Promise<GatewayCommand>,
    onError: (e: Error) => toast.error(e.message),
  });
}

export function usePollCommand(commandId: string | null, enabled = true) {
  return useQuery({
    queryKey: ["gateway-command", commandId],
    queryFn: () => api(`/commands/${commandId}`) as Promise<GatewayCommand>,
    enabled: !!commandId && enabled,
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      if (status === "DONE" || status === "ERROR") return false;
      return 1500;
    },
  });
}
