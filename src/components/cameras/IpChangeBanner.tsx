import { useState } from "react";
import { AlertTriangle, Check, X, Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { logCameraChange } from "@/lib/cameraAudit";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import type { CameraRow } from "@/hooks/useCameras";

interface Props {
  camera: CameraRow;
}

/**
 * Renders the "Possible IP Change Detected" badge + Ignore / Update buttons
 * when the gateway has reported a different IP for an already-registered
 * camera. Both actions are explicit user decisions and are written to the
 * `camera_change_audit` table.
 */
export const IpChangeBanner = ({ camera }: Props) => {
  const qc = useQueryClient();
  const [busy, setBusy] = useState<"accept" | "ignore" | null>(null);

  if (!camera.discovered_ip || camera.discovered_ip === camera.ip) return null;

  const refresh = () => qc.invalidateQueries({ queryKey: ["cameras"] });

  const handleIgnore = async () => {
    setBusy("ignore");
    try {
      const { error } = await supabase
        .from("cameras")
        .update({ discovered_ip: null, discovered_ip_at: null })
        .eq("id", camera.id);
      if (error) throw error;
      await logCameraChange({
        tenantId: camera.tenant_id,
        cameraId: camera.id,
        action: "ip_ignore",
        field: "ip",
        oldValue: camera.ip,
        newValue: camera.discovered_ip ?? null,
      });
      toast.success("IP change ignored. Registered IP unchanged.");
      refresh();
    } catch (e: any) {
      toast.error(`Failed to ignore: ${e.message}`);
    } finally {
      setBusy(null);
    }
  };

  const handleAccept = async () => {
    setBusy("accept");
    try {
      const { error } = await supabase
        .from("cameras")
        .update({
          ip: camera.discovered_ip,
          discovered_ip: null,
          discovered_ip_at: null,
        })
        .eq("id", camera.id);
      if (error) throw error;
      await logCameraChange({
        tenantId: camera.tenant_id,
        cameraId: camera.id,
        action: "ip_accept",
        field: "ip",
        oldValue: camera.ip,
        newValue: camera.discovered_ip ?? null,
      });
      toast.success(`Camera IP updated to ${camera.discovered_ip}`);
      refresh();
    } catch (e: any) {
      toast.error(`Failed to update: ${e.message}`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="rounded border border-warning/30 bg-warning/5 p-3 mt-3">
      <div className="flex items-start gap-3">
        <AlertTriangle className="w-4 h-4 text-warning mt-0.5" strokeWidth={1.5} />
        <div className="flex-1 min-w-0">
          <p className="text-sm font-medium text-foreground">Possible IP Change Detected</p>
          <p className="text-xs text-muted-foreground mt-1">
            Registered: <span className="font-mono text-foreground">{camera.ip || "—"}</span>
            {" · "}
            Discovered: <span className="font-mono text-warning">{camera.discovered_ip}</span>
            {camera.discovered_ip_at && (
              <span className="ml-2 opacity-70">
                ({new Date(camera.discovered_ip_at).toLocaleString()})
              </span>
            )}
          </p>
          <p className="text-[11px] text-muted-foreground/70 mt-1">
            The registered IP is locked. Confirm before applying any change.
          </p>
        </div>
      </div>
      <div className="flex gap-2 mt-3 justify-end">
        <button
          onClick={handleIgnore}
          disabled={!!busy}
          className="flex items-center gap-1 px-3 py-1.5 text-xs border border-border rounded hover:bg-accent transition-colors disabled:opacity-50">
          {busy === "ignore" ? <Loader2 className="w-3 h-3 animate-spin" /> : <X className="w-3 h-3" strokeWidth={2} />}
          Ignore
        </button>
        <button
          onClick={handleAccept}
          disabled={!!busy}
          className="flex items-center gap-1 px-3 py-1.5 text-xs bg-warning text-warning-foreground rounded hover:opacity-90 transition-opacity disabled:opacity-50">
          {busy === "accept" ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" strokeWidth={2} />}
          Update Camera IP
        </button>
      </div>
    </div>
  );
};

export default IpChangeBanner;