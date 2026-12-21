/**
 * Adding an NVR with the channels chosen from its check (gateway-api POST
 * /nvrs): what the console may send, read and bounded. The NVR is a camera
 * row of kind NVR (it streams nothing itself and counts against no licence);
 * each channel is a camera of its own under it, read by the same device.
 * Kept apart from the function, with nothing of Deno's, for the console's
 * tests (src/test/nvr-add.test.ts).
 */
import { pickRole } from "./edge.ts";

export const NVR_VENDORS = ["hikvision", "dahua", "onvif"] as const;
export type NvrVendor = (typeof NVR_VENDORS)[number];
export const MAX_NVR_CHANNELS = 256;

export interface NvrChannelInput {
  channel_number: number;
  name: string;
  rtsp_url: string;
  substream_url: string | null;
  edge_role: "detection" | "extraction" | "recognition" | null;
}

export interface NvrInput {
  tenantId: string;
  gatewayId: string;
  name: string;
  vendor: NvrVendor;
  model: string | null;
  serial: string | null;
  firmware: string | null;
  ip: string;
  port: number;
  username: string | null;
  password: string | null;
  channels: NvrChannelInput[];
}

const text = (x: unknown, max: number): string | null =>
  typeof x === "string" && x.trim() ? x.trim().slice(0, max) : null;

const STREAM_RE = /^(rtsps?|https?):\/\/[^\s]+$/i;
const HOST_RE = /^[A-Za-z0-9.:\-[\]]{1,253}$/;

/** The port an address's scheme uses when it names none. */
function urlPort(url: string): number {
  try {
    const u = new URL(url);
    if (u.port) return Number(u.port);
    return { "rtsp:": 554, "rtsps:": 322, "http:": 80, "https:": 443 }[u.protocol] ?? 554;
  } catch {
    return 554;
  }
}
export { urlPort as streamPort };

export function parseNvrRequest(body: unknown): NvrInput | { error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "JSON body required" };
  const b = body as Record<string, unknown>;
  const tenantId = text(b.tenant_id, 100);
  if (!tenantId) return { error: "tenant_id required" };
  const gatewayId = text(b.gateway_id, 100);
  if (!gatewayId) return { error: "gateway_id required: the device that reads the NVR" };
  const vendor = (text(b.vendor, 40)?.toLowerCase() ?? "onvif") as NvrVendor;
  if (!NVR_VENDORS.includes(vendor)) return { error: "vendor must be hikvision, dahua or onvif" };
  const name = text(b.name, 100);
  if (!name) return { error: "name required" };
  const ip = text(b.ip, 253);
  if (!ip || !HOST_RE.test(ip)) return { error: "ip must be the NVR's address" };
  const port = b.port === undefined || b.port === null || b.port === "" ? 80 : Number(b.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { error: "port must be a number from 1 to 65535" };
  if (!Array.isArray(b.channels) || b.channels.length === 0) return { error: "Choose at least one of the NVR's channels" };
  if (b.channels.length > MAX_NVR_CHANNELS) return { error: `At most ${MAX_NVR_CHANNELS} channels at a time` };
  const channels: NvrChannelInput[] = [];
  const numbers = new Set<number>();
  for (const raw of b.channels as unknown[]) {
    const c = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const n = Number(c.channel_number);
    if (!Number.isInteger(n) || n < 1 || n > 512) return { error: "Each channel needs its number (1 to 512)" };
    if (numbers.has(n)) return { error: `Channel ${n} is listed twice` };
    numbers.add(n);
    const rtsp = text(c.rtsp_url, 1000);
    if (!rtsp || !STREAM_RE.test(rtsp)) return { error: `Channel ${n} needs its stream's rtsp:// address` };
    const sub = text(c.substream_url, 1000);
    if (sub && !STREAM_RE.test(sub)) return { error: `Channel ${n}'s second stream must be an rtsp:// address` };
    if (c.edge_role != null && !pickRole(c.edge_role)) return { error: "edge_role must be detection, extraction or recognition" };
    channels.push({
      channel_number: n,
      name: text(c.name, 100) ?? `${name} CH ${n}`.slice(0, 100),
      rtsp_url: rtsp,
      substream_url: sub,
      edge_role: c.edge_role == null ? null : pickRole(c.edge_role),
    });
  }
  return {
    tenantId, gatewayId, name, vendor,
    model: text(b.model, 100), serial: text(b.serial, 100), firmware: text(b.firmware, 100),
    ip, port, username: text(b.username, 200), password: typeof b.password === "string" ? b.password.slice(0, 200) : null,
    channels: channels.sort((a, b2) => a.channel_number - b2.channel_number),
  };
}

/** A stream address as the cameras table keeps it: its login masked (the login is in camera_secrets). */
export function maskLogin(url: string | null): string | null {
  return url ? url.replace(/:\/\/([^:/@]+):([^@]+)@/, "://***:***@") : null;
}

/** The address a channel's stream is at: its own host. */
export function streamHost(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^\[|\]$/g, "") || null;
  } catch {
    return null;
  }
}
