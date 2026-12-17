/**
 * Live view relay client (browser side).
 *
 * - Talks to the relay: the server's own (deploy/tencent/relay, named in
 *   /env.js) or the hosted service's `ayonix-relay-edge` Cloudflare Worker.
 * - Mints a viewer session via REST, then opens a binary WSS to receive frames.
 * - Frame wire format documented in `cloudflare/relay-edge/README.md`:
 *     [u32 ts_ms LE][u32 seq LE][u16 fps LE][u16 codec_len LE][codec][JPEG]
 * - A camera on an AI box also sends, ahead of a frame, the faces in it:
 *     {"type": "faces", "seq": n, "size": [w, h], "faces": [{box, kind, name?, confidence?}]}
 */
import { supabase } from "@/integrations/supabase/client";
import { RELAY_URL } from "@/lib/backend";

/** Resolve the relay's base URL. Order:
 *  1. localStorage `ayonix.relayWorkerUrl` (operator override)
 *  2. the server's own relay (/env.js, relayUrl)
 *  3. VITE_RELAY_WORKER_URL build-time
 *  4. fallback workers.dev URL  */
export function getRelayWorkerUrl(): string {
  try {
    const ls = localStorage.getItem("ayonix.relayWorkerUrl");
    if (ls) return ls.replace(/\/$/, "");
  } catch {}
  if (RELAY_URL) return RELAY_URL;
  const env = (import.meta as any).env?.VITE_RELAY_WORKER_URL as string | undefined;
  if (env) return env.replace(/\/$/, "");
  return "https://ayonix-relay-edge.ayonix-official-account.workers.dev";
}

export function setRelayWorkerUrl(url: string) {
  if (url) localStorage.setItem("ayonix.relayWorkerUrl", url.replace(/\/$/, ""));
  else localStorage.removeItem("ayonix.relayWorkerUrl");
}

