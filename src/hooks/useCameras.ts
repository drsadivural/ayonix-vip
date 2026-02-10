import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useTenant } from "@/contexts/TenantContext";
import { toast } from "sonner";

export interface CameraRow {
  id: string;
  tenant_id: string;
  name: string;
  type: "ONVIF" | "RTSP";
  ip: string | null;
  port: number;
  onvif_username: string | null;
  onvif_password: string | null;
  rtsp_url: string | null;
  status: "ONLINE" | "OFFLINE" | "ERROR" | "UNKNOWN";
  resolution: string | null;
  fps: number | null;
  last_seen_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ScanResult {
  ip: string;
  port: number;
  manufacturer: string;
  model: string;
  profiles: string[];
  auth_required: boolean;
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
      type: "ONVIF" | "RTSP";
      ip?: string;
      port?: number;
      onvif_username?: string;
      onvif_password?: string;
      rtsp_url?: string;
      resolution?: string;
      fps?: number;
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

export function useTestCamera() {
  return useMutation({
    mutationFn: async (params: { rtsp_url?: string; ip?: string; port?: number }) => {
      // Simulated connection test — in production this would hit an edge function
      await new Promise((r) => setTimeout(r, 1500));
      if (!params.rtsp_url && !params.ip) {
        throw new Error("No connection parameters provided");
      }
      return { success: true, message: "Connection successful" };
    },
    onSuccess: () => {
      toast.success("Connection test passed");
    },
    onError: (err: Error) => {
      toast.error(`Connection test failed: ${err.message}`);
    },
  });
}

export function useScanCameras() {
  return useMutation({
    mutationFn: async (): Promise<ScanResult[]> => {
      // Simulated ONVIF discovery — in production this would require a network-level agent
      const results: ScanResult[] = [];
      await new Promise((r) => setTimeout(r, 800));
      const mockDiscovered: ScanResult[] = [
        { ip: "192.168.1.201", port: 80, manufacturer: "Hikvision", model: "DS-2CD2143G2-I", profiles: ["Main", "Sub"], auth_required: true },
        { ip: "192.168.1.202", port: 80, manufacturer: "Dahua", model: "IPC-HDBW5442E-ZE", profiles: ["Main", "Sub", "Third"], auth_required: true },
        { ip: "192.168.1.203", port: 8080, manufacturer: "Axis", model: "P3245-V", profiles: ["Quality", "Balanced", "Bandwidth"], auth_required: false },
        { ip: "192.168.1.204", port: 80, manufacturer: "Hanwha", model: "XNV-8080R", profiles: ["Main", "Sub"], auth_required: true },
      ];
      for (const dev of mockDiscovered) {
        await new Promise((r) => setTimeout(r, 400 + Math.random() * 600));
        results.push(dev);
      }
      return results;
    },
  });
}
