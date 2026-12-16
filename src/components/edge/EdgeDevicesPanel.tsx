/**
 * The company's devices (AI boxes, NVRs, gateways): their state, what they
 * can do, and the cameras each one runs, with how each camera is doing.
 */
import { useState } from "react";
import { Wifi, WifiOff, Radar, Pencil, X, Router } from "lucide-react";
import { useRenameGateway, useRevokeGateway, type Gateway } from "@/hooks/useGateways";
import type { CameraRow } from "@/hooks/useCameras";
import { KIND_LABEL, PLATFORM_LABEL, ROLE_INFO, deviceRoles, type EdgeKind } from "@/lib/edgeInstall";
import { KIND_ICON, cameraState } from "./helpers";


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
}

export function EdgeDevicesPanel({ devices, cameras, isLoading, highlight, canManage, onScan, onEditCamera }: Props) {
  const renameGw = useRenameGateway();
  const revokeGw = useRevokeGateway();
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");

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
                    {renaming === gw.id ? (
                      <div className="flex items-center gap-2">
                        <input value={renameValue} onChange={(e) => setRenameValue(e.target.value)} autoFocus
                          className="bg-background border border-border rounded px-2 py-1 text-sm text-foreground w-48"
                          onKeyDown={(e) => {
                            if (e.key === "Enter") { renameGw.mutate({ id: gw.id, name: renameValue }); setRenaming(null); }
                            if (e.key === "Escape") setRenaming(null);
                          }} />
                        <button type="button" onClick={() => setRenaming(null)} aria-label="Cancel"><X className="w-3.5 h-3.5 text-muted-foreground" /></button>
                      </div>
                    ) : (
                      <p className="text-sm text-foreground flex items-center gap-2">
                        {gw.name}
                        <span className="text-10 px-1.5 py-0.5 rounded border border-border/50 text-muted-foreground uppercase tracking-wider">
                          {KIND_LABEL[kind] ?? kind}
                        </span>
                      </p>
                    )}
                    <p className="text-xs text-muted-foreground mt-0.5 flex items-center gap-1.5 flex-wrap">
                      {online ? <Wifi className="w-3.5 h-3.5 text-success" /> : <WifiOff className="w-3.5 h-3.5" />}
                      {online ? "Online" : gw.status === "REVOKED" ? "Revoked" : "Offline"}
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
                {canManage && gw.status !== "REVOKED" && (
                  <div className="flex items-center gap-1 flex-shrink-0">
                    <button type="button" onClick={() => onScan(gw)}
                      className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs border border-border rounded hover:bg-accent">
                      <Radar className="w-3.5 h-3.5" /> Cameras
                    </button>
                    <button type="button" onClick={() => { setRenaming(gw.id); setRenameValue(gw.name); }}
                      className="px-2 py-1 text-xs text-muted-foreground hover:text-foreground">Rename</button>
                    <button type="button"
                      onClick={() => { if (confirm(`Revoke ${gw.name}? It will no longer be able to connect.`)) revokeGw.mutate(gw.id); }}
                      className="px-2 py-1 text-xs text-destructive hover:text-destructive/80">Revoke</button>
                  </div>
                )}
              </div>

              {mine.length > 0 && (
                <div className="border-t border-border/20 pt-2 space-y-1">
                  {mine.map((c) => {
                    const st = cameraState(gw.stats?.cameras?.[c.id], online);
                    return (
                      <div key={c.id} className="flex items-center gap-3 text-xs py-1">
                        <span className={`w-2 h-2 rounded-full flex-shrink-0 ${TONE[st.tone]}`} />
                        <span className="text-foreground min-w-0 truncate">{c.name}</span>
                        {c.edge_role && (
                          <span className="px-1.5 py-0.5 rounded bg-primary/10 text-primary text-10 tracking-wider" title={ROLE_INFO[c.edge_role].label}>
                            {ROLE_INFO[c.edge_role].short}
                          </span>
                        )}
                        <span className="text-muted-foreground truncate flex-1">{st.label}</span>
                        {canManage && (
                          <button type="button" onClick={() => onEditCamera(c)} className="p-1 hover:bg-accent rounded" aria-label={`Edit ${c.name}`}>
                            <Pencil className="w-3.5 h-3.5 text-muted-foreground" />
                          </button>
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
