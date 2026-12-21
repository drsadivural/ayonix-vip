import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { isOfflineMode, API_BASE } from "@/lib/offlineMode";
import { useTenant } from "@/contexts/TenantContext";
import { toast } from "sonner";

export interface CameraRow {
  id: string;
  tenant_id: string;
  name: string;
  type: "ONVIF" | "RTSP" | "WEBCAM";
  ip: string | null;
  port: number;
  onvif_username: string | null;
  onvif_password: string | null;
  rtsp_url: string | null;
  status: "ONLINE" | "OFFLINE" | "ERROR" | "UNKNOWN";
  resolution: string | null;
  fps: number | null;
  last_seen_at: string | null;
  gateway_id: string | null;
  xaddr: string | null;
  created_at: string;
  updated_at: string;
  discovered_ip?: string | null;
  discovered_ip_at?: string | null;
  // ONVIF stream-quality metadata (offline DB + future cloud column).
  onvif_profile_token?: string | null;
  stream_uri?: string | null;
  stream_width?: number | null;
  stream_height?: number | null;
  stream_fps?: number | null;
  stream_bitrate?: number | null;
  stream_codec?: string | null;
  stream_quality_mode?: "auto" | "main" | "sub" | "custom" | string | null;
  stream_degraded?: boolean | number | null;
  stream_degraded_reason?: string | null;
  // Cameras on edge devices (migration 20261216120000_edge_devices): what
  // the hosting device does with the camera's faces.
  edge_role?: "detection" | "extraction" | "recognition" | null;
  vendor?: string | null;
  model?: string | null;
  kind?: string | null;
  parent_camera_id?: string | null;
  /** An NVR channel's number on its NVR, and the channel's second stream. */
  channel_number?: number | null;
  substream_url?: string | null;
}

export function useCameras() {
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";

  return useQuery({
    queryKey: ["cameras", tenantId],
    queryFn: async () => {
      if (isOfflineMode) {
        const res = await fetch(`${API_BASE}/api/cameras/status`);
        const contentType = res.headers.get("content-type") || "";
        if (!contentType.includes("application/json")) {
          const text = await res.text();
          console.error("[Cameras] Non-JSON response:", res.status, contentType, text.substring(0, 300));
          throw new Error(
            `Backend returned ${res.status} instead of JSON. Check that the inference server is running.`
          );
        }
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData.detail || errData.error || `HTTP ${res.status}`);
        }
        const data = await res.json();
        // Backend returns array of camera objects from DB
        const list = Array.isArray(data) ? data : (data.cameras ?? []);
        // Map snake_case fields to CameraRow shape
        return list.map((c: any) => ({
          id: c.id,
          tenant_id: c.tenant_id || "default",
          name: c.name,
          type: c.type || "RTSP",
          ip: c.ip || null,
          port: c.port || 80,
          onvif_username: c.onvif_username || null,
          onvif_password: c.onvif_password || null,
          rtsp_url: c.rtsp_url || null,
          status: c.status || "UNKNOWN",
          resolution: c.resolution || null,
          fps: c.fps || null,
          last_seen_at: c.last_seen_at || null,
          gateway_id: c.gateway_id || null,
          xaddr: c.xaddr || null,
          created_at: c.created_at || "",
          updated_at: c.updated_at || "",
          onvif_profile_token: c.onvif_profile_token || null,
          stream_uri: c.stream_uri || null,
          stream_width: c.stream_width || null,
          stream_height: c.stream_height || null,
          stream_fps: c.stream_fps || null,
          stream_bitrate: c.stream_bitrate || null,
          stream_codec: c.stream_codec || null,
          stream_quality_mode: c.stream_quality_mode || "auto",
          stream_degraded: !!c.stream_degraded,
          stream_degraded_reason: c.stream_degraded_reason || null,
        })) as CameraRow[];
      }
      const { data, error } = await supabase
        .from("cameras")
        .select("*")
        .eq("tenant_id", tenantId)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as CameraRow[];
    },
    enabled: isOfflineMode || !!tenantId,
    refetchInterval: 10000,
  });
}

export function useAddCamera() {
  const qc = useQueryClient();
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";

  return useMutation({
    mutationFn: async (cam: {
      name: string;
      type: "ONVIF" | "RTSP" | "WEBCAM";
      ip?: string;
      port?: number;
      onvif_username?: string;
      onvif_password?: string;
      rtsp_url?: string;
      resolution?: string;
      fps?: number;
      gateway_id?: string;
      xaddr?: string;
    }) => {
      if (isOfflineMode) {
        const payload = {
          name: cam.name,
          type: cam.type,
          ip: cam.ip || "",
          port: cam.port || 80,
          onvif_username: cam.onvif_username || "",
          onvif_password: cam.onvif_password || "",
          rtsp_url: cam.rtsp_url || "",
          xaddr: cam.xaddr || "",
          status: "UNKNOWN",
          resolution: cam.resolution || "1080p",
          fps: cam.fps || 30,
          tenant_id: "default",
        };
        const res = await fetch(`${API_BASE}/api/cameras`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          const msg = typeof data.detail === "string" ? data.detail
            : typeof data.error === "string" ? data.error
            : data.detail?.message || data.error?.message
            || JSON.stringify(data.detail || data.error || `HTTP ${res.status}`);
          throw new Error(`[HTTP ${res.status}] ${msg}`);
        }
        return data;
      }
      const { data, error } = await supabase
        .from("cameras")
        .insert({
          tenant_id: tenantId,
          name: cam.name,
          type: cam.type,
          ip: cam.ip || null,
          port: cam.port || 80,
          onvif_username: cam.onvif_username || null,
          onvif_password: cam.onvif_password || null,
          rtsp_url: cam.rtsp_url || null,
          status: "UNKNOWN",
          resolution: cam.resolution || "1080p",
          fps: cam.fps || 30,
          gateway_id: cam.gateway_id || null,
          xaddr: cam.xaddr || null,
        })
        .select()
        .single();
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      // Invalidate all camera queries to ensure list refreshes in both offline and online modes
      qc.invalidateQueries({ queryKey: ["cameras"] });
      toast.success("Camera added successfully");
    },
    onError: (err: Error) => {
      toast.error(`Failed to add camera: ${err.message}`);
    },
  });
}

export function useDeleteCamera() {
  const qc = useQueryClient();
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";

  return useMutation({
    mutationFn: async (id: string) => {
      if (isOfflineMode) {
        const res = await fetch(`${API_BASE}/api/cameras/${id}`, { method: "DELETE" });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.detail || data.error || "Failed to delete camera");
        }
        return;
      }
      const { error } = await supabase
        .from("cameras")
        .delete()
        .eq("id", id)
        .eq("tenant_id", tenantId);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["cameras"] });
      toast.success("Camera removed");
    },
    onError: (err: Error) => {
      toast.error(`Failed to delete camera: ${err.message}`);
    },
  });
}
