/**
 * Cloudflare Relay client (browser side).
 *
 * - Talks to the `ayonix-relay-edge` Cloudflare Worker (NOT Supabase Realtime).
 * - Mints a viewer session via REST, then opens a binary WSS to receive frames.
 * - Frame wire format documented in `cloudflare/relay-edge/README.md`:
 *     [u32 ts_ms LE][u32 seq LE][u16 fps LE][u16 codec_len LE][codec][JPEG]
 */
import { supabase } from "@/integrations/supabase/client";

/** Resolve Worker base URL. Order:
 *  1. localStorage `ayonix.relayWorkerUrl` (operator override)
 *  2. VITE_RELAY_WORKER_URL build-time
 *  3. fallback workers.dev URL  */
export function getRelayWorkerUrl(): string {
  try {
    const ls = localStorage.getItem("ayonix.relayWorkerUrl");
    if (ls) return ls.replace(/\/$/, "");
  } catch {}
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

/** Open the viewer WSS. Caller is responsible for `socket.close()` on cleanup. */
export function openViewerSocket(ws_path: string): WebSocket {
  const base = getRelayWorkerUrl().replace(/^https:/, "wss:").replace(/^http:/, "ws:");
  return new WebSocket(`${base}${ws_path}`);
}