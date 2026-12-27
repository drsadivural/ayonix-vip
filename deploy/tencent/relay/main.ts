/**
 * The relay's server: compose.yml's `relay` service, which Caddy reaches at
 * /relay/* (prefix stripped). relay.ts is the relay; this gives it its
 * sockets, and the database through the stack's own APIs on the compose
 * network (http://web:8000): sign-ins at /auth/v1, and devices and cameras
 * at /rest/v1 with the service key.
 *
 *   GET  /health                   {ok, devices, cameras, viewers}
 *   WS   /v1/gateway/control       a device, by its token (?token=, or Bearer)
 *   WS   /v1/gateway/ingest        ?camera_id=&session_id=&token= a camera's frames
 *   POST /v1/viewer/start          {camera_id, quality} with the user's token
 *   WS   /v1/viewer/stream         ?camera_id=&token= (from /v1/viewer/start)
 *   POST /v1/viewer/stop           {viewer_session_id, camera_id}
 *   GET  /v1/viewer/status         ?camera_id=
 */
import { type Camera, type Device, type Handlers, Relay, type Reply, type User } from "./relay.ts";

const API = (Deno.env.get("SUPABASE_URL") || "http://web:8000").replace(/\/+$/, "");
const ANON = Deno.env.get("SUPABASE_ANON_KEY") || "";
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const PORT = Number(Deno.env.get("RELAY_PORT") || "8090");

function log(line: string): void {
  console.log(`${new Date().toISOString()} ${line}`);
}

