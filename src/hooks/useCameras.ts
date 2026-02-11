import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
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
}

export function useCameras() {
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";

  return useQuery({
    queryKey: ["cameras", tenantId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("cameras")
        .select("*")
        .eq("tenant_id", tenantId)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as CameraRow[];
    },
    enabled: !!tenantId,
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
      qc.invalidateQueries({ queryKey: ["cameras", tenantId] });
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
      const { error } = await supabase
        .from("cameras")
        .delete()
        .eq("id", id)
        .eq("tenant_id", tenantId);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["cameras", tenantId] });
      toast.success("Camera removed");
    },
    onError: (err: Error) => {
      toast.error(`Failed to delete camera: ${err.message}`);
    },
  });
}
