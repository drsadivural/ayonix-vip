/**
 * What the edge components share: device icons, how a camera is doing on its
 * device, the Devices tree's nodes, and reading a scan's result.
 */
import { Cpu, HardDrive, Router } from "lucide-react";
import type { Gateway } from "@/hooks/useGateways";
import type { CameraRow } from "@/hooks/useCameras";
import type { CameraRunStats, EdgeKind } from "@/lib/edgeInstall";

export const KIND_ICON: Record<EdgeKind, React.ElementType> = { aibox: Cpu, nvr: HardDrive, gateway: Router };

export function cameraState(stats: CameraRunStats | undefined, online: boolean): { label: string; tone: "ok" | "warn" | "bad" | "idle" } {
  if (!online) return { label: "device offline", tone: "idle" };
  if (!stats) return { label: "waiting for the device", tone: "idle" };
  if (stats.state === "running") {
    if (stats.send_error) return { label: `running · sending failed: ${stats.send_error}`, tone: "warn" };
    if (stats.fallback) return { label: `running · ${stats.fallback}`, tone: "warn" };
    // What the camera sends, when the device says (it caps live view), then
    // how often faces are looked for. Older agents report only the latter.
    if (stats.source_fps) {
      return {
        label: `running · camera ${stats.source_fps} fps${stats.fps ? ` · ${stats.fps} face searches/s` : ""}`,
        tone: "ok",
      };
    }
    return { label: `running${stats.fps ? ` · ${stats.fps} fps` : ""}`, tone: "ok" };
  }
  if (stats.state === "error") return { label: stats.last_error || "error", tone: "bad" };
  return { label: stats.state || "starting", tone: "idle" };
}

const SERVER = "server";

export interface TreeNode {
  id: string;
  name: string;
  device: Gateway | null;
  cameras: CameraRow[];
}

/** The tree's nodes: the server first, then devices by name; revoked ones left out. */
export function buildTree(devices: Gateway[], cameras: CameraRow[], query: string): TreeNode[] {
  const q = query.trim().toLowerCase();
  const match = (s: string | null | undefined) => !q || (s ?? "").toLowerCase().includes(q);
  const live = devices.filter((d) => d.status !== "REVOKED").sort((a, b) => a.name.localeCompare(b.name));
  const ids = new Set(live.map((d) => d.id));
  const nodes: TreeNode[] = [
    { id: SERVER, name: "Server", device: null, cameras: cameras.filter((c) => !c.gateway_id || !ids.has(c.gateway_id)) },
    ...live.map((d) => ({ id: d.id, name: d.name, device: d, cameras: cameras.filter((c) => c.gateway_id === d.id) })),
  ];
  return nodes
    .map((n) => (match(n.name) ? n : { ...n, cameras: n.cameras.filter((c) => match(c.name) || match(c.ip)) }))
    .filter((n) => match(n.name) || n.cameras.length > 0)
    .map((n) => ({ ...n, cameras: [...n.cameras].sort((a, b) => a.name.localeCompare(b.name)) }));
}

/** One device the gateway's HYBRID_SCAN found (gateway/service/discovery). */
export interface FoundDevice {
  id?: string;
  ip: string;
  port?: number;
  vendor?: string;
  model?: string;
  kind?: string;
  mac?: string | null;
  serial?: string | null;
  onvif_xaddr?: string | null;
  source?: string[];
}

/** The scan's result, as the device posts it. */
export function foundDevices(result: unknown): FoundDevice[] {
  const r = result as { devices?: unknown } | null;
  const list = Array.isArray(r?.devices) ? r?.devices : [];
  return (list as FoundDevice[]).filter((d) => d && typeof d.ip === "string");
}

export function cameraName(d: FoundDevice): string {
  const label = d.model && d.model !== "Camera" ? d.model : d.vendor && d.vendor !== "Unknown" ? d.vendor : "Camera";
  return `${label} ${d.ip}`.slice(0, 100);
}

