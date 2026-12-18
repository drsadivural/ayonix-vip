/**
 * The left panel's device tree, as in a VMS: the server and every edge
 * device, each with the cameras it runs. An admin opens a camera's settings
 * by clicking it, and moves it to another device (or the server) by dragging
 * it there.
 */
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ChevronDown, ChevronRight, Search, Server } from "lucide-react";
import { toast } from "sonner";
import { useGateways, useUpdateEdgeCamera } from "@/hooks/useGateways";
import { useCameras, type CameraRow } from "@/hooks/useCameras";
import { ROLE_INFO, type EdgeKind } from "@/lib/edgeInstall";
import { KIND_ICON, buildTree, cameraState, type TreeNode } from "./helpers";
import { AgentUpdateButton } from "./AgentUpdateButton";

const DOT: Record<string, string> = {
  ok: "bg-success",
  warn: "bg-warning",
  bad: "bg-destructive",
  idle: "bg-muted-foreground/40",
};

export function DevicesTree({ canManage }: { canManage: boolean }) {
  const navigate = useNavigate();
  const { data: devices = [] } = useGateways();
  const { data: cameras = [] } = useCameras();
  const move = useUpdateEdgeCamera();
  const [query, setQuery] = useState("");
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [dropOn, setDropOn] = useState<string | null>(null);
  const nodes = useMemo(() => buildTree(devices, cameras, query), [devices, cameras, query]);

  if (devices.length === 0 && cameras.length === 0) return null;

  const toggle = (id: string) =>
    setClosed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const openCamera = (c: CameraRow) => navigate(canManage ? `/gateway?camera=${c.id}` : "/cameras");
  const openDevice = (n: TreeNode) => {
    if (canManage && n.device) navigate(`/gateway?device=${n.device.id}`);
    else toggle(n.id);
  };

  const drop = (target: TreeNode, cameraId: string) => {
    setDropOn(null);
    const cam = cameras.find((c) => c.id === cameraId);
    if (!cam) return;
    const gatewayId = target.device ? target.device.id : null;
    if ((cam.gateway_id ?? null) === gatewayId) return;
    move.mutate(
      { id: cam.id, gateway_id: gatewayId, edge_role: gatewayId ? cam.edge_role ?? "detection" : null },
      { onSuccess: () => toast.success(`${cam.name} is now hosted by ${target.name}`) },
    );
  };

  return (
    <div className="space-y-1" data-testid="devices-tree">
      <p className="px-4 py-2 text-10 text-muted-foreground tracking-[0.2em] uppercase">Devices</p>
      <div className="px-2 pb-1">
        <div className="flex items-center gap-2 px-2 py-1 rounded border border-sidebar-border bg-background/40">
          <Search className="w-3.5 h-3.5 text-muted-foreground" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Find a camera or device"
            aria-label="Find a camera or device"
            className="w-full bg-transparent text-xs text-foreground outline-none"
          />
        </div>
      </div>
      {nodes.map((n) => {
        const open = !closed.has(n.id) || !!query.trim();
        const online = n.device ? n.device.status === "ONLINE" : true;
        const Icon = n.device ? KIND_ICON[(n.device.kind ?? "gateway") as EdgeKind] ?? Server : Server;
        return (
          <div key={n.id}>
            <div
              className={`flex items-center gap-1 px-2 py-1 rounded text-xs cursor-pointer select-none ${
                dropOn === n.id ? "bg-primary/15 ring-1 ring-primary" : "hover:bg-sidebar-accent"
              }`}
              onDragOver={(e) => {
                if (!canManage) return;
                e.preventDefault();
                setDropOn(n.id);
              }}
              onDragLeave={() => setDropOn((d) => (d === n.id ? null : d))}
              onDrop={(e) => {
                e.preventDefault();
                const id = e.dataTransfer.getData("text/ayonix-camera");
                if (id) drop(n, id);
              }}
            >
              <button type="button" onClick={() => toggle(n.id)} aria-label={open ? `Collapse ${n.name}` : `Expand ${n.name}`}
                className="p-0.5 text-muted-foreground">
                {open ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
              </button>
              <Icon className={`w-3.5 h-3.5 flex-shrink-0 ${online ? "text-foreground" : "text-muted-foreground"}`} strokeWidth={1.5} />
              <button type="button" onClick={() => openDevice(n)} className="flex-1 min-w-0 text-start truncate text-foreground">
                {n.name}
              </button>
              {n.device && <AgentUpdateButton device={n.device} />}
              {n.device && <span className={`w-1.5 h-1.5 rounded-full ${online ? "bg-success" : "bg-muted-foreground/40"}`} />}
              <span className="text-10 text-muted-foreground w-5 text-end">{n.cameras.length}</span>
            </div>
            {open &&
              n.cameras.map((c) => {
                const st = n.device ? cameraState(n.device.stats?.cameras?.[c.id], online) : { tone: c.status === "ONLINE" ? "ok" : "idle", label: c.status };
                return (
                  <div
                    key={c.id}
                    draggable={canManage}
                    onDragStart={(e) => {
                      e.dataTransfer.setData("text/ayonix-camera", c.id);
                      e.dataTransfer.effectAllowed = "move";
                    }}
                    onClick={() => openCamera(c)}
                    title={`${c.name} — ${st.label}${canManage ? "\nDrag onto another device to move it" : ""}`}
                    className="flex items-center gap-1.5 ps-8 pe-2 py-0.5 rounded text-xs cursor-pointer hover:bg-sidebar-accent"
                  >
                    <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${DOT[st.tone]}`} />
                    <span className="flex-1 min-w-0 truncate text-muted-foreground">{c.name}</span>
                    {c.edge_role && n.device && (
                      <span className="text-10 px-1 rounded bg-primary/10 text-primary tracking-wider">{ROLE_INFO[c.edge_role].short}</span>
                    )}
                  </div>
                );
              })}
          </div>
        );
      })}
      {nodes.length === 0 && <p className="px-4 py-1 text-xs text-muted-foreground">Nothing matches.</p>}
    </div>
  );
}
