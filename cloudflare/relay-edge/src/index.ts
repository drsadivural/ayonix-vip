/**
 * ayonix-relay-edge — Cloudflare Worker entry point.
 *
 * Routes:
 *   POST   /v1/gateway/register          → exchange gateway_token for gateway JWT
 *   WSS    /v1/gateway/control           → persistent control channel
 *   WSS    /v1/gateway/ingest            → per-camera frame ingest (binary)
 *   POST   /v1/viewer/start              → mints stream token + DO viewer URL
 *   WSS    /v1/viewer/stream             → browser attaches to DO viewer socket
 *   POST   /v1/viewer/stop               → ends viewer session
 *   GET    /v1/viewer/status             → diagnostics
 *   POST   /v1/snapshot                  → request snapshot (proxied via control WS)
 *   GET    /health
 */
import { CameraRelay } from "./durable/CameraRelay";
import { signStreamToken, verifyStreamToken, verifyGatewayToken, verifySupabaseUser } from "./auth";
import { dbInsert, dbUpdate, dbSelect, audit } from "./db";

export { CameraRelay };

export interface Env {
  CAMERA_RELAY: DurableObjectNamespace;
  SNAPSHOTS: R2Bucket;
  SUPABASE_URL: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  SUPABASE_ANON_KEY: string;
  RELAY_JWT_SECRET: string;
  ALLOWED_ORIGINS: string;
}

/** Persistent gateway control sockets, keyed by gateway_id. Survives across
 * isolate lifetime; a reconnect storm just re-populates. */
const gatewayControl = new Map<string, WebSocket>();

function corsHeaders(env: Env, origin: string | null): HeadersInit {
  const allowed = (env.ALLOWED_ORIGINS || "").split(",").map(s => s.trim());
  const ok = origin && (allowed.includes(origin) || allowed.includes("*"));
  return {
    "Access-Control-Allow-Origin": ok ? origin! : allowed[0] || "*",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-gateway-token",
    "Access-Control-Max-Age": "600",
  };
}

function json(data: unknown, init: ResponseInit & { env?: Env; origin?: string | null } = {}) {
  const { env, origin, ...rest } = init as any;
  return new Response(JSON.stringify(data), {
    ...rest,
    headers: {
      "Content-Type": "application/json",
      ...(env ? corsHeaders(env, origin) : {}),
      ...(rest.headers || {}),
    },
  });
}