/** Answers kept a little while: each viewer asks for its status every few seconds. */
class Cache<T> {
  private map = new Map<string, { at: number; value: T }>();
  constructor(private ttlMs: number, private max = 2000) {}
  get(key: string): T | undefined {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (Date.now() - hit.at > this.ttlMs) {
      this.map.delete(key);
      return undefined;
    }
    return hit.value;
  }
  set(key: string, value: T): void {
    if (this.map.size >= this.max) this.map.delete(this.map.keys().next().value!);
    this.map.set(key, { at: Date.now(), value });
  }
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Rows from the database API, as the service. `query` is built from checked values only. */
async function rows<T>(query: string): Promise<T[]> {
  const r = await fetch(`${API}/rest/v1/${query}`, {
    headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, Accept: "application/json" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!r.ok) {
    await r.body?.cancel();
    throw new Error(`database: HTTP ${r.status}`);
  }
  return await r.json() as T[];
}

const HEX_RE = /^[0-9a-f]{64}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const devices = new Cache<Device | null>(60_000);
/** As gateway-api's authenticateGateway: the token's hash, not revoked, and its device. */
async function device(token: string): Promise<Device | null> {
  const hash = await sha256Hex(token);
  const cached = devices.get(hash);
  if (cached !== undefined) return cached;
  const tk = await rows<{ gateway_id: string; revoked_at: string | null }>(
    `gateway_tokens?select=gateway_id,revoked_at&token_hash=eq.${HEX_RE.test(hash) ? hash : "x"}&limit=1`,
  );
  let found: Device | null = null;
  if (tk.length && !tk[0].revoked_at && UUID_RE.test(tk[0].gateway_id)) {
    const gw = await rows<{ id: string; tenant_id: string; status: string | null }>(
      `gateways?select=id,tenant_id,status&id=eq.${tk[0].gateway_id}&limit=1`,
    );
    if (gw.length && gw[0].status !== "REVOKED") found = { gateway_id: gw[0].id, tenant_id: gw[0].tenant_id };
  }
  devices.set(hash, found);
  return found;
}

/**
 * Whether the session passed the second step at sign-in, where it owes one.
 * Asked as the user: the look-ups here go around the database's own check. A
 * database from before that check has no such function and asks for nothing.
 */
async function passedSecondStep(token: string): Promise<boolean> {
  const r = await fetch(`${API}/rest/v1/rpc/mfa_ok`, {
    method: "POST",
    headers: { apikey: ANON, Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: "{}",
    signal: AbortSignal.timeout(10_000),
  });
  if (r.ok) return await r.json() === true;
  await r.body?.cancel();
  if (r.status === 404) return true;
  throw new Error(`second step: HTTP ${r.status}`);
}

const users = new Cache<User | null>(30_000);
/** The signed-in user (the auth service checks the token), and their company. */
async function user(token: string): Promise<User | null> {
  const key = await sha256Hex(token);
  const cached = users.get(key);
  if (cached !== undefined) return cached;
  const r = await fetch(`${API}/auth/v1/user`, {
    headers: { apikey: ANON, Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(10_000),
  });
  let found: User | null = null;
  if (r.ok) {
    const u = await r.json() as { id?: string };
    if (u?.id && UUID_RE.test(u.id) && await passedSecondStep(token)) {
      const p = await rows<{ tenant_id: string | null; is_platform_admin: boolean | null }>(
        `profiles?select=tenant_id,is_platform_admin&id=eq.${u.id}&limit=1`,
      );
      found = { user_id: u.id, tenant_id: p[0]?.tenant_id ?? null, platform_admin: !!p[0]?.is_platform_admin };
    }
  } else if (r.status >= 500) {
    await r.body?.cancel();
    throw new Error(`sign-in service: HTTP ${r.status}`);
  } else {
    await r.body?.cancel();
  }
  users.set(key, found);
  return found;
}

const cameras = new Cache<Camera | null>(5_000);
async function camera(id: string): Promise<Camera | null> {
  if (!UUID_RE.test(id)) return null;
  const cached = cameras.get(id);
  if (cached !== undefined) return cached;
  const c = await rows<Camera>(`cameras?select=id,tenant_id,gateway_id&id=eq.${id}&limit=1`);
  const found = c[0] ?? null;
  cameras.set(id, found);
  return found;
}

const relay = new Relay({
  device,
  user,
  camera,
  secret: crypto.getRandomValues(new Uint8Array(32)),
  log,
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

function reply(r: Reply): Response {
  return json(r.body, r.status);
}

async function readJson(req: Request): Promise<unknown> {
  const text = await req.text();
  if (text.length > 4096) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function isUpgrade(req: Request): boolean {
  return req.headers.get("upgrade")?.toLowerCase() === "websocket";
}

/** The device's token: in the query (the agent's way), or as a header. */
function deviceToken(req: Request, url: URL): string | null {
  return url.searchParams.get("token") ||
    req.headers.get("x-gateway-token") ||
    req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ||
    null;
}

/** Upgrade, and hand the socket to the relay once it is open. */
function upgrade(req: Request, attach: (sock: WebSocket) => Handlers): Response {
  const { socket, response } = Deno.upgradeWebSocket(req);
  socket.binaryType = "arraybuffer";
  let handlers: Handlers | null = null;
  socket.onopen = () => {
    handlers = attach(socket);
  };
  socket.onmessage = (ev) => handlers?.message(ev.data);
  socket.onclose = () => handlers?.close();
  socket.onerror = () => {}; // its close event follows
  return response;
}

async function handle(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;
  const bearer = req.headers.get("authorization");

  if (path === "/health") return json({ ok: true, ...relay.counts() });

  if (path === "/v1/gateway/control") {
    if (!isUpgrade(req)) return json({ error: "expected a websocket" }, 426);
    const token = deviceToken(req, url);
    const dev = await relay.authorizeDevice(token);
    if (!dev || !token) return json({ error: "unauthorized" }, 401);
    return upgrade(req, (sock) => relay.attachControl(sock, dev, token));
  }

  if (path === "/v1/gateway/ingest") {
    if (!isUpgrade(req)) return json({ error: "expected a websocket" }, 426);
    const cameraId = url.searchParams.get("camera_id") || "";
    const sessionId = url.searchParams.get("session_id") || "";
    const ok = await relay.authorizeIngest(deviceToken(req, url), cameraId, sessionId);
    if ("status" in ok) return reply(ok);
    log(`device ${ok.device.gateway_id}: camera ${cameraId} sending`);
    return upgrade(req, (sock) => relay.attachIngest(sock, ok.camera, sessionId));
  }

  if (path === "/v1/viewer/start" && req.method === "POST") {
    return reply(await relay.startViewer(bearer, await readJson(req)));
  }

  if (path === "/v1/viewer/stream") {
    if (!isUpgrade(req)) return json({ error: "expected a websocket" }, 426);
    const claims = await relay.authorizeViewer(url.searchParams.get("token"), url.searchParams.get("camera_id") || "");
    if (!claims) return json({ error: "unauthorized" }, 401);
    return upgrade(req, (sock) => relay.attachViewer(sock, claims));
  }

  if (path === "/v1/viewer/stop" && req.method === "POST") {
    return reply(await relay.stopViewer(bearer, await readJson(req)));
  }

  if (path === "/v1/viewer/status" && req.method === "GET") {
    return reply(await relay.status(bearer, url.searchParams.get("camera_id") || ""));
  }

  return json({ error: "not found" }, 404);
}

if (!SERVICE || !ANON) {
  console.error("SUPABASE_SERVICE_ROLE_KEY and SUPABASE_ANON_KEY are required");
  Deno.exit(1);
}

setInterval(() => relay.tick(), 1000);
setInterval(() => {
  relay.recheckDevices().catch((e) => log(`device check failed: ${e}`));
}, 60_000);

Deno.serve({
  hostname: "0.0.0.0",
  port: PORT,
  onListen: ({ port }) => log(`relay listening on :${port}, database at ${API}`),
}, async (req) => {
  try {
    return await handle(req);
  } catch (e) {
    log(`error: ${e instanceof Error ? e.message : e}`);
    return json({ error: "The live view relay could not reach the database; try again shortly" }, 503);
  }
});
