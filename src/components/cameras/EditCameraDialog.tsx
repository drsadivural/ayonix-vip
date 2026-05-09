import { useState, useMemo } from "react";
import { X, Loader2, ShieldAlert } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { logCameraChange } from "@/lib/cameraAudit";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import StableInputField from "@/components/StableInputField";
import type { CameraRow } from "@/hooks/useCameras";

interface Props {
  camera: CameraRow;
  onClose: () => void;
}

/**
 * Manual edit dialog for a registered camera. Sensitive fields (IP, RTSP URL,
 * ONVIF credentials) require a second-step confirmation before the change is
 * applied, and every changed field is written to `camera_change_audit`.
 */
const SENSITIVE_FIELDS = ["ip", "rtsp_url", "onvif_username", "onvif_password"] as const;
type SensitiveField = (typeof SENSITIVE_FIELDS)[number];

export const EditCameraDialog = ({ camera, onClose }: Props) => {
  const qc = useQueryClient();
  const [name, setName] = useState(camera.name);
  const [ip, setIp] = useState(camera.ip ?? "");
  const [rtspUrl, setRtspUrl] = useState(camera.rtsp_url ?? "");
  const [user, setUser] = useState(camera.onvif_username ?? "");
  const [pass, setPass] = useState(camera.onvif_password ?? "");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  const changes = useMemo(() => {
    const out: { field: string; old: string; next: string; sensitive: boolean }[] = [];
    const push = (field: string, oldV: string, nextV: string) => {
      if ((oldV ?? "") !== (nextV ?? "")) {
        out.push({
          field,
          old: oldV ?? "",
          next: nextV ?? "",
          sensitive: (SENSITIVE_FIELDS as readonly string[]).includes(field),
        });
      }
    };
    push("name", camera.name, name);
    push("ip", camera.ip ?? "", ip);
    push("rtsp_url", camera.rtsp_url ?? "", rtspUrl);
    push("onvif_username", camera.onvif_username ?? "", user);
    push("onvif_password", camera.onvif_password ?? "", pass);
    return out;
  }, [camera, name, ip, rtspUrl, user, pass]);

  const hasSensitive = changes.some((c) => c.sensitive);
  const hasAny = changes.length > 0;

  const apply = async () => {
    setBusy(true);
    try {
      const update: Record<string, unknown> = {};
      for (const c of changes) update[c.field] = c.next === "" ? null : c.next;
      if (Object.keys(update).length > 0) {
        const { error } = await supabase
          .from("cameras")
          .update(update as never)
          .eq("id", camera.id);
        if (error) throw error;
        // If user manually accepted a new IP, also clear the discovered_ip flag.
        if ("ip" in update) {
          await supabase
            .from("cameras")
            .update({ discovered_ip: null, discovered_ip_at: null })
            .eq("id", camera.id);
        }
      }
      // Best-effort audit per field.
      for (const c of changes) {
        await logCameraChange({
          tenantId: camera.tenant_id,
          cameraId: camera.id,
          action: "manual_edit",
          field: c.field,
          oldValue: c.field === "onvif_password" ? "***" : c.old,
          newValue: c.field === "onvif_password" ? "***" : c.next,
        });
      }
      toast.success("Camera updated");
      qc.invalidateQueries({ queryKey: ["cameras"] });
      onClose();
    } catch (e: any) {
      toast.error(`Update failed: ${e.message}`);
    } finally {
      setBusy(false);
    }
  };

  const handleSave = () => {
    if (!hasAny) {
      onClose();
      return;
    }
    if (hasSensitive && !confirming) {
      setConfirming(true);
      return;
    }
    void apply();
  };

  return (
    <div className="fixed inset-0 z-50 bg-background/80 backdrop-blur-sm flex items-center justify-center p-4" onClick={onClose}>
      <div
        className="glass-card rounded-lg w-full max-w-lg max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between p-5 border-b border-border/50">
          <h3 className="font-display text-lg text-foreground">Edit Camera</h3>
          <button onClick={onClose} className="text-muted-foreground hover:text-foreground">
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        {!confirming ? (
          <div className="p-5 space-y-4">
            <StableInputField label="Name" value={name} onChange={setName} />
            <StableInputField label="IP Address" value={ip} onChange={setIp} placeholder="192.168.x.x" />
            <StableInputField label="RTSP URL" value={rtspUrl} onChange={setRtspUrl} placeholder="rtsp://..." />
            <StableInputField label="ONVIF Username" value={user} onChange={setUser} />
            <StableInputField label="ONVIF Password" value={pass} onChange={setPass} type="password" />

            {hasSensitive && (
              <div className="rounded border border-warning/30 bg-warning/5 p-3 text-xs text-muted-foreground flex gap-2">
                <ShieldAlert className="w-4 h-4 text-warning shrink-0" strokeWidth={1.5} />
                You are changing locked connection settings. You'll be asked to confirm before saving.
              </div>
            )}
          </div>
        ) : (
          <div className="p-5 space-y-4">
            <div className="rounded border border-warning/40 bg-warning/10 p-3">
              <div className="flex items-start gap-2">
                <ShieldAlert className="w-4 h-4 text-warning mt-0.5" strokeWidth={1.5} />
                <div className="text-sm text-foreground">
                  Confirm the following changes to camera <span className="font-mono">{camera.name}</span>.
                  <br />
                  This will be recorded in the audit log.
                </div>
              </div>
            </div>
            <ul className="text-xs space-y-2">
              {changes.map((c) => (
                <li key={c.field} className="border border-border/40 rounded p-2">
                  <div className="text-muted-foreground uppercase tracking-wider text-[10px]">{c.field}</div>
                  <div className="font-mono text-foreground/70 line-through">
                    {c.field === "onvif_password" ? "***" : c.old || "—"}
                  </div>
                  <div className="font-mono text-warning">
                    {c.field === "onvif_password" ? "***" : c.next || "—"}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="flex items-center justify-end gap-2 p-4 border-t border-border/50 sticky bottom-0 bg-background/80 backdrop-blur">
          {confirming && (
            <button
              onClick={() => setConfirming(false)}
              disabled={busy}
              className="px-4 py-2 text-sm border border-border rounded hover:bg-accent">
              Back
            </button>
          )}
          <button
            onClick={onClose}
            disabled={busy}
            className="px-4 py-2 text-sm border border-border rounded hover:bg-accent">
            Cancel
          </button>
          <button
            onClick={handleSave}
            disabled={busy || !hasAny}
            className="flex items-center gap-2 px-4 py-2 text-sm bg-primary text-primary-foreground rounded hover:opacity-90 disabled:opacity-50">
            {busy && <Loader2 className="w-3 h-3 animate-spin" />}
            {confirming ? "Confirm & Save" : hasSensitive ? "Review Changes" : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
};

export default EditCameraDialog;