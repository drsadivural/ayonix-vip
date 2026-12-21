import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useTenant } from "@/contexts/TenantContext";
import { toast } from "sonner";
import { SUPABASE_ANON_KEY, functionUrl } from "@/lib/backend";
import type { ConnectionCode, DeviceCapabilities, DeviceStats, EdgeKind, EdgePlatform, EdgeRole, GalleryFacts } from "@/lib/edgeInstall";
import { PENDING_LIMIT_MS, updateInFlight } from "@/lib/agentUpdate";

const API_BASE = functionUrl("gateway-api");
const ANON_KEY = SUPABASE_ANON_KEY;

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

/** A refusal from gateway-api: its words, its HTTP status and its body. */
export class ApiError extends Error {
  constructor(message: string, public status: number, public data: Record<string, unknown>) {
    super(message);
  }
}

/** gateway-api, as the signed-in user (with its own error as ApiError). */
export async function api(path: string, opts: RequestInit = {}) {
  const hdrs = await getHeaders();
  const res = await fetch(`${API_BASE}${path}`, { ...opts, headers: { ...hdrs, ...(opts.headers || {}) } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error || "Request failed", res.status, data);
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
  /** What the console lists it as (migration 20261216120000_edge_devices). */
  kind?: EdgeKind | null;
  platform?: EdgePlatform | null;
  hostname?: string | null;
  capabilities?: DeviceCapabilities | null;
  stats?: DeviceStats | null;
  /** Where the console's installer signs in to it (migration 20261218100000_device_logins). */
  address?: string | null;
  ssh_port?: number | null;
  ssh_user?: string | null;
  ssh_host_key?: string | null;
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

const PENDING_KEY = ["agent-update-pending"];

export function useGateways() {
  const qc = useQueryClient();
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";
  return useQuery({
    queryKey: ["gateways", tenantId],
    queryFn: () => api(`/gateways?tenant_id=${tenantId}`) as Promise<Gateway[]>,
    enabled: !!tenantId,
    // Their state, every 15 s; every 4 s while a device updates, so that its
    // new version shows as soon as it reports it.
    refetchInterval: (query) => {
      const now = Date.now();
      const asked = Object.values(qc.getQueryData<Record<string, number>>(PENDING_KEY) ?? {});
      const busy = asked.some((t) => now - t < PENDING_LIMIT_MS) || (query.state.data ?? []).some((g) => updateInFlight(g, now));
      return busy ? 4000 : 15000;
    },
  });
}

/** The agent this server gives devices (/edge/version.json, made with its install package). */
export function useAgentRelease() {
  return useQuery({
    queryKey: ["agent-release"],
    queryFn: async (): Promise<{ agent: string } | null> => {
      // Served beside the console on a self-hosted server; elsewhere there is none.
      const res = await fetch("/edge/version.json", { cache: "no-store" });
      if (!res.ok) return null;
      const data = await res.json().catch(() => null);
      const agent = typeof data?.agent === "string" && /^\d+(\.\d+){1,3}$/.test(data.agent) ? data.agent : null;
      return agent ? { agent } : null;
    },
    staleTime: 5 * 60_000,
    refetchInterval: 10 * 60_000,
    retry: false,
  });
}

/** When this console asked each device for an update (by device id), until the device reports it. */
export function useAgentUpdatePending(): Record<string, number> {
  const { data } = useQuery({
    queryKey: PENDING_KEY,
    queryFn: () => ({}) as Record<string, number>,
    initialData: {},
    staleTime: Infinity,
    gcTime: Infinity,
  });
  return data;
}

/** The update button: the device installs this server's agent again and restarts. */
export function useAgentUpdate() {
  const qc = useQueryClient();
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";
  return useMutation({
    mutationFn: (v: { id: string; version?: string }) =>
      api(`/gateways/${v.id}/agent-update`, {
        method: "POST",
        body: JSON.stringify({ tenant_id: tenantId, version: v.version }),
      }) as Promise<GatewayCommand>,
    onSuccess: (_cmd, v) => {
      qc.setQueryData<Record<string, number>>(PENDING_KEY, (m) => ({ ...(m ?? {}), [v.id]: Date.now() }));
      qc.invalidateQueries({ queryKey: ["gateways", tenantId] });
    },
  });
}

/** The face database as devices see it: its size, the recognition limit, the devices' engine. */
export function useEdgeGallery() {
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";
  return useQuery({
    queryKey: ["edge-gallery", tenantId],
    queryFn: () => api(`/edge-gallery?tenant_id=${tenantId}`) as Promise<GalleryFacts>,
    enabled: !!tenantId,
    refetchInterval: 60_000,
    retry: false,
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

// ── Edge devices: connection codes and their cameras ─────────────────────

export function useCreateConnectionCode() {
  const qc = useQueryClient();
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";
  return useMutation({
    mutationFn: (opts: { name: string; kind: EdgeKind; platform: EdgePlatform }) =>
      api("/connection-codes", { method: "POST", body: JSON.stringify({ tenant_id: tenantId, ...opts }) }) as Promise<ConnectionCode>,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["pairing-codes", tenantId] }),
    onError: (e: Error) => toast.error(e.message),
  });
}

export interface EdgeCameraInput {
  name?: string;
  gateway_id?: string | null;
  edge_role?: EdgeRole | null;
  ip?: string | null;
  port?: number;
  vendor?: string | null;
  model?: string | null;
  mac?: string | null;
  serial?: string | null;
  xaddr?: string | null;
  /** Full stream address; its credentials are kept apart, never shown again. */
  rtsp_url?: string | null;
  /** Leave out to keep what the server has; null to clear. */
  username?: string | null;
  password?: string | null;
}

export function useAddEdgeCamera() {
  const qc = useQueryClient();
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";
  return useMutation({
    mutationFn: (cam: EdgeCameraInput & { name: string; gateway_id: string }) =>
      api("/cameras", { method: "POST", body: JSON.stringify({ tenant_id: tenantId, ...cam }) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["cameras", tenantId] }),
  });
}

export function useUpdateEdgeCamera() {
  const qc = useQueryClient();
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";
  return useMutation({
    mutationFn: ({ id, ...changes }: EdgeCameraInput & { id: string }) =>
      api(`/cameras/${id}`, { method: "PATCH", body: JSON.stringify({ tenant_id: tenantId, ...changes }) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["cameras", tenantId] }),
    onError: (e: Error) => toast.error(e.message),
  });
}

// ── Adding a device by its address and login (the server's installer) ──

export type InstallAction = "install" | "update" | "uninstall";

/** A job of the server's installer (deploy/tencent/installer), as gateway-api relays it. */
export interface InstallJob {
  id: string;
  action: "install" | "uninstall";
  host: string;
  port: number;
  username: string;
  /** Reaching the device, signing in, checking it, installing (or removing), then how it ended. */
  state: "connecting" | "signing_in" | "checking" | "installing" | "uninstalling" | "succeeded" | "failed";
  /** Where a failed job stopped (an older server does not say). */
  failed_in?: InstallJob["state"] | null;
  /** The install's latest "→ …" line. */
  step: string | null;
  log: string[];
  error: string | null;
  host_key: string | null;
  device: { os: string; arch: string } | null;
  exit_code: number | null;
  started_at: string;
  finished_at: string | null;
  /** The device the install paired, once it has. */
  gateway: { id: string; name: string; status: string; version: string | null; last_seen_at: string | null } | null;
  /** The install ended without pairing: the device was paired already, and kept that. */
  kept_pairing?: boolean;
}

/** What POST /device-installs answers once it has signed in to the device and checked it. */
export interface InstallStart {
  id: string;
  pairing_id: string | null;
  host_key: string | null;
  device: { os: string; arch: string } | null;
}

export interface InstallRequest {
  action: InstallAction;
  /** The job's id, chosen here: the job can be followed while the server signs in. */
  job_id?: string;
  gateway_id?: string;
  host?: string;
  port?: number;
  username?: string;
  password: string;
  name?: string;
  kind?: EdgeKind;
}

/** Whether this server can add devices itself (it is on their network and runs the installer). */
export function useInstallerAvailable() {
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";
  return useQuery({
    queryKey: ["device-installer", tenantId],
    queryFn: () => api(`/device-installs/available?tenant_id=${tenantId}`) as Promise<{ available: boolean; reason?: string }>,
    enabled: !!tenantId,
    staleTime: 60_000,
    retry: false,
  });
}

/** A device's name, kind, address and login (not its password). */
export function useUpdateGateway() {
  const qc = useQueryClient();
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";
  return useMutation({
    mutationFn: ({ id, ...changes }: { id: string; name?: string; kind?: EdgeKind; address?: string | null; ssh_port?: number | null; ssh_user?: string | null }) =>
      api(`/gateways/${id}`, { method: "PATCH", body: JSON.stringify(changes) }) as Promise<Gateway>,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["gateways", tenantId] }),
  });
}

/** Removes a device from the console: its key stops working; its cameras go too, or stay without a host. */
export function useRemoveGateway() {
  const qc = useQueryClient();
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";
  return useMutation({
    mutationFn: ({ id, removeCameras }: { id: string; removeCameras: boolean }) =>
      api(`/gateways/${id}?tenant_id=${tenantId}&cameras=${removeCameras ? "remove" : "keep"}`, { method: "DELETE" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["gateways", tenantId] });
      qc.invalidateQueries({ queryKey: ["cameras", tenantId] });
    },
  });
}