async function authHeaders(): Promise<HeadersInit> {
  const { data: { session } } = await supabase.auth.getSession();
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${session?.access_token ?? ""}`,
  };
}

export interface ViewerStartResult {
  viewer_session_id: string;
  stream_session_id: string;
  stream_token: string;
  ws_path: string;
  first_viewer: boolean;
}

export async function startViewer(camera_id: string, quality: "sub" | "main" = "main")
  : Promise<ViewerStartResult> {
  const r = await fetch(`${getRelayWorkerUrl()}/v1/viewer/start`, {
    method: "POST", headers: await authHeaders(),
    body: JSON.stringify({ camera_id, quality }),
  });
  const data = await r.json();
  if (!r.ok) throw new Error(data?.error || `relay ${r.status}`);
  return data;
}

export async function stopViewer(viewer_session_id: string, camera_id?: string): Promise<void> {
  try {
    await fetch(`${getRelayWorkerUrl()}/v1/viewer/stop`, {
      method: "POST", headers: await authHeaders(),
      body: JSON.stringify({ viewer_session_id, camera_id }),
    });
  } catch { /* best-effort */ }
}

export interface RelayState {
  /** Whether the device that reaches the camera is connected (the server's relay says). */
  device_connected?: boolean;
  camera_id: string | null;
  tenant_id: string | null;
  gateway_id: string | null;
  stream_session_id: string | null;
  status: string;
  failover_stage: string;
  source_fps: number;
  last_frame_at: number;
  last_error: { code: string; message: string; at: number } | null;
  viewers: number;
}

export async function fetchRelayState(camera_id: string): Promise<RelayState | null> {
  try {
    const r = await fetch(`${getRelayWorkerUrl()}/v1/viewer/status?camera_id=${camera_id}`, {
      headers: await authHeaders(),
    });
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; }
}

/** Decode the binary frame envelope. Returns the JPEG slice + header fields. */
export interface DecodedFrame {
  ts_ms: number; seq: number; fps: number; codec: string; jpeg: Uint8Array;
}
export function decodeFrame(buf: ArrayBuffer): DecodedFrame | null {
  if (buf.byteLength < 12) return null;
  const view = new DataView(buf);
  const ts_ms = view.getUint32(0, true);
  const seq = view.getUint32(4, true);
  const fps = view.getUint16(8, true);
  const codec_len = view.getUint16(10, true);
  if (12 + codec_len > buf.byteLength) return null;
  const codec = new TextDecoder().decode(new Uint8Array(buf, 12, codec_len));
  const jpeg = new Uint8Array(buf, 12 + codec_len);
  return { ts_ms, seq, fps, codec, jpeg };
}

/**
 * How old a frame is, in ms. Its stamp is the sender's clock in ms, cut to
 * 32 bits (the envelope's u32), so it is compared on the same terms; null
 * when the two clocks disagree too much for the answer to mean anything.
 */
export function frameLatency(tsMs: number, now = Date.now()): number | null {
  const wrap = 2 ** 32;
  const age = (((now % wrap) - tsMs) % wrap + wrap) % wrap;
  return age < 60_000 ? age : null;
}

/** Open the viewer WSS. Caller is responsible for `socket.close()` on cleanup. */
export function openViewerSocket(ws_path: string): WebSocket {
  const base = getRelayWorkerUrl().replace(/^https:/, "wss:").replace(/^http:/, "ws:");
  return new WebSocket(`${base}${ws_path}`);
}

/** A face in a frame, as the device that reads the camera saw it. */
export interface FrameFace {
  box: [number, number, number, number];
  /** "match": recognised (name, confidence); "unknown": nobody matched; "pending": not yet known. */
  kind: "match" | "unknown" | "pending";
  name?: string;
  confidence?: number;
  track?: number;
}

export interface FrameFaces {
  seq: number;
  size: [number, number];
  faces: FrameFace[];
}

/** A `faces` message, checked; null for anything else. */
export function parseFaces(msg: unknown): FrameFaces | null {
  const m = msg as { type?: unknown; seq?: unknown; size?: unknown; faces?: unknown } | null;
  if (!m || m.type !== "faces" || typeof m.seq !== "number" || !Array.isArray(m.size) || !Array.isArray(m.faces)) return null;
  const [w, h] = m.size as unknown[];
  if (typeof w !== "number" || typeof h !== "number" || w <= 0 || h <= 0) return null;
  const faces: FrameFace[] = [];
  for (const f of m.faces.slice(0, 64) as Record<string, unknown>[]) {
    const box = f?.box;
    if (!Array.isArray(box) || box.length !== 4 || !box.every((v) => typeof v === "number" && Number.isFinite(v))) continue;
    const kind = f.kind === "match" || f.kind === "unknown" ? f.kind : "pending";
    faces.push({
      box: box as [number, number, number, number],
      kind,
      name: typeof f.name === "string" ? f.name.slice(0, 80) : undefined,
      confidence: typeof f.confidence === "number" ? f.confidence : undefined,
    });
  }
  return { seq: m.seq, size: [w, h], faces };
}

/** What a face's box says: the name and confidence, "Unknown", or nothing yet. */
export function faceLabel(f: FrameFace): string | null {
  if (f.kind === "match") {
    const pct = typeof f.confidence === "number" ? ` ${Math.round(f.confidence * 100)}%` : "";
    return `${f.name || "Recognised"}${pct}`;
  }
  return f.kind === "unknown" ? "Unknown" : null;
}

export const FACE_COLORS: Record<FrameFace["kind"], string> = {
  match: "#22c55e",
  unknown: "#f59e0b",
  pending: "rgba(255, 255, 255, 0.75)",
};

/** Draw the faces' boxes and names over a frame drawn at `width` x `height`. */
export function drawFaces(ctx: CanvasRenderingContext2D, faces: FrameFaces, width: number, height: number): void {
  const sx = width / faces.size[0];
  const sy = height / faces.size[1];
  const line = Math.max(2, Math.round(width / 400));
  const fontPx = Math.max(12, Math.round(width / 55));
  ctx.save();
  ctx.lineWidth = line;
  ctx.font = `600 ${fontPx}px system-ui, sans-serif`;
  ctx.textBaseline = "top";
  for (const f of faces.faces) {
    const [x, y, w, h] = [f.box[0] * sx, f.box[1] * sy, f.box[2] * sx, f.box[3] * sy];
    const color = FACE_COLORS[f.kind];
    ctx.strokeStyle = color;
    ctx.strokeRect(x, y, w, h);
    const label = faceLabel(f);
    if (!label) continue;
    const pad = Math.round(fontPx / 3);
    const tw = ctx.measureText(label).width + pad * 2;
    const th = fontPx + pad * 2;
    // Above the box, or below it at the top of the picture.
    const ty = y - th >= 0 ? y - th : Math.min(y + h, height - th);
    ctx.fillStyle = color;
    ctx.fillRect(x - line / 2, ty, tw, th);
    ctx.fillStyle = f.kind === "match" ? "#052e16" : "#1c1917";
    ctx.fillText(label, x - line / 2 + pad, ty + pad);
  }
  ctx.restore();
}
