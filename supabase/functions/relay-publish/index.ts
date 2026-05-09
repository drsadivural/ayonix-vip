/**
 * relay-publish — Gateway → Cloud frame ingress.
 *
 * The local gateway POSTs JPEG frames here over HTTPS. We authenticate the
 * gateway via its existing X-Gateway-Token, enforce a per-tenant daily egress
 * budget (Phase 1 caps based on subscription tier), and rebroadcast the frame
 * to the Realtime channel `cam:{camera_id}` so subscribed browsers can render
 * it on a <canvas>.
 *
 * Body (JSON):
 *   { camera_id: uuid, jpeg_b64: string, seq: number, ts: number,
 *     codec?: string, width?: number, height?: number, fps?: number }
 *
 * The endpoint also keeps `camera_stream_sessions.last_frame_at` fresh and
 * counts bytes against `relay_viewer_sessions` rows for the camera so the UI
 * can surface remaining quota.
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-gateway-token",
};

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;

const sb = createClient(SUPABASE_URL, SERVICE_KEY);

/** GB/day per tier. unlimited = -1. */
const TIER_DAILY_GB: Record<string, number> = {
  free: 1,
  trial: 1,
  starter: 10,
  pro: 100,
  business: 500,
  enterprise: -1,
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

async function hashToken(token: string): Promise<string> {
  const data = new TextEncoder().encode(token);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function authenticateGateway(req: Request) {
  const tok = req.headers.get("x-gateway-token") ||
    (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!tok) return null;
  const hashed = await hashToken(tok);
  const { data: tk } = await sb.from("gateway_tokens")
    .select("gateway_id, revoked_at").eq("token_hash", hashed).maybeSingle();
  if (!tk || tk.revoked_at) return null;
  const { data: gw } = await sb.from("gateways")
    .select("id, tenant_id").eq("id", tk.gateway_id).maybeSingle();
  return gw ?? null;
}

/** Today's bytes already streamed for this tenant. */
async function tenantEgressTodayBytes(tenant_id: string): Promise<number> {
  const since = new Date(); since.setUTCHours(0, 0, 0, 0);
  const { data } = await sb.from("relay_viewer_sessions")
    .select("bytes_sent")
    .eq("tenant_id", tenant_id)
    .gte("started_at", since.toISOString());
  return (data ?? []).reduce((a, r) => a + (Number(r.bytes_sent) || 0), 0);
}

/** Resolve tenant subscription tier. */
async function tenantTier(tenant_id: string): Promise<string> {
  const { data: sub } = await sb.from("tenant_subscriptions")
    .select("billing_plan_id, status")
    .eq("tenant_id", tenant_id)
    .order("created_at", { ascending: false })
    .limit(1).maybeSingle();
  if (!sub) return "free";
  const { data: plan } = await sb.from("billing_plans")
    .select("code").eq("id", sub.billing_plan_id).maybeSingle();
  return (plan?.code || "free").toLowerCase();
}

async function broadcast(topic: string, event: string, payload: unknown) {
  // Supabase Realtime broadcast REST endpoint.
  const r = await fetch(`${SUPABASE_URL}/realtime/v1/api/broadcast`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
    },
    body: JSON.stringify({ messages: [{ topic, event, payload, private: false }] }),
  });
  if (!r.ok) {
    const txt = await r.text().catch(() => "");
    throw new Error(`broadcast ${r.status}: ${txt}`);
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/relay-publish/, "");

  // Health probe used by the gateway on startup.
  if (path === "/health" || path === "" || path === "/") {
    return json({ ok: true, service: "relay-publish" });
  }

  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);

  const gw = await authenticateGateway(req);
  if (!gw) return json({ error: "Unauthorized" }, 401);

  let body: any;
  try { body = await req.json(); } catch { return json({ error: "invalid json" }, 400); }

  const { camera_id, jpeg_b64, seq, ts, codec, width, height, fps,
    session_id, status, decoded_fps, bitrate_kbps } = body || {};

  // ---- Status-only updates (RTSP_CONNECTED, FRAMES_DECODED, FAILED) ----
  if (status && session_id) {
    const upd: Record<string, unknown> = { status };
    if (codec) upd.codec = codec;
    if (decoded_fps != null) upd.fps = Math.round(decoded_fps);
    if (bitrate_kbps != null) upd.bitrate_kbps = bitrate_kbps;
    if (status === "frames_decoded") upd.last_frame_at = new Date().toISOString();
    await sb.from("camera_stream_sessions").update(upd).eq("id", session_id);
    if (status === "failed" || status === "rtsp_failed") {
      await sb.from("stream_errors").insert({
        tenant_id: gw.tenant_id, gateway_id: gw.id, camera_id,
        stream_session_id: session_id, severity: "error", source: "gateway",
        code: body.code || "stream_failed", message: body.message || "Stream failed",
        context: body.context || {},
      });
    }
    return json({ ok: true });
  }

  if (!camera_id || !jpeg_b64) return json({ error: "camera_id + jpeg_b64 required" }, 400);

  // Verify camera belongs to gateway's tenant.
  const { data: cam } = await sb.from("cameras")
    .select("id, tenant_id").eq("id", camera_id).maybeSingle();
  if (!cam || cam.tenant_id !== gw.tenant_id) {
    return json({ error: "camera not in tenant" }, 403);
  }

  // ---- Egress cap enforcement ----
  const tier = await tenantTier(gw.tenant_id);
  const capGb = TIER_DAILY_GB[tier] ?? 1;
  if (capGb > 0) {
    const usedBytes = await tenantEgressTodayBytes(gw.tenant_id);
    if (usedBytes >= capGb * 1024 * 1024 * 1024) {
      return json({ error: "daily_egress_cap_reached", tier, cap_gb: capGb }, 429);
    }
  }

  // ---- Broadcast frame ----
  const frameBytes = Math.floor(jpeg_b64.length * 0.75); // base64 → bytes
  try {
    await broadcast(`cam:${camera_id}`, "frame", {
      camera_id, seq: seq ?? 0, ts: ts ?? Date.now(),
      codec: codec || "mjpeg", width, height, fps,
      jpeg_b64,
    });
  } catch (e) {
    return json({ error: `broadcast_failed: ${(e as Error).message}` }, 502);
  }

  // ---- Touch active stream session + bill bytes to active viewers ----
  if (session_id) {
    await sb.from("camera_stream_sessions")
      .update({ last_frame_at: new Date().toISOString() })
      .eq("id", session_id);
  }
  // Distribute bytes equally to all active viewer sessions for this camera.
  const { data: viewers } = await sb.from("relay_viewer_sessions")
    .select("id, bytes_sent, frames_sent")
    .eq("camera_id", camera_id).is("ended_at", null);
  if (viewers && viewers.length) {
    const perViewer = Math.ceil(frameBytes / viewers.length);
    await Promise.all(viewers.map((v: any) =>
      sb.from("relay_viewer_sessions").update({
        bytes_sent: (Number(v.bytes_sent) || 0) + perViewer,
        frames_sent: (Number(v.frames_sent) || 0) + 1,
      }).eq("id", v.id)
    ));
  }

  return json({ ok: true, viewers: viewers?.length ?? 0 });
});
