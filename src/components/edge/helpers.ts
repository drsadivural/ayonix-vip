/**
 * What the edge components share: device icons, how a camera is doing on its
 * device, the Devices tree's nodes, and reading a scan's result.
 */
import { Cpu, HardDrive, Router } from "lucide-react";
import type { CameraProbe, Gateway, GatewayCommand, InstallAction, InstallJob } from "@/hooks/useGateways";
import type { CameraRow } from "@/hooks/useCameras";
import type { CameraRunStats, DeviceHardware, EdgeKind } from "@/lib/edgeInstall";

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
      // How it is decoded, where the device says (a Raspberry Pi's hardware decoder, or software).
      const how = stats.decoder ? ` (${stats.decoder.startsWith("hardware") ? "hardware decoding" : "software decoding"})` : "";
      const note = stats.decode_note ? ` · ${stats.decode_note}` : "";
      return {
        label: `running · camera ${stats.source_fps} fps${how}${stats.fps ? ` · ${stats.fps} face searches/s` : ""}${note}`,
        tone: stats.decode_note ? "warn" : "ok",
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

/** A device's cameras in order: each NVR followed by its channels, then the others. */
export function deviceCameraRows(mine: CameraRow[]): { cam: CameraRow; depth: 0 | 1 }[] {
  const nvrs = mine.filter((c) => c.kind === "NVR");
  const ids = new Set(nvrs.map((n) => n.id));
  const out: { cam: CameraRow; depth: 0 | 1 }[] = [];
  for (const n of nvrs) {
    out.push({ cam: n, depth: 0 });
    for (const ch of mine
      .filter((c) => c.parent_camera_id === n.id && c.kind !== "NVR")
      .sort((a, b) => (a.channel_number ?? 0) - (b.channel_number ?? 0))) {
      out.push({ cam: ch, depth: 1 });
    }
  }
  for (const c of mine) if (c.kind !== "NVR" && !(c.parent_camera_id && ids.has(c.parent_camera_id))) out.push({ cam: c, depth: 0 });
  return out;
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


// ── Device jobs and camera checks (InstallProgress, CameraCheck) ─────

export type CheckStatus = "checking" | "ok" | "failed";

/** The probe's numbers as words: picture, frame rate, bitrate, time to answer. */
export function describeProbe(p: CameraProbe): { label: string; value: string }[] {
  const out: { label: string; value: string }[] = [];
  if (p.width && p.height) out.push({ label: "Picture", value: `${p.width} × ${p.height}${p.codec ? ` · ${p.codec}` : ""}` });
  if (p.fps) {
    let v = `${p.fps} fps`;
    if (p.declared_fps && Math.abs(p.declared_fps - p.fps) >= 1) v += ` (set to ${p.declared_fps})`;
    if (p.fps_source === "decoded") v += ", as the device reads it";
    out.push({ label: "Frame rate", value: v });
  }
  if (p.bitrate_kbps) {
    out.push({ label: "Bitrate", value: p.bitrate_kbps >= 1000 ? `${(p.bitrate_kbps / 1000).toFixed(1)} Mbit/s` : `${p.bitrate_kbps} kbit/s` });
  }
  if (typeof p.connect_ms === "number") out.push({ label: "Answers in", value: `${(p.connect_ms / 1000).toFixed(1)} s` });
  return out;
}

/** Why a check failed, in words (an agent too old for the check says so). */
export function checkError(cmd: GatewayCommand | undefined): string | null {
  if (!cmd || cmd.status !== "ERROR") return null;
  const e = cmd.error || "The check failed";
  if (/unknown command type/i.test(e)) {
    return "This device's agent is too old to check cameras: update it (Modify → Update the agent), then check again.";
  }
  return e;
}

/** Whether the job is over, for the caller's buttons: done well, or not. */
export function installOutcome(action: InstallAction, job: InstallJob | null | undefined, startError: string | null): "running" | "done" | "failed" {
  if (startError || job?.state === "failed") return "failed";
  if (!job || job.state !== "succeeded") return "running";
  if (action === "install" && job.kept_pairing) return "failed";
  if (action === "install" && job.gateway?.status !== "ONLINE") return "running";
  return "done";
}

/** Why an install did not add its device, in words. */
export function installProblem(job: InstallJob | null | undefined, startError: string | null): string | null {
  if (startError) return startError;
  if (job?.error) return job.error;
  if (job?.kept_pairing) {
    return `The agent is installed, but ${job.host} was already paired with a server and kept that pairing. ` +
      "If it is not in your list, sign in to it and run sudo ayonix-gateway unpair, then add it again.";
  }
  return null;
}

const CODEC: Record<string, string> = { h264: "H.264", hevc: "H.265" };
/** One 1080p30 camera, in megapixels a second: how decoders' room is told. */
const P1080_30 = (1920 * 1080 * 30) / 1e6;

/** What a device has for video and faces, in a line, and what it says needs doing. */
export function hardwareSummary(hw: DeviceHardware | undefined | null): { line: string; notes: string[] } | null {
  if (!hw || hw.error) return null;
  const parts: string[] = [];
  if (hw.board) parts.push(hw.board);
  if (hw.neon) parts.push("NEON");
  const decoders = (hw.decoders ?? []).filter((d) => d.used);
  if (decoders.length) {
    const each = decoders.map((d) => {
      const use = hw.decoding?.[d.codec];
      const name = `${CODEC[d.codec] ?? d.codec}${d.max_size ? ` (up to ${d.max_size.replace("x", "×")})` : ""}`;
      if (!use || !use.budget_mpx) return name;
      return `${name} ${Math.round((use.used_mpx / P1080_30) * 10) / 10} of ${Math.round(use.budget_mpx / P1080_30)} 1080p30 streams`;
    });
    parts.push(`hardware video decoding: ${each.join(", ")}`);
  } else if ((hw.decoders ?? []).length) {
    parts.push("hardware video decoders not in use");
  }
  const accel = hw.accelerators ?? [];
  parts.push(accel.length
    ? `AI accelerator: ${accel.map((a) => `${a.name}${a.tops ? ` (${a.tops} TOPS)` : ""}`).join(", ")}`
    : "no AI accelerator");
  return { line: parts.join(" · "), notes: hw.notes ?? [] };
}