async function sendGatewayCommand(gateway_id: string, cmd: any): Promise<boolean> {
  const ws = gatewayControl.get(gateway_id);
  if (!ws || ws.readyState !== 1) return false;
  try { ws.send(JSON.stringify(cmd)); return true; } catch { return false; }
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const origin = req.headers.get("origin");
    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(env, origin) });
    }

    try {
      if (url.pathname === "/health") return json({ ok: true, service: "ayonix-relay-edge" }, { env, origin });

      if (url.pathname === "/v1/gateway/register" && req.method === "POST") {
        const tok = req.headers.get("x-gateway-token") || "";
        const gw = await verifyGatewayToken(env, tok);
        if (!gw) return json({ error: "unauthorized" }, { status: 401, env, origin });
        await dbUpdate(env, "gateways", `id=eq.${gw.gateway_id}`, {
          relay_connected_at: new Date().toISOString(), public_status: "connected",
        });
        return json({ ok: true, gateway_id: gw.gateway_id, tenant_id: gw.tenant_id }, { env, origin });
      }

      if (url.pathname === "/v1/gateway/control") {
        if (req.headers.get("upgrade") !== "websocket") return new Response("expected websocket", { status: 426 });
        const tok = url.searchParams.get("token") || req.headers.get("x-gateway-token") || "";
        const gw = await verifyGatewayToken(env, tok);
        if (!gw) return new Response("unauthorized", { status: 401 });
        const pair = new WebSocketPair();
        const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
        server.accept();
        gatewayControl.set(gw.gateway_id, server);
        await dbUpdate(env, "gateways", `id=eq.${gw.gateway_id}`, {
          relay_connected_at: new Date().toISOString(), public_status: "online",
        });
        server.addEventListener("message", async (ev) => {
          if (typeof ev.data !== "string") return;
          try {
            const msg = JSON.parse(ev.data);
            if (msg.type === "heartbeat") {
              await dbInsert(env, "gateway_heartbeats", {
                gateway_id: gw.gateway_id, tenant_id: gw.tenant_id,
                cpu_percent: msg.cpu ?? null, memory_percent: msg.memory ?? null,
                active_streams: msg.active_streams ?? 0,
                active_viewers: msg.active_viewers ?? 0,
                version: msg.version ?? null,
                metrics: msg.metrics ?? {},
              });
            }
          } catch {}
        });
        server.addEventListener("close", async () => {
          if (gatewayControl.get(gw.gateway_id) === server) gatewayControl.delete(gw.gateway_id);
          await dbUpdate(env, "gateways", `id=eq.${gw.gateway_id}`, { public_status: "offline" });
        });
        return new Response(null, { status: 101, webSocket: client });
      }

      if (url.pathname === "/v1/gateway/ingest") {
        // Gateway opens a per-camera socket directly to the DO.
        if (req.headers.get("upgrade") !== "websocket") return new Response("expected websocket", { status: 426 });
        const tok = url.searchParams.get("token") || req.headers.get("x-gateway-token") || "";
        const camera_id = url.searchParams.get("camera_id") || "";
        const session_id = url.searchParams.get("session_id") || "";
        const gw = await verifyGatewayToken(env, tok);
        if (!gw) return new Response("unauthorized", { status: 401 });
        // Tenant-bind the camera.
        const cams = await dbSelect<any>(env, "cameras", `select=id,tenant_id&id=eq.${camera_id}&limit=1`);
        if (!cams.length || cams[0].tenant_id !== gw.tenant_id) return new Response("forbidden", { status: 403 });
        const id = env.CAMERA_RELAY.idFromName(camera_id);
        const stub = env.CAMERA_RELAY.get(id);
        const fwdUrl = `https://do/ingest?camera_id=${camera_id}&gateway_id=${gw.gateway_id}&tenant_id=${gw.tenant_id}&session_id=${session_id}`;
        return stub.fetch(fwdUrl, { headers: { Upgrade: "websocket" } });
      }

      if (url.pathname === "/v1/viewer/start" && req.method === "POST") {
        const auth = req.headers.get("authorization") || "";
        const accessTok = auth.replace(/^Bearer\s+/i, "");
        const user = await verifySupabaseUser(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, accessTok);
        if (!user) return json({ error: "unauthorized" }, { status: 401, env, origin });
        const body = await req.json() as { camera_id: string; quality?: "sub" | "main" };
        const cams = await dbSelect<any>(env, "cameras",
          `select=id,tenant_id,gateway_id&id=eq.${body.camera_id}&limit=1`);
        if (!cams.length) return json({ error: "camera_not_found" }, { status: 404, env, origin });
        const profiles = await dbSelect<any>(env, "profiles",
          `select=tenant_id&id=eq.${user.id}&limit=1`);
        if (!profiles.length || profiles[0].tenant_id !== cams[0].tenant_id) {
          return json({ error: "forbidden" }, { status: 403, env, origin });
        }
        const tenant_id = cams[0].tenant_id;
        const gateway_id = cams[0].gateway_id;
        // Open or refresh stream session. First viewer triggers STREAM_START.
        const id = env.CAMERA_RELAY.idFromName(body.camera_id);
        const stub = env.CAMERA_RELAY.get(id);
        const stateRes = await stub.fetch("https://do/state");
        const state = await stateRes.json() as any;
        const firstViewer = (state.viewers || 0) === 0;

        let stream_session_id = state.stream_session_id;
        if (!stream_session_id || state.status === "idle" || state.status === "failed") {
          const ses = await dbInsert<any>(env, "camera_stream_sessions", {
            tenant_id, camera_id: body.camera_id, gateway_id,
            quality: body.quality || "sub", status: "starting",
            failover_stage: "main", transport: "mjpeg-ws",
          });
          stream_session_id = ses?.id;
        }
        if (firstViewer && gateway_id) {
          await sendGatewayCommand(gateway_id, {
            type: "STREAM_START",
            camera_id: body.camera_id,
            session_id: stream_session_id,
            quality: body.quality || "sub",
          });
        }
        const viewer_session_id = crypto.randomUUID();
        await dbInsert(env, "relay_viewer_sessions", {
          id: viewer_session_id, tenant_id, camera_id: body.camera_id, user_id: user.id,
          stream_session_id, mode: "relay",
          user_agent: req.headers.get("user-agent")?.slice(0, 200) || null,
          client_ip: req.headers.get("cf-connecting-ip") || null,
        });
        const stream_token = await signStreamToken({
          camera_id: body.camera_id, viewer_id: viewer_session_id,
          tenant_id, user_id: user.id, exp: Math.floor(Date.now() / 1000) + 60,
        }, env.RELAY_JWT_SECRET);
        await audit(env, {
          tenant_id, gateway_id, camera_id: body.camera_id, user_id: user.id,
          action: "viewer_start", metadata: { viewer_session_id, first_viewer: firstViewer },
        });
        return json({
          viewer_session_id, stream_session_id, stream_token,
          ws_path: `/v1/viewer/stream?camera_id=${body.camera_id}&token=${stream_token}`,
          first_viewer: firstViewer,
        }, { env, origin });
      }

      if (url.pathname === "/v1/viewer/stream") {
        if (req.headers.get("upgrade") !== "websocket") return new Response("expected websocket", { status: 426 });
        const tok = url.searchParams.get("token") || "";
        const camera_id = url.searchParams.get("camera_id") || "";
        const claims = await verifyStreamToken(tok, env.RELAY_JWT_SECRET);
        if (!claims || claims.camera_id !== camera_id) return new Response("unauthorized", { status: 401 });
        const id = env.CAMERA_RELAY.idFromName(camera_id);
        const stub = env.CAMERA_RELAY.get(id);
        return stub.fetch(`https://do/viewer?session=${claims.viewer_id}&user=${claims.user_id}`,
          { headers: { Upgrade: "websocket" } });
      }

      if (url.pathname === "/v1/viewer/stop" && req.method === "POST") {
        const auth = req.headers.get("authorization") || "";
        const accessTok = auth.replace(/^Bearer\s+/i, "");
        const user = await verifySupabaseUser(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, accessTok);
        if (!user) return json({ error: "unauthorized" }, { status: 401, env, origin });
        const body = await req.json() as { viewer_session_id: string; camera_id?: string };
        await dbUpdate(env, "relay_viewer_sessions",
          `id=eq.${body.viewer_session_id}`, { ended_at: new Date().toISOString() });
        // Check if last viewer; if so, ask gateway to STREAM_STOP.
        if (body.camera_id) {
          const id = env.CAMERA_RELAY.idFromName(body.camera_id);
          const stub = env.CAMERA_RELAY.get(id);
          const stateRes = await stub.fetch("https://do/state");
          const state = await stateRes.json() as any;
          if ((state.viewers || 0) <= 0 && state.gateway_id) {
            await sendGatewayCommand(state.gateway_id, {
              type: "STREAM_STOP", camera_id: body.camera_id, session_id: state.stream_session_id,
            });
          }
        }
        return json({ ok: true }, { env, origin });
      }

      if (url.pathname === "/v1/viewer/status" && req.method === "GET") {
        const camera_id = url.searchParams.get("camera_id") || "";
        if (!camera_id) return json({ error: "camera_id required" }, { status: 400, env, origin });
        const id = env.CAMERA_RELAY.idFromName(camera_id);
        const stub = env.CAMERA_RELAY.get(id);
        const r = await stub.fetch("https://do/state");
        return json(await r.json(), { env, origin });
      }

      return new Response("not found", { status: 404, headers: corsHeaders(env, origin) });
    } catch (e) {
      return json({ error: (e as Error).message }, { status: 500, env, origin });
    }
  },
};