// ── Checking a camera: a snapshot, its frame rate and bitrate ─────────

/** What a device's CAMERA_PROBE command answers (gateway/service/edge/probe.py). */
export interface CameraProbe {
  snapshot?: string;
  width?: number;
  height?: number;
  codec?: string | null;
  /** How long the stream took to give its first picture. */
  connect_ms?: number;
  fps?: number | null;
  /** "stream": the camera's own rate (its packets); "decoded": what the device read. */
  fps_source?: "stream" | "decoded";
  declared_fps?: number | null;
  bitrate_kbps?: number;
  /** The stream's address without its login. */
  stream?: string;
  /** Taken from the camera's running worker. */
  live?: boolean;
  /** A new camera's streams to choose from (agents from 1.0.100): its ONVIF profiles, or its maker's main and sub streams. */
  streams?: CameraStream[];
}

/** One stream a camera offers, as the device lists it before the camera is added. */
export interface CameraStream {
  /** The ONVIF profile's token; none for a maker's usual stream. */
  token?: string | null;
  /** The camera's name for it ("mainStream", "Profile_2") or "Main stream", "Sub stream". */
  name: string;
  codec?: string | null;
  width?: number;
  height?: number;
  fps?: number | null;
  bitrate_kbps?: number | null;
  /** Its address, without the login. */
  stream: string;
  /** The one the device checked (and runs, unless another is chosen). */
  default?: boolean;
}

