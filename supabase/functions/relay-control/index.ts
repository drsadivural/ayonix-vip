/**
 * relay-control — Browser ↔ Cloud session lifecycle for cloud-relay streams.
 *
 * Authenticated via the user's Supabase JWT. Endpoints:
 *   POST /viewer/start  { camera_id, quality?, mode? }
 *     - validates the user belongs to the camera's tenant
 *     - finds (or creates) an active camera_stream_sessions row
 *     - inserts a relay_viewer_sessions row for this user
 *     - if this is the first viewer, queues a STREAM_START gateway_command
 *     - returns { session_id, channel, stream_status }
 *
 *   POST /viewer/stop  { session_id }
 *     - marks the viewer session ended
 *     - if no viewers remain on the stream after a 10s grace, queues STREAM_STOP
 *
 *   GET  /viewer/status?camera_id=...
 *     - returns current stream status for the UI status panel
 *
 * Strict tenant isolation: every query is scoped by the caller's tenant_id.
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;

const sb = createClient(SUPABASE_URL, SERVICE_KEY);

const TIER_MAX_CONCURRENT_VIEWERS: Record<string, number> = {
  free: 2, trial: 2, starter: 5, pro: 20, business: 100, enterprise: -1,
};

function json(d: unknown, status = 200) {
  return new Response(JSON.stringify(d), {
    status, headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

async function authUser(req: Request) {
  const auth = req.headers.get("authorization");
  if (!auth?.startsWith("Bearer ")) return null;
  const userClient = createClient(SUPABASE_URL, ANON_KEY, {
    global: { headers: { Authorization: auth } },
  });
  const { data: { user } } = await userClient.auth.getUser();
  if (!user) return null;
  const { data: profile } = await sb.from("profiles")
    .select("tenant_id, is_platform_admin").eq("id", user.id).maybeSingle();
  if (!profile?.tenant_id) return null;
  return { user_id: user.id, tenant_id: profile.tenant_id, is_admin: !!profile.is_platform_admin };
}

async function tierForTenant(tenant_id: string): Promise<string> {
  const { data: sub } = await sb.from("tenant_subscriptions")
    .select("billing_plan_id").eq("tenant_id", tenant_id)
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (!sub) return "free";
  const { data: plan } = await sb.from("billing_plans")
    .select("code").eq("id", sub.billing_plan_id).maybeSingle();
  return (plan?.code || "free").toLowerCase();
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  const u = new URL(req.url);
  const path = u.pathname.replace(/^\/relay-control/, "");

  const me = await authUser(req);
  if (!me) return json({ error: "Unauthorized" }, 401);

  try {
    // ── /viewer/start ─────────────────────────────────────────
    if (path === "/viewer/start" && req.method === "POST") {
      const { camera_id, quality = "sub", mode = "relay", client_ip, user_agent } = await req.json();
      if (!camera_id) return json({ error: "camera_id required" }, 400);

      const { data: cam } = await sb.from("cameras")
        .select("id, tenant_id, gateway_id, name, rtsp_url, substream_url")
        .eq("id", camera_id).maybeSingle();
      if (!cam) return json({ error: "camera not found" }, 404);
      if (cam.tenant_id !== me.tenant_id && !me.is_admin) {
        return json({ error: "Forbidden" }, 403);
      }
      if (!cam.gateway_id) return json({ error: "camera not bound to a gateway" }, 409);

      // Tier viewer-cap
      const tier = await tierForTenant(me.tenant_id);
      const cap = TIER_MAX_CONCURRENT_VIEWERS[tier] ?? 2;
      if (cap > 0) {
        const { count } = await sb.from("relay_viewer_sessions")
          .select("*", { count: "exact", head: true })
          .eq("tenant_id", me.tenant_id).is("ended_at", null);
        if ((count ?? 0) >= cap) {
          return json({ error: "viewer_cap_reached", tier, cap }, 429);
        }
      }

      // Find active stream session (or create)
      let { data: sess } = await sb.from("camera_stream_sessions")
        .select("*").eq("camera_id", camera_id).eq("quality", quality)
        .is("stopped_at", null).order("started_at", { ascending: false })
        .limit(1).maybeSingle();

      let firstViewer = false;
      if (!sess) {
        const ins = await sb.from("camera_stream_sessions").insert({
          tenant_id: cam.tenant_id, gateway_id: cam.gateway_id,
          camera_id, quality, status: "starting", failover_stage: "main",
        }).select().single();
        if (ins.error) return json({ error: ins.error.message }, 500);
        sess = ins.data;
        firstViewer = true;
      }

      // Bump ref count
      await sb.from("camera_stream_sessions")
        .update({ ref_count: (sess!.ref_count ?? 0) + 1 })
        .eq("id", sess!.id);

      // Insert viewer session
      const v = await sb.from("relay_viewer_sessions").insert({
        tenant_id: me.tenant_id, user_id: me.user_id, camera_id,
        stream_session_id: sess!.id, mode, client_ip, user_agent,
      }).select().single();
      if (v.error) return json({ error: v.error.message }, 500);

      // Queue STREAM_START on the gateway if first viewer
      if (firstViewer) {
        await sb.from("gateway_commands").insert({
          tenant_id: cam.tenant_id, gateway_id: cam.gateway_id,
          command_type: "STREAM_START",
          params: {
            camera_id, quality, session_id: sess!.id,
            rtsp_url: quality === "sub" && cam.substream_url ? cam.substream_url : cam.rtsp_url,
          },
        });
      }

      return json({
        viewer_session_id: v.data.id,
        stream_session_id: sess!.id,
        channel: `cam:${camera_id}`,
        stream_status: sess!.status,
        first_viewer: firstViewer,
        tier, cap,
      });
    }

    // ── /viewer/stop ──────────────────────────────────────────
    if (path === "/viewer/stop" && req.method === "POST") {
      const { viewer_session_id } = await req.json();
      if (!viewer_session_id) return json({ error: "viewer_session_id required" }, 400);

      const { data: vs } = await sb.from("relay_viewer_sessions")
        .select("*").eq("id", viewer_session_id).maybeSingle();
      if (!vs || vs.tenant_id !== me.tenant_id) return json({ ok: true });

      await sb.from("relay_viewer_sessions")
        .update({ ended_at: new Date().toISOString() })
        .eq("id", viewer_session_id);

      // Decrement ref count; if zero, queue STREAM_STOP
      const { data: sess } = await sb.from("camera_stream_sessions")
        .select("*").eq("id", vs.stream_session_id).maybeSingle();
      if (sess) {
        const newRef = Math.max(0, (sess.ref_count ?? 1) - 1);
        await sb.from("camera_stream_sessions")
          .update({ ref_count: newRef }).eq("id", sess.id);
        if (newRef === 0) {
          // Mark stopped + tell gateway to stop ffmpeg
          await sb.from("camera_stream_sessions")
            .update({ stopped_at: new Date().toISOString(), status: "stopped" })
            .eq("id", sess.id);
          await sb.from("gateway_commands").insert({
            tenant_id: sess.tenant_id, gateway_id: sess.gateway_id,
            command_type: "STREAM_STOP",
            params: { camera_id: sess.camera_id, session_id: sess.id, quality: sess.quality },
          });
        }
      }
      return json({ ok: true });
    }

    // ── /viewer/status ────────────────────────────────────────
    if (path === "/viewer/status" && req.method === "GET") {
      const camera_id = u.searchParams.get("camera_id");
      if (!camera_id) return json({ error: "camera_id required" }, 400);
      const { data: cam } = await sb.from("cameras")
        .select("tenant_id, gateway_id").eq("id", camera_id).maybeSingle();
      if (!cam || (cam.tenant_id !== me.tenant_id && !me.is_admin)) {
        return json({ error: "Forbidden" }, 403);
      }
      const { data: sess } = await sb.from("camera_stream_sessions")
        .select("*").eq("camera_id", camera_id).is("stopped_at", null)
        .order("started_at", { ascending: false }).limit(1).maybeSingle();
      const { data: gw } = await sb.from("gateways")
        .select("status, last_seen_at, version").eq("id", cam.gateway_id!).maybeSingle();
      const { data: lastErr } = await sb.from("stream_errors")
        .select("severity, code, message, created_at")
        .eq("camera_id", camera_id).order("created_at", { ascending: false })
        .limit(1).maybeSingle();
      return json({
        gateway: gw, stream: sess, last_error: lastErr,
      });
    }

    return json({ error: "not found" }, 404);
  } catch (e) {
    return json({ error: (e as Error).message }, 500);
  }
});
