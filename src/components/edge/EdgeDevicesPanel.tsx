/**
 * The company's devices (AI boxes, NVRs, gateways): their state, what they
 * can do, and the cameras each one runs, with how each camera is doing.
 * Each device can be renamed (the pencil), modified, removed, and given
 * cameras; each camera renamed, checked (a snapshot, its frame rate and
 * bitrate), edited and removed.
 */
import { useState, type KeyboardEvent } from "react";
import { Wifi, WifiOff, Radar, Pencil, X, Router, Check, Settings2, Trash2, Camera, HardDrive } from "lucide-react";
import { toast } from "sonner";
import { useUpdateGateway, useUpdateEdgeCamera, type Gateway } from "@/hooks/useGateways";
import { useDeleteCamera, type CameraRow } from "@/hooks/useCameras";
import { KIND_LABEL, PLATFORM_LABEL, ROLE_INFO, deviceRoles, type EdgeKind } from "@/lib/edgeInstall";
import { KIND_ICON, cameraState, deviceCameraRows } from "./helpers";
import { AgentUpdateButton } from "./AgentUpdateButton";


const TONE: Record<string, string> = {
  ok: "bg-success",
  warn: "bg-warning",
  bad: "bg-destructive",
  idle: "bg-muted-foreground/40",
};

interface Props {
  devices: Gateway[];
  cameras: CameraRow[];
  isLoading: boolean;
  highlight?: string | null;
  canManage: boolean;
  onScan: (d: Gateway) => void;
  onEditCamera: (c: CameraRow) => void;
  onModify?: (d: Gateway) => void;
  /** Modify, opened to update an agent too old to update itself (with the device's password). */
  onUpdateWithPassword?: (d: Gateway) => void;
  onRemove?: (d: Gateway) => void;
  onCheckCamera?: (c: CameraRow) => void;
  /** Add an NVR to the device: its channels over ONVIF. */
  onAddNvr?: (d: Gateway) => void;
}

/** A name that edits in place: the pencil opens it, Enter saves, Escape leaves it. */
function InlineName({ value, label, canEdit, onSave, className }: {
  value: string;
  label: string;
  canEdit: boolean;
  onSave: (name: string) => void;
  className?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const save = () => {
    const name = draft.trim();
    setEditing(false);
    if (name && name !== value) onSave(name);
  };
  const keys = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") save();
    if (e.key === "Escape") setEditing(false);
  };
  if (editing) {
    return (
      <span className="flex items-center gap-1.5">
        <input value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={keys} autoFocus maxLength={100}
          aria-label={`New name for ${value}`}
          className="w-48 rounded border border-border bg-background px-2 py-1 text-sm text-foreground" />
        <button type="button" onClick={save} aria-label="Save the name" className="rounded p-1 hover:bg-accent">
          <Check className="h-3.5 w-3.5 text-success" />
        </button>
        <button type="button" onClick={() => setEditing(false)} aria-label="Cancel" className="rounded p-1 hover:bg-accent">
          <X className="h-3.5 w-3.5 text-muted-foreground" />
        </button>
      </span>
    );
  }
  return (
    <span className={`group inline-flex min-w-0 items-center gap-1.5 ${className ?? ""}`}>
      <span className="truncate">{value}</span>
      {canEdit && (
        <button type="button" onClick={() => { setDraft(value); setEditing(true); }} aria-label={`Rename ${label}`}
          title="Rename" className="rounded p-0.5 text-muted-foreground opacity-60 hover:bg-accent hover:opacity-100 group-hover:opacity-100">
          <Pencil className="h-3 w-3" />
        </button>
      )}
    </span>
  );
}

const ACTION = "flex items-center gap-1.5 px-2.5 py-1.5 text-xs border border-border rounded hover:bg-accent";
const ICON_ACTION = "p-1 rounded hover:bg-accent";

