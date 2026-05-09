/**
 * Cloud Relay client helpers.
 *
 * Talks to the `relay-control` edge function for session lifecycle, and uses
 * Supabase Realtime broadcast to receive JPEG frames pushed from the local
 * gateway via `relay-publish`.
 */
import { supabase } from "@/integrations/supabase/client";

const FN_BASE = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/relay-control`;
const ANON = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string;

async function authHeaders() {
  const { data: { session } } = await supabase.auth.getSession();
  return {
    "Content-Type": "application/json",
    apikey: ANON,
    Authorization: `Bearer ${session?.access_token ?? ANON}`,
  };
}

export interface ViewerStartResult {
  viewer_session_id: string;
  stream_session_id: string;
  channel: string;
  stream_status: string;
  first_viewer: boolean;
  tier: string;
  cap: number;
}

export async function startViewer(camera_id: string, quality: "sub" | "main" = "sub"): Promise<ViewerStartResult> {
  const r = await fetch(`${FN_BASE}/viewer/start`, {
    method: "POST",
    headers: await authHeaders(),
    body: JSON.stringify({ camera_id, quality, mode: "relay",
      user_agent: typeof navigator !== "undefined" ? navigator.userAgent.slice(0, 200) : null }),
  });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error || `relay-control ${r.status}`);
  return data;
}

export async function stopViewer(viewer_session_id: string): Promise<void> {
  try {
    await fetch(`${FN_BASE}/viewer/stop`, {
      method: "POST", headers: await authHeaders(),
      body: JSON.stringify({ viewer_session_id }),
    });
  } catch {/* best-effort */}
}

export interface RelayStatus {
  gateway?: { status: string; last_seen_at: string | null; version: string | null } | null;
  stream?: {
    status: string; codec: string | null; fps: number | null; bitrate_kbps: number | null;
    last_frame_at: string | null; failover_stage: string;
  } | null;
  last_error?: { severity: string; code: string | null; message: string; created_at: string } | null;
}

export async function fetchRelayStatus(camera_id: string): Promise<RelayStatus> {
  const r = await fetch(`${FN_BASE}/viewer/status?camera_id=${camera_id}`, {
    headers: await authHeaders(),
  });
  if (!r.ok) return {};
  return r.json();
}

/** Decode a base64 JPEG payload to a Blob URL for <img>/<canvas> consumption. */
export function jpegBase64ToBlobUrl(b64: string): string {
  const bin = atob(b64);
  const len = bin.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
  return URL.createObjectURL(new Blob([bytes], { type: "image/jpeg" }));
}