export interface CameraProbeParams {
  camera_id?: string;
  ip?: string | null;
  port?: number;
  vendor?: string | null;
  model?: string | null;
  xaddr?: string | null;
  channel_number?: number | null;
  rtsp_url?: string | null;
  username?: string | null;
  password?: string | null;
}

// ── NVRs: the device checks one over ONVIF, then its channels are added ──

/** One stream of an NVR's channel, as its ONVIF profile says (gateway/service/nvr/probe.py). */
export interface NvrStream {
  token: string | null;
  name: string;
  codec?: string;
  width?: number;
  height?: number;
  fps?: number;
  bitrate_kbps?: number;
  /** Its address, without the login. */
  stream: string;
}

export interface NvrChannel {
  channel_number: number;
  name: string;
  main: NvrStream;
  sub: NvrStream | null;
}

/** What NVR_PROBE answers: who the NVR is, and its channels. */
export interface NvrProbe {
  device?: { manufacturer?: string; model?: string; firmware?: string; serial?: string };
  channels: NvrChannel[];
  count: number;
  xaddr?: string;
  warning?: string;
}

/** The device the NVR is on signs in to it over ONVIF and lists its channels (nothing is added). */
export function useStartNvrProbe() {
  const create = useCreateCommand();
  return (gatewayId: string, params: { vendor: string; ip: string; port: number; username: string; password: string }): Promise<string> =>
    create.mutateAsync({ gateway_id: gatewayId, command_type: "NVR_PROBE", params }).then((c) => c.id);
}

export interface AddNvrInput {
  gateway_id: string;
  name: string;
  vendor: string;
  model?: string | null;
  serial?: string | null;
  firmware?: string | null;
  ip: string;
  port: number;
  username: string;
  password: string;
  channels: { channel_number: number; name?: string; rtsp_url: string; substream_url?: string | null; edge_role: EdgeRole }[];
}

export interface AddNvrResult {
  nvr: { id: string; name: string };
  channels: { id: string; name: string; channel_number: number }[];
  refused: { channel_number: number; error: string; licence?: boolean }[];
}

/** The NVR and the channels chosen (gateway-api POST /nvrs). */
export function useAddNvr() {
  const qc = useQueryClient();
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";
  return useMutation({
    mutationFn: (input: AddNvrInput) =>
      api("/nvrs", { method: "POST", body: JSON.stringify({ tenant_id: tenantId, ...input }) }) as Promise<AddNvrResult>,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["cameras"] });
      qc.invalidateQueries({ queryKey: ["gateways"] });
    },
  });
}

/** Starts checks on a device: one command per camera; returns its id to follow.
 * (mutateAsync: several checks start at once, and each needs its own answer.) */
export function useStartCheck() {
  const create = useCreateCommand();
  return (gatewayId: string, params: CameraProbeParams): Promise<string> =>
    create
      .mutateAsync({ gateway_id: gatewayId, command_type: "CAMERA_PROBE", params: params as Record<string, unknown> })
      .then((c) => c.id);
}