export function EdgeDevicesPanel({
  devices, cameras, isLoading, highlight, canManage, onScan, onEditCamera, onModify, onUpdateWithPassword, onRemove, onCheckCamera, onAddNvr,
}: Props) {
  const updateGw = useUpdateGateway();
  const updateCam = useUpdateEdgeCamera();
  const deleteCam = useDeleteCamera();

  const renameDevice = (gw: Gateway, name: string) =>
    updateGw.mutate({ id: gw.id, name }, { onSuccess: () => toast.success(`Renamed to ${name}`), onError: (e) => toast.error(e.message) });
  const renameCamera = (c: CameraRow, name: string) =>
    updateCam.mutate({ id: c.id, name }, { onSuccess: () => toast.success(`Renamed to ${name}`) });
  const removeCamera = (c: CameraRow) => {
    const what = c.kind === "NVR" ? `the NVR ${c.name} and its channels` : `the camera ${c.name}`;
    if (confirm(`Remove ${what}? Past events stay.`)) deleteCam.mutate(c.id);
  };

  return (
    <div className="glass-card rounded overflow-hidden max-w-5xl">
      <div className="px-6 py-5 border-b border-border/30">
        <p className="text-sm text-foreground">Devices</p>
        <p className="text-xs text-muted-foreground mt-0.5">
          {devices.length} device{devices.length === 1 ? "" : "s"} · {cameras.filter((c) => c.gateway_id).length} cameras on devices
        </p>
      </div>
      <div className="px-6 py-5 space-y-3">
        {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
        {!isLoading && devices.length === 0 && (
          <p className="text-sm text-muted-foreground text-center py-8">No devices yet. Add an NVR or AI box above.</p>
        )}
        {devices.map((gw) => {
          const online = gw.status === "ONLINE";
          const kind = (gw.kind ?? "gateway") as EdgeKind;
          const Icon = KIND_ICON[kind] ?? Router;
          const roles = deviceRoles(gw.capabilities);
          const det = gw.capabilities?.detector;
          const eng = gw.capabilities?.engine;
          const mine = cameras.filter((c) => c.gateway_id === gw.id);
          return (
            <div
              key={gw.id}
              id={`device-${gw.id}`}
              className={`border rounded p-4 space-y-3 ${highlight === gw.id ? "border-primary" : "border-border/30"}`}
            >
              <div className="flex items-start justify-between gap-4">
                <div className="flex items-start gap-3 min-w-0">
                  <Icon className="w-5 h-5 text-muted-foreground mt-0.5 flex-shrink-0" strokeWidth={1.5} />
                  <div className="min-w-0">
                    <p className="text-sm text-foreground flex items-center gap-2">
                      <InlineName value={gw.name} label={gw.name} canEdit={canManage && gw.status !== "REVOKED"} onSave={(n) => renameDevice(gw, n)} />
                      <span className="text-10 px-1.5 py-0.5 rounded border border-border/50 text-muted-foreground uppercase tracking-wider">
                        {KIND_LABEL[kind] ?? kind}
                      </span>
                      <AgentUpdateButton device={gw} showLabel onNeedsPassword={onUpdateWithPassword ?? onModify} />
                    </p>
                    <p className="text-xs text-muted-foreground mt-0.5 flex items-center gap-1.5 flex-wrap">
                      {online ? <Wifi className="w-3.5 h-3.5 text-success" /> : <WifiOff className="w-3.5 h-3.5" />}
                      {online ? "Online" : gw.status === "REVOKED" ? "Revoked" : "Offline"}
                      {gw.address && ` · ${gw.address}`}
                      {gw.platform && ` · ${PLATFORM_LABEL[gw.platform] ?? gw.platform}`}
                      {gw.hostname && ` · ${gw.hostname}`}
                      {gw.version && ` · v${gw.version}`}
                      {gw.last_seen_at && ` · last seen ${new Date(gw.last_seen_at).toLocaleString()}`}
                    </p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {roles.length
                        ? `Can do: ${roles.map((r) => ROLE_INFO[r].label).join(" · ")}`
                        : det?.detail
                          ? `Face processing: ${det.detail}`
                          : "Face processing: not reported yet"}
                      {eng?.state && eng.state !== "ready" && eng.state !== "none" && ` · engine ${eng.state}${eng.detail ? ` (${eng.detail})` : ""}`}
                      {eng?.state === "ready" && eng.model_version && ` · engine ${eng.model_version}`}
                    </p>
                    {gw.stats?.config_error && (
                      <p className="text-xs text-destructive mt-0.5">Could not read its settings: {gw.stats.config_error}</p>
                    )}
                  </div>
                </div>
                {canManage && (
                  <div className="flex flex-wrap items-center justify-end gap-1.5 flex-shrink-0">
                    {gw.status !== "REVOKED" && (
                      <>
                        <button type="button" onClick={() => onScan(gw)} className={ACTION}>
                          <Radar className="w-3.5 h-3.5" /> Add cameras
                        </button>
                        {onAddNvr && (
                          <button type="button" onClick={() => onAddNvr(gw)} className={ACTION}>
                            <HardDrive className="w-3.5 h-3.5" /> Add NVR
                          </button>
                        )}
                        {onModify && (
                          <button type="button" onClick={() => onModify(gw)} className={ACTION}>
                            <Settings2 className="w-3.5 h-3.5" /> Modify
                          </button>
                        )}
                      </>
                    )}
                    {onRemove && (
                      <button type="button" onClick={() => onRemove(gw)} className={`${ACTION} text-destructive border-destructive/40 hover:bg-destructive/10`}>
                        <Trash2 className="w-3.5 h-3.5" /> Remove
                      </button>
                    )}
                  </div>
                )}
              </div>

              {mine.length > 0 && (
                <div className="border-t border-border/20 pt-2 space-y-1">
                  {deviceCameraRows(mine).map(({ cam: c, depth }) => {
                    if (c.kind === "NVR") {
                      const count = mine.filter((x) => x.parent_camera_id === c.id).length;
                      return (
                        <div key={c.id} className="flex items-center gap-3 text-xs py-1" data-testid="device-nvr">
                          <HardDrive className="w-3.5 h-3.5 flex-shrink-0 text-brand" strokeWidth={1.5} />
                          <InlineName value={c.name} label={c.name} canEdit={canManage} onSave={(n) => renameCamera(c, n)}
                            className="text-foreground max-w-[40%]" />
                          <span className="text-muted-foreground truncate flex-1">
                            NVR{c.vendor ? ` · ${c.vendor}` : ""}{c.ip ? ` · ${c.ip}` : ""} · {count} channel{count === 1 ? "" : "s"}
                          </span>
                          {canManage && (
                            <button type="button" onClick={() => removeCamera(c)} className={ICON_ACTION} aria-label={`Remove ${c.name}`} title="Remove the NVR and its channels">
                              <Trash2 className="w-3.5 h-3.5 text-destructive/80" />
                            </button>
                          )}
                        </div>
                      );
                    }
                    const st = cameraState(gw.stats?.cameras?.[c.id], online);
                    return (
                      <div key={c.id} className={`flex items-center gap-3 text-xs py-1 ${depth ? "pl-6" : ""}`}>
                        <span className={`w-2 h-2 rounded-full flex-shrink-0 ${TONE[st.tone]}`} />
                        <InlineName value={c.name} label={c.name} canEdit={canManage} onSave={(n) => renameCamera(c, n)}
                          className="text-foreground max-w-[40%]" />
                        {c.edge_role && (
                          <span className="px-1.5 py-0.5 rounded bg-primary/10 text-primary text-10 tracking-wider" title={ROLE_INFO[c.edge_role].label}>
                            {ROLE_INFO[c.edge_role].short}
                          </span>
                        )}
                        <span className="text-muted-foreground truncate flex-1">{st.label}</span>
                        {canManage && (
                          <span className="flex items-center gap-0.5 flex-shrink-0">
                            {onCheckCamera && (
                              <button type="button" onClick={() => onCheckCamera(c)} className={ICON_ACTION} aria-label={`Check ${c.name}`}
                                title="Check: a snapshot, its frame rate and bitrate">
                                <Camera className="w-3.5 h-3.5 text-muted-foreground" />
                              </button>
                            )}
                            <button type="button" onClick={() => onEditCamera(c)} className={ICON_ACTION} aria-label={`Edit ${c.name}`} title="Edit">
                              <Settings2 className="w-3.5 h-3.5 text-muted-foreground" />
                            </button>
                            <button type="button" onClick={() => removeCamera(c)} className={ICON_ACTION} aria-label={`Remove ${c.name}`} title="Remove">
                              <Trash2 className="w-3.5 h-3.5 text-destructive/80" />
                            </button>
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
