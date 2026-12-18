/**
 * A camera's settings as an edge camera: its name, which device hosts it
 * (any AI box, NVR or gateway, or the server itself), what that device does
 * with its faces, and its stream address and credentials.
 */
import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useEdgeGallery, useUpdateEdgeCamera, type EdgeCameraInput, type Gateway } from "@/hooks/useGateways";
import type { CameraRow } from "@/hooks/useCameras";
import { EDGE_ROLES, KIND_LABEL, ROLE_INFO, modeStates, type EdgeRole, type ModeState } from "@/lib/edgeInstall";

export const SERVER_HOST = "server";

interface Props {
  camera: CameraRow | null;
  devices: Gateway[];
  onClose: () => void;
}

export function RolePicker({ value, onChange, states, disabled }: {
  value: EdgeRole | null;
  onChange: (r: EdgeRole) => void;
  /** What each mode can do on the device (modeStates): a mode it cannot run is not offered. */
  states?: Record<EdgeRole, ModeState>;
  disabled?: boolean;
}) {
  return (
    <div className="space-y-2" role="radiogroup" aria-label="Role">
      {EDGE_ROLES.map((r) => {
        const st = states?.[r];
        const off = !!st && !st.available;
        return (
          <label
            key={r}
            className={`flex items-start gap-3 p-3 rounded border transition-colors ${
              value === r ? "border-primary bg-primary/5" : "border-border/40 hover:bg-accent/20"
            } ${disabled || off ? "opacity-60 cursor-not-allowed" : "cursor-pointer"}`}
          >
            <input
              type="radio"
              name="edge-role"
              className="mt-1"
              checked={value === r}
              disabled={disabled || off}
              onChange={() => onChange(r)}
            />
            <span>
              <span className="text-sm text-foreground">{ROLE_INFO[r].label}</span>
              <span className="block text-xs text-muted-foreground mt-0.5">{ROLE_INFO[r].detail}</span>
              {off && st?.reason && <span className="block text-xs text-warning mt-1">{st.reason}</span>}
              {!off && st?.note && <span className="block text-xs text-muted-foreground mt-1">{st.note}</span>}
            </span>
          </label>
        );
      })}
    </div>
  );
}

export function CameraEditorDialog({ camera, devices, onClose }: Props) {
  const update = useUpdateEdgeCamera();
  const { data: gallery } = useEdgeGallery();
  const [name, setName] = useState("");
  const [host, setHost] = useState<string>(SERVER_HOST);
  const [role, setRole] = useState<EdgeRole | null>(null);
  const [rtsp, setRtsp] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");

  useEffect(() => {
    if (!camera) return;
    setName(camera.name);
    setHost(camera.gateway_id ?? SERVER_HOST);
    setRole(camera.edge_role ?? (camera.gateway_id ? "detection" : null));
    setRtsp("");
    setUsername(camera.onvif_username ?? "");
    setPassword("");
  }, [camera]);

  if (!camera) return null;
  const hostDevice = devices.find((d) => d.id === host) ?? null;
  const onServer = host === SERVER_HOST;

  const save = () => {
    const changes: EdgeCameraInput = {};
    if (name.trim() && name.trim() !== camera.name) changes.name = name.trim();
    const newHost = onServer ? null : host;
    if (newHost !== (camera.gateway_id ?? null)) changes.gateway_id = newHost;
    const newRole = onServer ? null : role ?? "detection";
    if (newRole !== (camera.edge_role ?? null)) changes.edge_role = newRole;
    if (rtsp.trim()) changes.rtsp_url = rtsp.trim();
    if (username !== (camera.onvif_username ?? "")) changes.username = username.trim() || null;
    if (password) changes.password = password;
    if (!Object.keys(changes).length) {
      onClose();
      return;
    }
    update.mutate(
      { id: camera.id, ...changes },
      {
        onSuccess: () => {
          toast.success(
            changes.gateway_id !== undefined
              ? `${camera.name} is now hosted by ${hostDevice?.name ?? "the server"}`
              : `${camera.name} saved`,
          );
          onClose();
        },
      },
    );
  };

  const selectable = devices.filter((d) => d.status !== "REVOKED");

  return (
    <Dialog open={!!camera} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{camera.name}</DialogTitle>
          <DialogDescription>
            {[camera.vendor, camera.model, camera.ip].filter(Boolean).join(" · ") || "Camera"}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5">
          <label className="block space-y-1.5">
            <span className="text-xs text-muted-foreground">Name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={100}
              className="w-full bg-background border border-border rounded px-3 py-2 text-sm text-foreground" />
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs text-muted-foreground">Hosted by</span>
            <select
              value={host}
              onChange={(e) => setHost(e.target.value)}
              className="w-full bg-background border border-border rounded px-3 py-2 text-sm text-foreground"
              aria-label="Hosted by"
            >
              <option value={SERVER_HOST}>Server (no edge device)</option>
              {selectable.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} — {KIND_LABEL[d.kind ?? "gateway"] ?? "Gateway"}{d.status === "ONLINE" ? "" : " (offline)"}
                </option>
              ))}
            </select>
            <span className="block text-xs text-muted-foreground">
              Moving a camera takes effect within seconds: the old device lets it go and the new one starts on it. The
              device must be able to reach the camera on its network.
            </span>
          </label>

          {!onServer && (
            <div className="space-y-1.5">
              <span className="text-xs text-muted-foreground">What {hostDevice?.name ?? "the device"} does with its faces</span>
              <RolePicker value={role} onChange={setRole} states={hostDevice ? modeStates(hostDevice, gallery) : undefined} />
            </div>
          )}

          <div className="space-y-3">
            <label className="block space-y-1.5">
              <span className="text-xs text-muted-foreground">Stream address (RTSP)</span>
              <input value={rtsp} onChange={(e) => setRtsp(e.target.value)}
                placeholder={camera.rtsp_url ?? "rtsp://192.168.1.64:554/Streaming/Channels/101"}
                className="w-full bg-background border border-border rounded px-3 py-2 text-sm font-mono text-foreground" />
              <span className="block text-xs text-muted-foreground">
                Leave empty to keep it. Without one the device uses the maker's usual address, or asks the camera over ONVIF.
              </span>
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1.5">
                <span className="text-xs text-muted-foreground">Username</span>
                <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off"
                  className="w-full bg-background border border-border rounded px-3 py-2 text-sm text-foreground" />
              </label>
              <label className="block space-y-1.5">
                <span className="text-xs text-muted-foreground">Password</span>
                <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password"
                  placeholder="unchanged"
                  className="w-full bg-background border border-border rounded px-3 py-2 text-sm text-foreground" />
              </label>
            </div>
          </div>
        </div>

        <DialogFooter>
          <button type="button" onClick={onClose} className="px-4 py-2 text-sm border border-border rounded hover:bg-accent">Cancel</button>
          <button type="button" onClick={save} disabled={update.isPending}
            className="flex items-center gap-2 px-4 py-2 text-sm bg-primary text-primary-foreground rounded hover:opacity-90 disabled:opacity-50">
            {update.isPending && <Loader2 className="w-4 h-4 animate-spin" />}
            Save
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
