/**
 * What the Devices & Health page reads and asks
 * (supabase/migrations/20270108100000_fleet_health.sql). States and their
 * reasons are worked out by the server; the page only words them.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useTenant } from "@/contexts/TenantContext";

// These functions are newer than the generated database types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

export class FleetError extends Error {
  constructor(message: string, public code?: string, public hint?: string) { super(message); }
}
async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await db.rpc(name, args);
  if (error) throw new FleetError(error.message, error.code, error.hint);
  return data as T;
}

export type DeviceState = "critical" | "offline" | "warning" | "healthy" | "never" | "disabled";
export interface Problem { code: string; severity: "critical" | "warning" | "info"; value?: number; detail?: string; since?: string }
export type RemoteRequest = "DIAGNOSTICS" | "COLLECT_LOGS";

export interface FleetDevice {
  id: string;
  name: string;
  kind: string;
  platform: string | null;
  hostname: string | null;
  model: string | null;
  state: DeviceState;
  problems: Problem[];
  last_seen_at: string | null;
  created_at: string;
  version: string | null;
  outdated: boolean;
  site_id: string | null;
  site_name: string | null;
  cameras: { total: number; online: number };
  /** Empty while the device is not reporting: old figures are not current ones. */
  system: { cpu?: number; memory?: number; disk?: number; temperature?: number; uptime?: number };
  engine: { name?: string; model_version?: string; gallery_size?: number };
  remote: RemoteRequest[];
  self_update: boolean;
  update_state: string | null;
}

export interface Fleet {
  latest_version: string | null;
  checked_at: string;
  devices: FleetDevice[];
  totals: Record<DeviceState | "devices" | "outdated", number>;
}

export type CheckState = "ok" | "warning" | "critical" | "unknown";
export interface HealthCheck {
  key: string;
  state: CheckState;
  value?: number;
  of?: number;
  count?: number;
  late?: number;
  at?: string | null;
  detail?: string | null;
  stale?: boolean;
  missing?: boolean;
  edition?: string | null;
  expires_at?: string | null;
  grace_until?: string | null;
}

export interface Sample {
  at: string;
  cpu: number | null;
  memory: number | null;
  disk: number | null;
  temperature: number | null;
  cameras_running: number | null;
  cameras_failing: number | null;
}

export interface RemoteCommand {
  id: string;
  command_type: RemoteRequest;
  status: "PENDING" | "IN_PROGRESS" | "DONE" | "ERROR" | "EXPIRED";
  result: Record<string, unknown> | null;
  error: string | null;
  created_at: string;
  updated_at: string;
  requested_by_name: string | null;
}

export function useTenantId(): string {
  const { currentTenant } = useTenant();
  return currentTenant?.id ?? "";
}

export function useFleet() {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: ["fleet", tenantId],
    queryFn: () => rpc<Fleet>("fleet_overview", { p_tenant: tenantId }),
    enabled: !!tenantId,
    refetchInterval: 15_000,
  });
}

export function useSystemHealth() {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: ["system-health", tenantId],
    queryFn: () => rpc<{ checked_at: string; checks: HealthCheck[] }>("system_health", { p_tenant: tenantId }),
    enabled: !!tenantId,
    refetchInterval: 30_000,
  });
}

export function useDeviceHistory(id: string | null, hours: number) {
  return useQuery({
    queryKey: ["device-history", id, hours],
    queryFn: () => rpc<Sample[]>("device_health_history", { p_gateway: id, p_hours: hours }),
    enabled: !!id,
    retry: false,
    refetchInterval: 60_000,
  });
}

const waiting = (c: RemoteCommand) => c.status === "PENDING" || c.status === "IN_PROGRESS";

export function useDeviceCommands(id: string | null) {
  return useQuery({
    queryKey: ["device-commands", id],
    queryFn: () => rpc<RemoteCommand[]>("device_commands", { p_gateway: id, p_limit: 10 }),
    enabled: !!id,
    retry: false,
    // Watched closely only while an answer is awaited.
    refetchInterval: (q) => ((q.state.data ?? []).some(waiting) ? 2_000 : false),
  });
}

export function useAskDevice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: { id: string; type: RemoteRequest }) => rpc<string>("device_command_request", { p_gateway: a.id, p_type: a.type }),
    onSuccess: (_r, a) => qc.invalidateQueries({ queryKey: ["device-commands", a.id] }),
  });
}

export function usePlaceDevice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: { id: string; siteId: string | null }) => rpc<null>("device_place", { p_gateway: a.id, p_site: a.siteId }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["fleet"] }),
  });
}

export function useSiteNames(enabled = true) {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: ["fleet-sites", tenantId],
    enabled: enabled && !!tenantId,
    queryFn: async () => {
      const { data, error } = await db.from("sites").select("id, name").eq("tenant_id", tenantId).order("name");
      if (error) throw new FleetError(error.message, error.code);
      return data as { id: string; name: string }[];
    },
  });
}
