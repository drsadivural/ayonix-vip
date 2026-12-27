import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { bearerToken, timingSafeEqual } from "../_shared/timing-safe-equal.ts";
import {
  DEVICE_KEY_RE, deviceEngineOffer, EDGE_RECOGNITION_LIMIT_DEFAULT, edgeCameraStatuses, faceViews, float32ToBase64,
  enrolmentAgreement, formatCode, galleryEngines, generateDeviceKey, learnDecision, matchFloor, networkWeights, normalizeCode, occludedFloor,
  occludedSearch,
  parseEmbedding, pickKind, pickPlatform, pickRole, randomCode, recognitionAllowed, reportedConfidence, scrubSecrets,
} from "../_shared/edge.ts";
import { cornersOf, deviceBox, engineReadThisFace } from "../_shared/face-boxes.ts";
import { companyLicence, engineLicence, licenceRefusal, serverIdFrom } from "../_shared/license.ts";
import {
  EVENT_HISTORY_SELECT, MAX_PHOTO_BYTES, PHOTO_BUCKET, base64ToBytes, bytesToBase64, enrolledPhotoPath, enrolledQuality,
  eventPhoto, parseEnrolRequest, parseRescanRequest, parseSearchRequest, rescanResult, searchFloor, type FoundPerson,
  type RescanResult,
} from "../_shared/events.ts";
import { maskLogin, parseNvrRequest, streamHost, streamPort } from "../_shared/nvrs.ts";
import { VMS_NAMES, parseVmsRequest, readVms, type VmsRead } from "../_shared/vms.ts";
import { secondStep } from "../_shared/mfa.ts";

// This server, for licences bound to one (see _shared/license.ts).
const SERVER_ID = await serverIdFrom(Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "");

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
// The address devices reach this server at. SUPABASE_URL is the one the
// functions use inside the server (http://web:8000 on a self-hosted one):
// handing that to a device left it unable to connect.
const publicUrl = (Deno.env.get("SUPABASE_PUBLIC_URL") || supabaseUrl).replace(/\/+$/, "");

// ── Edge devices ─────────────────────────────────────────────
const INFERENCE_SERVER_URL = Deno.env.get("INFERENCE_SERVER_URL");
const INFERENCE_SERVER_TOKEN = Deno.env.get("INFERENCE_SERVER_TOKEN");
// The company's licence key goes with each request for a face: the engine of
// a customer's own server works only with a licence for its machine.
const inferenceHeaders = (licenceKey?: string | null): Record<string, string> => ({
  "Content-Type": "application/json",
  ...(INFERENCE_SERVER_TOKEN ? { "X-Ayonix-Token": INFERENCE_SERVER_TOKEN } : {}),
  ...(licenceKey ? { "X-Ayonix-Licence": licenceKey } : {}),
});
// The engine's licence check: this machine, and the licence's clock.
const LICENCE_ENGINE = engineLicence(INFERENCE_SERVER_URL, INFERENCE_SERVER_TOKEN);
function envNumber(name: string, fallback: number): number {
  const v = Number(Deno.env.get(name));
  return Number.isFinite(v) && v > 0 ? v : fallback;
}
// What a face from a device must reach to count as a match: this confidence
// for an engine that calibrates (and never below its 1:1 gate), this cosine
// for one that does not. The console's own default threshold.
const EDGE_MATCH_CONFIDENCE = envNumber("EDGE_MATCH_CONFIDENCE", 0.48);
const EDGE_RAW_THRESHOLD = envNumber("EDGE_RAW_THRESHOLD", 0.48);
// Learning from sure camera matches (template updating, _shared/edge.ts
// learnDecision): a face is learned from when its match passes the engine's
// gate at this false-match rate, reads at least this calibrated confidence,
// and is this far (score) above the next person; one face per template a
// visit (this many seconds).
const EDGE_LEARN_FMR = Deno.env.get("EDGE_LEARN_FMR") || "1e-6";
const EDGE_LEARN_CONFIDENCE = envNumber("EDGE_LEARN_CONFIDENCE", 0.9);
const EDGE_LEARN_MARGIN = envNumber("EDGE_LEARN_MARGIN", 0.06);
const EDGE_LEARN_GAP_SECONDS = envNumber("EDGE_LEARN_GAP_SECONDS", 600);
// The most faces a device keeps a copy of (the face recognition mode); above
// it, devices make templates and the server matches them.
const EDGE_RECOGNITION_LIMIT = envNumber("EDGE_RECOGNITION_LIMIT", EDGE_RECOGNITION_LIMIT_DEFAULT);
// The devices' built-in engine, when this server keeps its template of every
// enrolment photo (server.sh sets it where the model files are installed).
const DEVICE_ENGINE = deviceEngineOffer(Deno.env.get("AYONIX_DEVICE_ENGINE"));
// Event photos are kept in storage; their links last this long.
const THUMBNAIL_LINK_SECONDS = 30 * 24 * 3600;
const MAX_IMAGE_B64 = 2_000_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// How this server's HTTPS is set up (compose.yml): "internal" is a self-signed
// certificate, whose authority the install command fetches and checks.
const AYONIX_TLS = Deno.env.get("AYONIX_TLS") || "";
// Where devices send live view: this server's relay (deploy/tencent/relay),
// when it runs one. Devices learn it when they pair and with each heartbeat.
const RELAY_URL = (Deno.env.get("AYONIX_RELAY_URL") || "").replace(/\/+$/, "") || null;
// The service that adds a device by its address and login: signs in to it
// over SSH and installs the agent (deploy/tencent/installer). Only a server on
// the devices' network runs one; elsewhere the console gives the command.
const INSTALLER_URL = (Deno.env.get("INSTALLER_URL") || "").replace(/\/+$/, "") || null;

/** What the installer answers (deploy/tencent/installer/main.ts), read field by field. */
interface InstallerReply {
  id?: string;
  error?: string;
  host_key?: string | null;
  device?: unknown;
  tenant_id?: string;
  state?: string;
  [field: string]: unknown;
}

async function installerCall(path: string, init: RequestInit = {}): Promise<{ status: number; body: InstallerReply }> {
  if (!INSTALLER_URL) {
    return { status: 501, body: { error: "This server cannot reach your devices by itself: use the install command instead." } };
  }
  try {
    const res = await fetch(`${INSTALLER_URL}${path}`, {
      ...init,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${serviceKey}` },
      // The first answer waits for the sign-in and the device's checks.
      signal: AbortSignal.timeout(90_000),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  } catch {
    return { status: 503, body: { error: "The server's installer is not running: redeploy the server, or use the install command." } };
  }
}

/**
 * fetch, for a server on the devices' network. One with a certificate of its
 * own, which this runtime refuses, is asked through the installer service
 * (deploy/tencent/installer/https.ts), when this server has one.
 */
async function lanFetch(url: string, init: RequestInit = {}): Promise<Response> {
  try {
    return await fetch(url, { ...init, redirect: "manual" });
  } catch (e) {
    if (!INSTALLER_URL || !/^https:/i.test(url) || !/certificate/i.test((e as Error)?.message ?? "")) throw e;
  }
  const { status, body } = await installerCall("/https", {
    method: "POST",
    body: JSON.stringify({ url, method: init.method ?? "GET", headers: init.headers ?? {}, body: init.body ?? "" }),
  });
  if (status !== 200 || typeof body.status !== "number") throw new Error(typeof body.error === "string" ? body.error : `HTTP ${status}`);
  const text = typeof body.body === "string" ? body.body : "";
  return new Response([204, 205, 304].includes(body.status) ? null : text, { status: body.status });
}

/** Run work after the response has gone out (the edge runtime keeps the worker for it). */
function background(work: PromiseLike<unknown>, what: string): void {
  const done = Promise.resolve(work).catch((e) => console.warn(`[${what}]`, e));
  const runtime = (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }).EdgeRuntime;
  runtime?.waitUntil?.(done);
}

function hex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * What the add-device command needs about this server: its address, and for a
 * self-signed certificate the SHA-256 of its authority, as /edge/ca.crt serves
 * it, which the command checks before trusting it. The functions read the
 * public certificate from the web container on the compose network
 * (Caddyfile, :8000); the authority's key stays there.
 */
let caCache: { at: number; sha: string } | null = null;

async function serverInfo(): Promise<{ url: string; tls: string; ca_sha256: string | null }> {
  let ca_sha256: string | null = null;
  if (AYONIX_TLS === "internal") {
    if (caCache && Date.now() - caCache.at < 600_000) {
      ca_sha256 = caCache.sha;
    } else {
      try {
        const res = await fetch(`${supabaseUrl}/edge/ca.crt`, { signal: AbortSignal.timeout(5000) });
        const pem = res.ok ? new Uint8Array(await res.arrayBuffer()) : null;
        if (pem && new TextDecoder().decode(pem).includes("-----BEGIN CERTIFICATE-----")) {
          ca_sha256 = hex(await crypto.subtle.digest("SHA-256", pem));
          caCache = { at: Date.now(), sha: ca_sha256 };
        } else {
          console.warn(`[serverInfo] the web container gave no CA certificate (HTTP ${res.status})`);
        }
      } catch (e) {
        // The console then says it cannot build a checked command.
        console.warn("[serverInfo] could not read the CA certificate", e);
      }
    }
  }
  return { url: publicUrl, tls: AYONIX_TLS === "internal" ? "internal" : "public", ca_sha256 };
}

interface ServerEngine { name: string | null; model_version: string | null; dim: number | null }
let engineCache: { at: number; value: ServerEngine } | null = null;

/** The recognition engine behind INFERENCE_SERVER_URL, cached for a minute. */
async function serverEngine(): Promise<ServerEngine> {
  if (engineCache && Date.now() - engineCache.at < 60_000) return engineCache.value;
  let value: ServerEngine = { name: null, model_version: null, dim: null };
  if (INFERENCE_SERVER_URL) {
    try {
      const res = await fetch(`${INFERENCE_SERVER_URL}/health`, { headers: inferenceHeaders(), signal: AbortSignal.timeout(5000) });
      const rec = res.ok ? (await res.json())?.recognition : null;
      if (rec && typeof rec.engine === "string") {
        value = {
          name: rec.engine,
          // The template version each engine writes (inference-server/app/main.py, _model_version).
          model_version: rec.engine === "ayonix" ? (typeof rec.id === "string" ? rec.id : null) : rec.engine === "arcface" ? "arcface-v1.0" : null,
          dim: typeof rec.dim === "number" ? rec.dim : rec.engine === "arcface" ? 512 : null,
        };
      } else if (res.body) {
        await res.body.cancel();
      }
    } catch {
      // Unreachable: the devices are told nothing about it, and retry later.
    }
  }
  engineCache = { at: Date.now(), value };
  return value;
}

/**
 * The face engine, as a company's devices find it: down twice running (a
 * minute apart) opens a "Recognition service offline" alert, up closes it
 * (public.alert_engine_state). Run on its devices' heartbeats, at most once a
 * minute a company: wherever cameras are being watched, so is the engine. A
 * restart (seconds) is not an outage.
 */
const engineChecks = new Map<string, { at: number; down: number }>();
interface RpcClient {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ error: { message: string } | null }>;
}
async function watchEngine(sb: RpcClient, tenantId: string): Promise<void> {
  if (!INFERENCE_SERVER_URL) return;
  const last = engineChecks.get(tenantId);
  if (last && Date.now() - last.at < 60_000) return;
  const up = !!(await serverEngine()).name;
  const down = up ? 0 : (last?.down ?? 0) + 1;
  engineChecks.set(tenantId, { at: Date.now(), down });
  if (!up && down < 2) return;
  const args = {
    p_tenant: tenantId,
    p_up: up,
    p_detail: up ? null : "The face engine did not answer its health check.",
  };
  // engine_state_report also notes when the check was made (System health);
  // a database from before 20270108100000_fleet_health has only the alert.
  let { error } = await sb.rpc("engine_state_report", args);
  if (error && /engine_state_report/.test(error.message)) ({ error } = await sb.rpc("alert_engine_state", args));
  if (error) console.warn("[engine watch]", error.message);
}

interface GalleryFacts {
  /** Enrolled faces: the server engine's templates. */
  faces: number;
  recognition_limit: number;
  recognition_allowed: boolean;
  recognition_reason: string | null;
  /** Engines whose template of every face the server keeps. */
  engines: string[];
  device_engine: string | null;
  /** How far the server is with the devices' engine's templates. */
  device_templates?: { photos: number; missing: number; unreadable: number };
}
const galleryCache = new Map<string, { at: number; value: GalleryFacts }>();

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function err(message: string, status = 400) {
  return json({ error: message }, status);
}

function normalizeCameraStatus(status: unknown, hasRtspUrl: boolean): "ONLINE" | "OFFLINE" | "ERROR" | "UNKNOWN" {
  if (hasRtspUrl) return "ONLINE";
  if (status === "ONLINE" || status === "OFFLINE" || status === "ERROR" || status === "UNKNOWN") {
    return status;
  }
  return "UNKNOWN";
}

// Simple hash for gateway tokens (production should use bcrypt)
async function hashToken(token: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(token);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// A credential: from a secure source, not Math.random.
function generateCode(): string {
  return randomCode(8);
}

function generateToken(): string {
  const arr = new Uint8Array(32);
  crypto.getRandomValues(arr);
  return Array.from(arr)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/gateway-api/, "");
  const method = req.method;

  const sb = createClient(supabaseUrl, serviceKey);

  // --- Determine if this is a gateway-machine route (uses Bearer gateway token) ---
  const gatewayMachineRoutes = [
    /^\/gateways\/[^/]+\/heartbeat$/,
    /^\/gateways\/[^/]+\/commands\/pull$/,
    /^\/gateways\/[^/]+\/commands\/[^/]+\/result$/,
    /^\/gateways\/[^/]+\/cameras\/upsert$/,
    // Edge devices processing faces (AI boxes, NVRs)
    /^\/gateways\/[^/]+\/config$/,
    /^\/gateways\/[^/]+\/faces$/,
    /^\/gateways\/[^/]+\/embeddings$/,
    /^\/gateways\/[^/]+\/events$/,
    /^\/gateways\/[^/]+\/gallery$/,
    /^\/gateways\/[^/]+\/gallery\/version$/,
    /^\/gateways\/[^/]+\/thumbnails$/,
  ];
  const isGatewayMachineRoute = gatewayMachineRoutes.some((r) => r.test(path));
  // Pairing is called by the gateway app before it has a user JWT
  const isGatewayPairRoute = path === "/gateways/pair" && method === "POST";
  // Release manifest is public
  const isPublicRoute = path === "/gateway-releases/latest" && method === "GET";
  // Release publish uses its own token auth
  const isReleasePublish = path === "/gateway-releases" && method === "POST";

  // --- Authenticate UI routes via user JWT ---
  let uiUserTenantId: string | null = null;
  let uiUserIsPlatformAdmin = false;
  let uiUserIsAdmin = false;
  let uiUserIsOperator = false;
  // The database as the signed-in person, for what must carry their name
  // (the audit trail).
  // deno-lint-ignore no-explicit-any
  let uiUserDb: any = null;
  // The key of the licence this request runs under, for the engine.
  let licenceKey: string | null = null;

  if (!isGatewayMachineRoute && !isGatewayPairRoute && !isPublicRoute && !isReleasePublish) {
    const authHeader = req.headers.get("authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return err("Unauthorized", 401);
    }
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: { user }, error: authError } = await userClient.auth.getUser();
    if (authError || !user) {
      return err("Unauthorized — invalid token", 401);
    }
    const second = await secondStep(authHeader);
    if (second) return err(second.error, second.status);
    uiUserDb = userClient;
    // Resolve caller's tenant
    const { data: profile } = await sb
      .from("profiles")
      .select("tenant_id, is_platform_admin")
      .eq("id", user.id)
      .single();
    uiUserTenantId = profile?.tenant_id ?? null;
    uiUserIsPlatformAdmin = profile?.is_platform_admin ?? false;
    const { data: roles } = await sb.from("user_roles").select("role").eq("user_id", user.id);
    uiUserIsAdmin = (roles ?? []).some((r: { role: string }) => r.role === "admin");
    uiUserIsOperator = (roles ?? []).some((r: { role: string }) => r.role === "operator");
  }

  // Adding devices and changing where cameras run is the administrator's
  // (the console shows these pages under manage_settings, admins only).
  function requireAdmin(): Response | null {
    if (uiUserIsPlatformAdmin || uiUserIsAdmin) return null;
    return err("Only an administrator can manage devices and their cameras", 403);
  }

  // Helper: enforce tenant ownership for UI routes
  function enforceUiTenant(requestedTenantId: string | null): Response | null {
    if (!requestedTenantId) return err("tenant_id required");
    if (uiUserIsPlatformAdmin) return null;
    if (requestedTenantId !== uiUserTenantId) {
      return err("Forbidden: tenant mismatch", 403);
    }
    return null;
  }

  try {
    // ========================
    // PAIRING CODES (UI calls)
    // ========================
    // A code pairs a device with the company: only its admins make or see them.
    if (path === "/pairing-codes" && method === "POST") {
      const { tenant_id } = await req.json();
      const tErr = enforceUiTenant(tenant_id);
      if (tErr) return tErr;
      const aErr = requireAdmin();
      if (aErr) return aErr;

      const code = generateCode();
      const expires_at = new Date(Date.now() + 10 * 60 * 1000).toISOString();

      const { data, error } = await sb
        .from("pairing_codes")
        .insert({ tenant_id, code, expires_at })
        .select()
        .single();
      if (error) return err(error.message, 500);
      return json(data);
    }

    if (path === "/pairing-codes" && method === "GET") {
      const tenant_id = url.searchParams.get("tenant_id");
      const tErr = enforceUiTenant(tenant_id);
      if (tErr) return tErr;
      const aErr = requireAdmin();
      if (aErr) return aErr;
      const { data, error } = await sb
        .from("pairing_codes")
        .select("id, tenant_id, code, name, kind, platform, expires_at, claimed_at, created_at")
        .eq("tenant_id", tenant_id)
        .order("created_at", { ascending: false })
        .limit(10);
      if (error) return err(error.message, 500);
      return json(data);
    }

    // ========================
    // GATEWAY PAIRING (called by gateway app)
    // ========================
    if (path === "/gateways/pair" && method === "POST") {
      const body = await req.json().catch(() => ({}));
      const { name, os, version, hostname } = body ?? {};
      const nowIso = new Date().toISOString();

      // Claim the code or key in one statement (UPDATE ... RETURNING), so two
      // devices racing with the same one cannot both pair.
      let claim;
      if (typeof body?.key === "string" && body.key) {
        if (!DEVICE_KEY_RE.test(body.key)) return err("Invalid or expired connection key", 401);
        claim = sb.from("pairing_codes").update({ claimed_at: nowIso }).eq("key_hash", await hashToken(body.key));
      } else if (body?.code) {
        claim = sb.from("pairing_codes").update({ claimed_at: nowIso }).eq("code", normalizeCode(body.code));
      } else {
        return err("code or key required");
      }
      const { data: pc, error: pcErr } = await claim
        .is("claimed_at", null)
        .gt("expires_at", nowIso)
        .select()
        .maybeSingle();
      if (pcErr || !pc) return err("Invalid or expired pairing code", 401);

      // Where the console's installer signed in to it (Add automatically).
      const login = {
        address: pc.address ?? null,
        ssh_port: pc.ssh_port ?? null,
        ssh_user: pc.ssh_user ?? null,
        ssh_host_key: pc.ssh_host_key ?? null,
      };
      const seen = {
        platform: pickPlatform(body?.platform, os, pc.platform),
        hostname: typeof hostname === "string" ? hostname.slice(0, 200) : null,
        os: os || "unknown",
        version: version || "0.0.0",
        status: "ONLINE",
        last_seen_at: nowIso,
      };
      let gw;
      // A key the console made to update a device (Modify → Update the agent)
      // pairs that same device again, should it have lost its pairing.
      const { data: same } = pc.gateway_id
        ? await sb.from("gateways").select("id, tenant_id, status").eq("id", pc.gateway_id).maybeSingle()
        : { data: null };
      if (same && same.tenant_id === pc.tenant_id && same.status !== "REVOKED") {
        const { data: again, error: againErr } = await sb
          .from("gateways")
          .update({ ...seen, ...(login.address ? login : {}) })
          .eq("id", same.id)
          .select()
          .single();
        if (againErr) {
          await sb.from("pairing_codes").update({ claimed_at: null }).eq("id", pc.id);
          return err(againErr.message, 500);
        }
        // Its old keys stop working: this one replaces them.
        await sb.from("gateway_tokens").update({ revoked_at: nowIso }).eq("gateway_id", same.id).is("revoked_at", null);
        gw = again;
      } else {
        const deviceName = String(pc.name || name || "Gateway").trim().slice(0, 100) || "Gateway";
        const { data: created, error: gwErr } = await sb
          .from("gateways")
          .insert({
            tenant_id: pc.tenant_id,
            name: deviceName,
            kind: pickKind(pc.kind, body?.kind) ?? "gateway",
            // What the device says it runs on; else what the code was made for.
            ...seen,
            ...login,
          })
          .select()
          .single();
        if (gwErr) {
          // Not used after all: the device may try again with the same code.
          await sb.from("pairing_codes").update({ claimed_at: null }).eq("id", pc.id);
          return err(gwErr.message, 500);
        }
        gw = created;
        await sb.from("pairing_codes").update({ gateway_id: gw.id }).eq("id", pc.id);
      }

      // Generate token
      const token = generateToken();
      const token_hash = await hashToken(token);

      const { error: tkErr } = await sb
        .from("gateway_tokens")
        .insert({ gateway_id: gw.id, token_hash });
      if (tkErr) return err(tkErr.message, 500);

      // Resolve tenant display name
      const { data: tenantRow } = await sb
        .from("tenants")
        .select("company_name")
        .eq("id", pc.tenant_id)
        .maybeSingle();

      return json({
        gateway_id: gw.id,
        gateway_token: token,
        tenant_id: pc.tenant_id,
        tenant_name: tenantRow?.company_name || "Tenant",
        name: gw.name,
        kind: gw.kind,
        cloud_api_base: `${publicUrl}/functions/v1/gateway-api`,
        relay_url: RELAY_URL ?? undefined,
      });
    }

    // ========================
    // GATEWAY AUTH HELPER
    // ========================
    interface Device { gateway_id: string; tenant_id: string; name: string; kind: string }
    async function authenticateGateway(): Promise<Device | null> {
      const auth = req.headers.get("authorization");
      if (!auth?.startsWith("Bearer ")) return null;
      const token = auth.slice(7);
      const hashed = await hashToken(token);

      const { data: tk } = await sb
        .from("gateway_tokens")
        .select("gateway_id, revoked_at")
        .eq("token_hash", hashed)
        .single();

      if (!tk || tk.revoked_at) return null;

      const { data: gw } = await sb
        .from("gateways")
        .select("id, tenant_id, name, kind")
        .eq("id", tk.gateway_id)
        .single();

      return gw ? { gateway_id: gw.id, tenant_id: gw.tenant_id, name: gw.name, kind: gw.kind } : null;
    }

    /** The device, when its token is valid and it is the one the path names. */
    async function deviceFor(pathId: string): Promise<Device | null> {
      const dev = await authenticateGateway();
      return dev && dev.gateway_id === pathId ? dev : null;
    }

    // ── licences: a device detects and recognises nothing for a company
    // without a valid one, and runs only as many cameras as it allows: the
    // company's first ones, in the order they were added ──
    type DeviceLicence =
      | { ok: true; allowed: Set<string> | null }
      | { ok: false; refusal: { error: string; licence: string } };
    async function deviceLicence(dev: Device): Promise<DeviceLicence> {
      const lic = await companyLicence(sb, dev.tenant_id, {
        publicKey: Deno.env.get("AYONIX_LICENSE_PUBLIC_KEY") || undefined, serverId: SERVER_ID, engine: LICENCE_ENGINE,
      });
      if (!lic.ok) return { ok: false, refusal: licenceRefusal(lic) };
      licenceKey = lic.key;
      if (lic.maxCameras === null) return { ok: true, allowed: null };
      if (lic.maxCameras <= 0) return { ok: true, allowed: new Set() };
      const { data } = await sb
        .from("cameras")
        .select("id")
        .eq("tenant_id", dev.tenant_id)
        .neq("kind", "NVR")
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .limit(lic.maxCameras);
      return { ok: true, allowed: new Set((data ?? []).map((r: { id: string }) => r.id)) };
    }
    /** The device may send faces from this camera, or the reason it may not. */
    async function licensedFor(dev: Device, cameraId: string): Promise<Response | null> {
      const lic = await deviceLicence(dev);
      if (!lic.ok) return json(lic.refusal, 402);
      if (lic.allowed && !lic.allowed.has(cameraId)) {
        return json({ error: "This camera is beyond what the licence allows: its faces are not processed.", licence: "cameras" }, 402);
      }
      return null;
    }

    // ========================
    // GATEWAY HEARTBEAT
    // ========================
    const heartbeatMatch = path.match(/^\/gateways\/([^/]+)\/heartbeat$/);
    if (heartbeatMatch && method === "POST") {
      const gwAuth = await authenticateGateway();
      if (!gwAuth) return err("Unauthorized", 401);

      const body = await req.json().catch(() => ({}));
      // What it can do and how its cameras run, as it reports them (bounded:
      // the console shows them, nothing else reads them).
      const small = (x: unknown) => (x && typeof x === "object" && JSON.stringify(x).length <= 65_536 ? x : undefined);
      await sb
        .from("gateways")
        .update({
          status: "ONLINE",
          last_seen_at: new Date().toISOString(),
          version: body.version || undefined,
          capabilities: small(body.capabilities),
          stats: small(body.stats),
          hostname: typeof body.hostname === "string" ? body.hostname.slice(0, 200) : undefined,
          platform: pickPlatform(body.platform) ?? undefined,
        })
        .eq("id", gwAuth.gateway_id);

      // Its cameras (AI boxes, NVRs): online while it reads their streams.
      // Only those it hosts with a role; a gateway's own cameras come in
      // through cameras/upsert.
      const cams = edgeCameraStatuses(body.stats);
      for (const [status, ids] of [["ONLINE", cams.online], ["ERROR", cams.error]] as const) {
        if (!ids.length) continue;
        await sb
          .from("cameras")
          .update(status === "ONLINE" ? { status, last_seen_at: new Date().toISOString() } : { status })
          .in("id", ids)
          .eq("gateway_id", gwAuth.gateway_id)
          .not("edge_role", "is", null);
      }

      background(watchEngine(sb, gwAuth.tenant_id), "engine watch");

      const lic = await deviceLicence(gwAuth);
      return json({
        ok: true,
        relay_url: RELAY_URL ?? undefined,
        licensed: lic.ok,
        licence_error: lic.ok ? undefined : lic.refusal.error,
      });
    }

    // ========================
    // GATEWAY COMMAND PULL (gateway polls this)
    // ========================
    const pullMatch = path.match(/^\/gateways\/([^/]+)\/commands\/pull$/);
    if (pullMatch && method === "GET") {
      const gwAuth = await authenticateGateway();
      if (!gwAuth) return err("Unauthorized", 401);

      const { data } = await sb
        .from("gateway_commands")
        .select("*")
        .eq("gateway_id", gwAuth.gateway_id)
        .eq("status", "PENDING")
        .order("created_at", { ascending: true })
        .limit(10);

      // Mark as IN_PROGRESS
      if (data && data.length > 0) {
        const ids = data.map((c: any) => c.id);
        await sb
          .from("gateway_commands")
          .update({ status: "IN_PROGRESS" })
          .in("id", ids);
      }

      return json({ commands: data || [] });
    }

    // ========================
    // GATEWAY COMMAND RESULT (gateway posts result)
    // ========================
    const resultMatch = path.match(/^\/gateways\/([^/]+)\/commands\/([^/]+)\/result$/);
    if (resultMatch && method === "POST") {
      const gwAuth = await authenticateGateway();
      if (!gwAuth) return err("Unauthorized", 401);

      const commandId = resultMatch[2];
      const body = await req.json();

      // Done with: the camera passwords a command carried do not stay.
      const { data: ran } = await sb.from("gateway_commands").select("params").eq("id", commandId).eq("gateway_id", gwAuth.gateway_id).maybeSingle();
      await sb
        .from("gateway_commands")
        .update({
          status: body.error ? "ERROR" : "DONE",
          result: body.result || null,
          error: body.error || null,
          ...(ran ? { params: scrubSecrets(ran.params) } : {}),
        })
        .eq("id", commandId)
        .eq("gateway_id", gwAuth.gateway_id);

      return json({ ok: true });
    }

    // ========================
    // COMMANDS (UI creates commands, polls status)
    // ========================
    if (path === "/commands" && method === "POST") {
      const { tenant_id, gateway_id, command_type, params } = await req.json();
      if (!tenant_id || !gateway_id || !command_type)
        return err("tenant_id, gateway_id, command_type required");
      const tErr = enforceUiTenant(tenant_id);
      if (tErr) return tErr;
      // An update restarts the device: an administrator's, through its own route.
      if (command_type === "AGENT_UPDATE") return err("Update a device with POST /gateways/:id/agent-update", 400);
      // Diagnostics and logs: asked through device_command_request(), which
      // checks the permission and records who asked.
      if (command_type === "DIAGNOSTICS" || command_type === "COLLECT_LOGS") return err("Ask a device for diagnostics or logs from the Devices & Health page", 400);
      // The device must be this company's: its results come back to the caller.
      const { data: cmdGw } = await sb.from("gateways").select("tenant_id").eq("id", gateway_id).maybeSingle();
      if (!cmdGw || cmdGw.tenant_id !== tenant_id) return err("No such device", 404);

      const { data, error } = await sb
        .from("gateway_commands")
        .insert({ tenant_id, gateway_id, command_type, params: params || {} })
        .select()
        .single();
      if (error) return err(error.message, 500);
      return json(data);
    }

    // ========================
    // AGENT UPDATE (the console's update button)
    // ========================
    // The device installs this server's agent again and restarts
    // (gateway/service/self_update.py, gateway/installer/update.sh). Only a
    // connected device that can update itself; one update at a time.
    const agentUpdateMatch = path.match(/^\/gateways\/([^/]+)\/agent-update$/);
    if (agentUpdateMatch && method === "POST") {
      const body = await req.json().catch(() => ({}));
      const tenant_id = typeof body?.tenant_id === "string" ? body.tenant_id : null;
      const tErr = enforceUiTenant(tenant_id);
      if (tErr) return tErr;
      const aErr = requireAdmin();
      if (aErr) return aErr;
      const gwId = agentUpdateMatch[1];
      if (!UUID_RE.test(gwId)) return err("No such device", 404);
      const { data: gw } = await sb
        .from("gateways")
        .select("id, tenant_id, name, status, version, capabilities")
        .eq("id", gwId)
        .maybeSingle();
      if (!gw || gw.tenant_id !== tenant_id) return err("No such device", 404);
      if (gw.status === "REVOKED") return err(`${gw.name} has been revoked`, 409);
      if (gw.status !== "ONLINE") return err(`${gw.name} is not connected: it can be updated once it is back online`, 409);
      if (gw.capabilities?.self_update !== true) {
        return json({
          error: `${gw.name}'s agent${gw.version ? ` (${gw.version})` : ""} cannot update itself yet: update it once with its password (Modify → Update the agent). After that, the update button is enough.`,
          needs_password: true,
        }, 409);
      }
      const since = new Date(Date.now() - 15 * 60_000).toISOString();
      const { data: running } = await sb
        .from("gateway_commands")
        .select("*")
        .eq("gateway_id", gw.id)
        .eq("command_type", "AGENT_UPDATE")
        .in("status", ["PENDING", "IN_PROGRESS"])
        .gte("created_at", since)
        .order("created_at", { ascending: false })
        .limit(1);
      if (running && running.length > 0) return json(running[0]);
      const version = typeof body?.version === "string" && /^[0-9][0-9.]{0,30}$/.test(body.version) ? body.version : undefined;
      const { data, error } = await sb
        .from("gateway_commands")
        .insert({ tenant_id, gateway_id: gw.id, command_type: "AGENT_UPDATE", params: version ? { version } : {} })
        .select()
        .single();
      if (error) return err(error.message, 500);
      return json(data);
    }

    const cmdPollMatch = path.match(/^\/commands\/([^/]+)$/);
    if (cmdPollMatch && method === "GET") {
      const commandId = cmdPollMatch[1];
      const { data, error } = await sb
        .from("gateway_commands")
        .select("*")
        .eq("id", commandId)
        .single();
      if (error) return err(error.message, 404);
      // Enforce tenant ownership on the returned command
      const tErr = enforceUiTenant(data?.tenant_id);
      if (tErr) return tErr;
      return json({ ...data, params: scrubSecrets(data.params) });
    }

    // ========================
    // GATEWAYS CRUD (UI)
    // ========================
    // What the console says about the feature extraction and face recognition
    // modes: the gallery's size, the limit, the devices' engine.
    if (path === "/edge-gallery" && method === "GET") {
      const tenant_id = url.searchParams.get("tenant_id");
      const tErr = enforceUiTenant(tenant_id);
      if (tErr) return tErr;
      return json(await galleryFacts(tenant_id!));
    }

    if (path === "/gateways" && method === "GET") {
      const tenant_id = url.searchParams.get("tenant_id");
      const tErr = enforceUiTenant(tenant_id);
      if (tErr) return tErr;
      const { data, error } = await sb
        .from("gateways")
        .select("*")
        .eq("tenant_id", tenant_id)
        .order("created_at", { ascending: false });
      if (error) return err(error.message, 500);
      return json(data);
    }

    // A device's name, kind, and where and as whom the console signs in to it.
    if (path.match(/^\/gateways\/([^/]+)$/) && method === "PATCH") {
      const gwId = path.split("/")[2];
      if (!UUID_RE.test(gwId)) return err("Not found", 404);
      const body = await req.json().catch(() => ({}));
      // Verify gateway belongs to caller's tenant
      const { data: gw } = await sb.from("gateways").select("tenant_id, address").eq("id", gwId).maybeSingle();
      const tErr = enforceUiTenant(gw?.tenant_id ?? null);
      if (tErr) return tErr;
      const aErr = requireAdmin();
      if (aErr) return aErr;
      const update: Record<string, unknown> = {};
      if (body.name !== undefined) {
        const name = str(body.name, 100);
        if (!name) return err("The name must not be empty");
        update.name = name;
      }
      if (body.kind !== undefined) {
        const kind = pickKind(body.kind);
        if (!kind) return err("kind must be aibox, nvr or gateway");
        update.kind = kind;
      }
      if (body.address !== undefined) {
        const address = body.address === null ? null : str(body.address, 255);
        if (address && !/^[A-Za-z0-9.:[\]-]+$/.test(address)) return err("That is not an IP address or host name");
        update.address = address;
        // Another address is another machine as far as SSH goes.
        if (address !== (gw?.address ?? null)) update.ssh_host_key = null;
      }
      if (body.ssh_user !== undefined) {
        const user = body.ssh_user === null ? null : str(body.ssh_user, 64);
        if (user && !/^[A-Za-z0-9._][A-Za-z0-9._@-]*$/.test(user)) return err("That is not a login name");
        update.ssh_user = user;
      }
      if (body.ssh_port !== undefined) {
        const port = body.ssh_port === null ? null : Number(body.ssh_port);
        if (port !== null && !(Number.isInteger(port) && port > 0 && port < 65536)) return err("The SSH port must be from 1 to 65535");
        update.ssh_port = port;
      }
      if (!Object.keys(update).length) return err("Nothing to change");
      const { data, error } = await sb
        .from("gateways")
        .update(update)
        .eq("id", gwId)
        .select()
        .single();
      if (error) return err(error.message, 500);
      return json(data);
    }

    // Removing a device: its key stops working, and its row goes. Its cameras
    // go too (?cameras=remove) or stay without a host, for another device.
    const gwDeleteMatch = path.match(/^\/gateways\/([^/]+)$/);
    if (gwDeleteMatch && method === "DELETE") {
      const gwId = gwDeleteMatch[1];
      if (!UUID_RE.test(gwId)) return err("Not found", 404);
      const tenant_id = url.searchParams.get("tenant_id");
      const tErr = enforceUiTenant(tenant_id);
      if (tErr) return tErr;
      const aErr = requireAdmin();
      if (aErr) return aErr;
      const { data: gw } = await sb.from("gateways").select("id, tenant_id").eq("id", gwId).maybeSingle();
      if (!gw || gw.tenant_id !== tenant_id) return err("No such device", 404);
      const nowIso = new Date().toISOString();
      const { error: tkErr } = await sb.from("gateway_tokens").update({ revoked_at: nowIso }).eq("gateway_id", gwId).is("revoked_at", null);
      if (tkErr) return err(tkErr.message, 500);
      if (url.searchParams.get("cameras") === "remove") {
        const { error: camErr } = await sb.from("cameras").delete().eq("gateway_id", gwId).eq("tenant_id", tenant_id);
        if (camErr) return err(camErr.message, 500);
      } else {
        const { error: camErr } = await sb.from("cameras").update({ gateway_id: null, edge_role: null }).eq("gateway_id", gwId);
        if (camErr) return err(camErr.message, 500);
      }
      const { error } = await sb.from("gateways").delete().eq("id", gwId);
      if (error) return err(error.message, 500);
      return json({ ok: true });
    }

    // ========================
    // ADDING A DEVICE BY ITS ADDRESS AND LOGIN (UI: Add automatically)
    // ========================
    // The installer (deploy/tencent/installer) signs in to the device over SSH
    // and installs the agent with a fresh key; "update" runs the install again
    // on a device the console has (keeping its pairing), "uninstall" removes
    // the agent. The password goes to the installer only, never into the
    // database.
    if (path === "/device-installs/available" && method === "GET") {
      const tErr = enforceUiTenant(url.searchParams.get("tenant_id"));
      if (tErr) return tErr;
      if (!INSTALLER_URL) return json({ available: false, reason: "not on the devices' network" });
      try {
        const res = await fetch(`${INSTALLER_URL}/health`, { signal: AbortSignal.timeout(3000) });
        await res.body?.cancel();
        return json(res.ok ? { available: true } : { available: false, reason: "the installer is not running" });
      } catch {
        return json({ available: false, reason: "the installer is not running" });
      }
    }

    if (path === "/device-installs" && method === "POST") {
      const body = await req.json().catch(() => ({}));
      const tenant_id = body?.tenant_id ?? null;
      const tErr = enforceUiTenant(tenant_id);
      if (tErr) return tErr;
      const aErr = requireAdmin();
      if (aErr) return aErr;
      const action = body?.action;
      if (action !== "install" && action !== "update" && action !== "uninstall") return err("action must be install, update or uninstall");
      let device: {
        id: string; tenant_id: string; name: string; kind: string; status: string;
        address: string | null; ssh_port: number | null; ssh_user: string | null; ssh_host_key: string | null;
      } | null = null;
      if (action !== "install") {
        if (typeof body.gateway_id !== "string" || !UUID_RE.test(body.gateway_id)) return err("gateway_id must be a device's id");
        const { data } = await sb
          .from("gateways")
          .select("id, tenant_id, name, kind, status, address, ssh_port, ssh_user, ssh_host_key")
          .eq("id", body.gateway_id)
          .maybeSingle();
        if (!data || data.tenant_id !== tenant_id) return err("No such device", 404);
        if (action === "update" && data.status === "REVOKED") return err("That device has been revoked", 409);
        device = data;
      }
      const host = str(body.host, 255) ?? device?.address ?? null;
      const port = Number(body.port ?? device?.ssh_port ?? 22);
      const username = str(body.username, 64) ?? device?.ssh_user ?? null;
      const password = typeof body.password === "string" ? body.password : "";
      if (!host) return err("The device's IP address is needed.");
      if (!username) return err("The device's username is needed.");
      if (!password) return err("The device's password is needed.");
      // Later sign-ins must meet the machine the device was added from.
      const expected = device && device.address === host ? device.ssh_host_key ?? null : null;

      let pairingId: string | null = null;
      let key: string | null = null;
      if (action !== "uninstall") {
        key = generateDeviceKey();
        const { data: pc, error } = await sb
          .from("pairing_codes")
          .insert({
            tenant_id,
            code: randomCode(12),
            key_hash: await hashToken(key),
            name: action === "install" ? str(body.name, 100) : device?.name ?? null,
            kind: action === "install" ? pickKind(body.kind) ?? "aibox" : device?.kind ?? "aibox",
            platform: "linux",
            address: host,
            ssh_port: Number.isInteger(port) ? port : 22,
            ssh_user: username,
            gateway_id: device?.id ?? null,
            // Used within minutes, by this install only; expired once it ends.
            expires_at: new Date(Date.now() + 2 * 3600 * 1000).toISOString(),
          })
          .select("id")
          .single();
        if (error) return err(error.message, 500);
        pairingId = pc.id;
      }

      // The console's id for the job: it follows the job by it (GET below) while the installer signs in.
      const jobId = typeof body.job_id === "string" && UUID_RE.test(body.job_id) ? body.job_id.toLowerCase() : undefined;
      const r = await installerCall("/jobs", {
        method: "POST",
        body: JSON.stringify({
          tenant_id,
          action: action === "uninstall" ? "uninstall" : "install",
          host,
          port,
          username,
          password,
          key,
          server: action === "uninstall" ? undefined : await serverInfo(),
          expected_host_key: expected,
          id: jobId,
        }),
      });
      if (r.status !== 200) {
        if (pairingId) await sb.from("pairing_codes").update({ expires_at: new Date().toISOString() }).eq("id", pairingId);
        const status = r.status === 422 || r.status === 409 || r.status === 400 ? r.status : r.status === 501 ? 501 : 503;
        return json({
          error: r.body?.error ?? `The installer answered ${r.status}`,
          unavailable: status === 501 || status === 503,
          // Where it stopped: connecting, signing_in or checking.
          failed_in: typeof r.body?.failed_in === "string" ? r.body.failed_in : null,
        }, status);
      }
      const hostKey = typeof r.body.host_key === "string" ? r.body.host_key : null;
      if (pairingId && hostKey) await sb.from("pairing_codes").update({ ssh_host_key: hostKey }).eq("id", pairingId);
      // A device the console had no login for: it has one now.
      if (device && hostKey && action === "update") {
        await sb.from("gateways").update({ address: host, ssh_port: port, ssh_user: username, ssh_host_key: hostKey }).eq("id", device.id);
      }
      return json({ id: r.body.id, pairing_id: pairingId, host_key: hostKey, device: r.body.device ?? null });
    }

    const installJobMatch = path.match(/^\/device-installs\/([0-9a-f-]{36})$/);
    if (installJobMatch && method === "GET") {
      const tenant_id = url.searchParams.get("tenant_id");
      const tErr = enforceUiTenant(tenant_id);
      if (tErr) return tErr;
      const aErr = requireAdmin();
      if (aErr) return aErr;
      const r = await installerCall(`/jobs/${installJobMatch[1]}`);
      if (r.status !== 200) return json({ error: r.body?.error ?? "No such job" }, r.status === 404 ? 404 : 503);
      const job = r.body;
      if (job.tenant_id !== tenant_id) return err("No such job", 404);
      let gateway: Record<string, unknown> | null = null;
      let keptPairing = false;
      const pairingId = url.searchParams.get("pairing_id");
      if (pairingId && UUID_RE.test(pairingId)) {
        const { data: pc } = await sb
          .from("pairing_codes")
          .select("id, tenant_id, gateway_id, claimed_at, expires_at")
          .eq("id", pairingId)
          .maybeSingle();
        if (pc && pc.tenant_id === tenant_id) {
          if (pc.gateway_id) {
            const { data: gw } = await sb.from("gateways").select("id, name, status, version, last_seen_at").eq("id", pc.gateway_id).maybeSingle();
            gateway = gw ?? null;
          } else if (job.state === "succeeded" && !pc.claimed_at) {
            // The install pairs before it ends. A new device that did not use
            // its key was paired already (here or elsewhere) and kept that.
            keptPairing = true;
          }
          // The install is over: a key it did not use (an update that kept
          // its pairing, an install that failed) stops working now.
          if ((job.state === "succeeded" || job.state === "failed") && !pc.claimed_at && new Date(pc.expires_at) > new Date()) {
            await sb.from("pairing_codes").update({ expires_at: new Date().toISOString() }).eq("id", pc.id);
          }
        }
      }
      return json({ ...job, gateway, kept_pairing: keptPairing });
    }

    if (path.match(/^\/gateways\/([^/]+)\/revoke$/) && method === "POST") {
      const gwId = path.split("/")[2];
      // Verify gateway belongs to caller's tenant
      const { data: gwCheck } = await sb.from("gateways").select("tenant_id").eq("id", gwId).single();
      const tErr = enforceUiTenant(gwCheck?.tenant_id ?? null);
      if (tErr) return tErr;
      const { error: tkErr } = await sb
        .from("gateway_tokens")
        .update({ revoked_at: new Date().toISOString() })
        .eq("gateway_id", gwId);
      if (tkErr) return err(tkErr.message, 500);

      // Set gateway offline
      await sb
        .from("gateways")
        .update({ status: "REVOKED" })
        .eq("id", gwId);

      return json({ ok: true });
    }

    // ========================
    // RELEASE MANIFEST (public, used by download UI)
    // ========================
    if (path === "/gateway-releases/latest" && method === "GET") {
      const { data: release } = await sb
        .from("gateway_releases")
        .select("*")
        .eq("is_latest", true)
        .order("created_at", { ascending: false })
        .limit(1)
        .single();

      if (!release) {
        return json({
          version: null,
          releaseNotesUrl: null,
          artifacts: { windows: {}, macos: {}, linux: {} },
        });
      }

      return json({
        version: release.version,
        releaseNotesUrl: release.release_notes_url,
        artifacts: {
          windows: {
            url: release.windows_url || "",
            sha256: release.windows_sha256 || "",
            filename: release.windows_filename || `AyonixCameraGateway-Setup-${release.version}.exe`,
          },
          macos: {
            url: release.macos_url || "",
            sha256: release.macos_sha256 || "",
            filename: release.macos_filename || `AyonixCameraGateway-${release.version}.dmg`,
          },
          linux: {
            url: release.linux_url || "",
            sha256: release.linux_sha256 || "",
            filename: release.linux_filename || `ayonix-camera-gateway-${release.version}.tar.gz`,
          },
        },
      });
    }

    // ========================
    // ADMIN: UPSERT RELEASE (POST /gateway-releases)
    // Requires: Authorization: Bearer <GATEWAY_RELEASE_PUBLISH_TOKEN>
    // ========================
    if (path === "/gateway-releases" && method === "POST") {
      const publishToken = Deno.env.get("GATEWAY_RELEASE_PUBLISH_TOKEN");
      if (!publishToken) return err("Server misconfigured: publish token not set", 500);

      const presented = bearerToken(req.headers.get("authorization"));
      if (!presented || !(await timingSafeEqual(presented, publishToken))) {
        return err("Unauthorized", 401);
      }

      const body = await req.json();
      if (!body.version) return err("version required");

      // Mark all existing as not latest
      await sb.from("gateway_releases").update({ is_latest: false }).eq("is_latest", true);

      const { data, error } = await sb
        .from("gateway_releases")
        .upsert(
          {
            version: body.version,
            release_notes_url: body.release_notes_url || body.releaseNotesUrl || null,
            windows_url: body.windows_url || body.windowsUrl || null,
            windows_sha256: body.windows_sha256 || body.windowsSha256 || null,
            windows_filename: body.windows_filename || body.windowsFilename || `AyonixCameraGateway-Setup-${body.version}.exe`,
            macos_url: body.macos_url || body.macosUrl || null,
            macos_sha256: body.macos_sha256 || body.macosSha256 || null,
            macos_filename: body.macos_filename || body.macosFilename || `AyonixCameraGateway-${body.version}.dmg`,
            linux_url: body.linux_url || body.linuxUrl || null,
            linux_sha256: body.linux_sha256 || body.linuxSha256 || null,
            linux_filename: body.linux_filename || body.linuxFilename || `ayonix-camera-gateway-${body.version}.tar.gz`,
            is_latest: true,
          },
          { onConflict: "version" }
        )
        .select()
        .single();
      if (error) return err(error.message, 500);
      return json(data);
    }

    // ========================
    // CAMERA UPSERT (called by gateway to sync cameras)
    // ========================
    const cameraUpsertMatch = path.match(/^\/gateways\/([^/]+)\/cameras\/upsert$/);
    if (cameraUpsertMatch && method === "POST") {
      const gwAuth = await authenticateGateway();
      if (!gwAuth) return err("Unauthorized", 401);

      const body = await req.json();
      const cameras = body.cameras || [];
      if (!Array.isArray(cameras)) return err("cameras must be an array");

      // Two-pass to resolve NVR -> child parent links by gateway-local IDs
      const localToCloud: Record<string, string> = {};
      const ordered = [
        ...cameras.filter((c: any) => (c.kind || "CAMERA") === "NVR"),
        ...cameras.filter((c: any) => (c.kind || "CAMERA") !== "NVR"),
      ];
      const results: any[] = [];
      for (const cam of ordered) {
        if (!cam.name) continue;
        const maskedUrl = cam.rtsp_url
          ? cam.rtsp_url.replace(/:\/\/([^:]+):([^@]+)@/, "://***:***@")
          : null;
        const maskedSub = cam.substream_url
          ? cam.substream_url.replace(/:\/\/([^:]+):([^@]+)@/, "://***:***@")
          : null;
        const parentCloudId = cam.parent_local_id ? localToCloud[cam.parent_local_id] || null : null;

        // Look up the existing registered camera by stable identifiers FIRST
        // (mac → serial → xaddr) and only fall back to name as a last resort.
        // Matching by name alone is unsafe: two physical cameras of the same
        // model often advertise identical default names, which previously
        // caused one device's IP/telemetry to overwrite the other's record
        // (e.g. surfacing as a false "Possible IP Change Detected").
        let existingCamera: any = null;
        let matchedBy: "mac" | "serial" | "xaddr" | "name" | null = null;
        const tryFind = async (col: string, val: any) => {
          if (!val) return null;
          const { data } = await sb
            .from("cameras")
            .select("id, ip, rtsp_url, substream_url, xaddr, mac, serial, onvif_username, onvif_password, port, type, kind, name")
            .eq("gateway_id", gwAuth.gateway_id)
            .eq(col, val)
            .maybeSingle();
          return data || null;
        };
        existingCamera = await tryFind("mac", cam.mac);
        if (existingCamera) matchedBy = "mac";
        if (!existingCamera) {
          existingCamera = await tryFind("serial", cam.serial);
          if (existingCamera) matchedBy = "serial";
        }
        if (!existingCamera) {
          existingCamera = await tryFind("xaddr", cam.xaddr);
          if (existingCamera) matchedBy = "xaddr";
        }
        if (!existingCamera) {
          // Fall back to name ONLY when it is unambiguous within this gateway.
          const { data: nameMatches } = await sb
            .from("cameras")
            .select("id, ip, rtsp_url, substream_url, xaddr, mac, serial, onvif_username, onvif_password, port, type, kind, name")
            .eq("gateway_id", gwAuth.gateway_id)
            .eq("name", cam.name);
          if (nameMatches && nameMatches.length === 1) {
            existingCamera = nameMatches[0];
            matchedBy = "name";
          } else if (nameMatches && nameMatches.length > 1) {
            console.warn(
              `[registry-protection] Skipping name-based match for "${cam.name}" — ${nameMatches.length} ambiguous rows on gateway ${gwAuth.gateway_id}. ` +
              `Provide mac/serial/xaddr to disambiguate.`
            );
            continue;
          }
        }

        if (existingCamera) {
          // ===== REGISTRY PROTECTION =====
          // A registered camera's identity and connection settings are
          // IMMUTABLE from the gateway sync path. We only update mutable
          // runtime telemetry (status, resolution/fps, last_seen_at) and
          // record `discovered_ip` if the network address has drifted, so
          // the UI can prompt the user to confirm the change.
          const incomingIp = cam.ip || null;
          const ipChanged = !!incomingIp && !!existingCamera.ip && incomingIp !== existingCamera.ip;

          if (ipChanged && matchedBy !== "mac" && matchedBy !== "serial") {
            console.warn(
              `[registry-protection] Ignoring weak-match IP drift for camera ${existingCamera.id}: ` +
              `registered=${existingCamera.ip} discovered=${incomingIp} matched_by=${matchedBy}. MAC or serial required.`
            );
            continue;
          }

          const cameraStatus = normalizeCameraStatus(cam.status, !!existingCamera.rtsp_url);
          const updatePayload: Record<string, unknown> = {
            status: cameraStatus,
            resolution: cam.resolution || null,
            fps: cam.fps || null,
            vendor: cam.vendor || null,
            model: cam.model || null,
            last_seen_at: cameraStatus === "ONLINE" ? new Date().toISOString() : null,
          };
          if (ipChanged) {
            updatePayload.discovered_ip = incomingIp;
            updatePayload.discovered_ip_at = new Date().toISOString();
            console.warn(
              `[registry-protection] IP drift on camera ${existingCamera.id}: ` +
              `registered=${existingCamera.ip} discovered=${incomingIp} (NOT applied — awaiting user approval)`
            );
          }

          const { data, error } = await sb
            .from("cameras")
            .update(updatePayload)
            .eq("id", existingCamera.id)
            .select()
            .single();
          if (data) {
            results.push(data);
            if (cam.local_id) localToCloud[cam.local_id] = data.id;
          }
          if (error) console.error("Camera update error:", error.message);
        } else {
          // No existing record — only NVR rows and explicitly-added cameras
          // (kind === "NVR" or rows the user added through "Add Camera"
          // / "NVR_ADD") should be inserted. Plain discovery payloads with
          // no rtsp_url and no NVR kind are dropped to prevent the
          // registry from being polluted by background scans.
          const isNvrChannelOrUserAdded =
            (cam.kind || "CAMERA") === "NVR" ||
            !!parentCloudId ||
            !!maskedUrl;
          if (!isNvrChannelOrUserAdded) {
            console.warn(
              `[registry-protection] Skipped insert of unapproved discovered device "${cam.name}" (no rtsp_url, no NVR parent)`
            );
            continue;
          }

          const cameraStatus = normalizeCameraStatus(cam.status, !!maskedUrl);
          const { data, error } = await sb
            .from("cameras")
            .insert({
              tenant_id: gwAuth.tenant_id,
              gateway_id: gwAuth.gateway_id,
              name: cam.name,
              type: cam.type || "RTSP",
              kind: cam.kind || "CAMERA",
              parent_camera_id: parentCloudId,
              vendor: cam.vendor || null,
              model: cam.model || null,
              mac: cam.mac || null,
              serial: cam.serial || null,
              channel_number: cam.channel_number ?? null,
              substream_url: maskedSub,
              ip: cam.ip || null,
              port: cam.port || 80,
              rtsp_url: maskedUrl,
              status: cameraStatus,
              resolution: cam.resolution || null,
              fps: cam.fps || null,
              xaddr: cam.xaddr || null,
              last_seen_at: cameraStatus === "ONLINE" ? new Date().toISOString() : null,
            })
            .select()
            .single();
          if (data) {
            results.push(data);
            if (cam.local_id) localToCloud[cam.local_id] = data.id;
          }
          if (error) console.error("Camera insert error:", error.message);
        }
      }

      return json({ synced: results.length, cameras: results });
    }

    // ========================
    // CAMERA LIST BY GATEWAY (UI queries gateway cameras)
    // ========================
    const gwCamerasMatch = path.match(/^\/gateways\/([^/]+)\/cameras$/);
    if (gwCamerasMatch && method === "GET") {
      const gwId = gwCamerasMatch[1];
      const tenant_id = url.searchParams.get("tenant_id");
      const tErr = enforceUiTenant(tenant_id);
      if (tErr) return tErr;

      const { data, error } = await sb
        .from("cameras")
        .select("*")
        .eq("gateway_id", gwId)
        .eq("tenant_id", tenant_id)
        .order("created_at", { ascending: false });
      if (error) return err(error.message, 500);
      return json(data);
    }

    // ========================
    // EDGE DEVICES: CONNECTION CODES (UI: Add NVR / AI box)
    // ========================
    // A code for one device, valid 24 hours: the short code to type into an
    // installer, and a long key for the one-line install command.
    if (path === "/connection-codes" && method === "POST") {
      const body = await req.json().catch(() => ({}));
      const tenant_id = body?.tenant_id ?? null;
      const tErr = enforceUiTenant(tenant_id);
      if (tErr) return tErr;
      const aErr = requireAdmin();
      if (aErr) return aErr;

      const code = randomCode(12);
      const key = generateDeviceKey();
      const { data, error } = await sb
        .from("pairing_codes")
        .insert({
          tenant_id,
          code,
          key_hash: await hashToken(key),
          name: String(body?.name ?? "").trim().slice(0, 100) || null,
          kind: pickKind(body?.kind) ?? "aibox",
          platform: pickPlatform(body?.platform) ?? "linux",
          expires_at: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
        })
        .select("id, name, kind, platform, expires_at")
        .single();
      if (error) return err(error.message, 500);
      // The key is shown once, here; only its hash is kept.
      return json({ ...data, code: formatCode(code), key, server: await serverInfo() });
    }

    // ========================
    // EDGE DEVICES: CONFIG (device polls it)
    // ========================
    // The cameras this device hosts with a role, and what it needs to run
    // them: their stream credentials (from camera_secrets, for this device
    // only), the server's engine and the match settings.
    const configMatch = path.match(/^\/gateways\/([^/]+)\/config$/);
    if (configMatch && method === "GET") {
      const dev = await deviceFor(configMatch[1]);
      if (!dev) return err("Unauthorized", 401);
      const { data: hosted, error } = await sb
        .from("cameras")
        .select("id, name, ip, port, vendor, model, xaddr, rtsp_url, substream_url, edge_role, kind, channel_number")
        .eq("gateway_id", dev.gateway_id)
        .eq("tenant_id", dev.tenant_id)
        .not("edge_role", "is", null);
      if (error) return err(error.message, 500);
      // Without a licence the device runs no camera (and so detects no face);
      // with one, only the cameras it allows.
      const lic = await deviceLicence(dev);
      const cams = !lic.ok ? [] : (hosted ?? []).filter((c: { id: string }) => !lic.allowed || lic.allowed.has(c.id));
      const ids = cams.map((c: { id: string }) => c.id);
      const secrets: Record<string, { username: string | null; password: string | null; stream_url: string | null }> = {};
      if (ids.length) {
        const { data: rows } = await sb
          .from("camera_secrets")
          .select("camera_id, username, password, stream_url")
          .in("camera_id", ids);
        for (const r of rows ?? []) secrets[r.camera_id] = r;
      }
      return json({
        device: { id: dev.gateway_id, name: dev.name, kind: dev.kind },
        licensed: lic.ok,
        licence_error: lic.ok ? undefined : lic.refusal.error,
        unlicensed_cameras: (hosted ?? []).length - cams.length,
        cameras: cams.map((c: Record<string, unknown>) => {
          const sec = secrets[c.id as string];
          return {
            ...c,
            role: c.edge_role,
            // The full address when the server has it; else the device builds
            // one from the camera's address and credentials.
            stream_url: sec?.stream_url ?? null,
            username: sec?.username ?? null,
            password: sec?.password ?? null,
          };
        }),
        engine: await serverEngine(),
        // A device with no engine of its own fetches these and makes templates itself.
        device_engine: DEVICE_ENGINE,
        gallery: await galleryFacts(dev.tenant_id),
        match: { confidence: EDGE_MATCH_CONFIDENCE, raw_threshold: EDGE_RAW_THRESHOLD },
      });
    }

    /** The company's gallery as devices need to know it; counted at most every 30 s. */
    async function galleryFacts(tenantId: string): Promise<GalleryFacts> {
      const hit = galleryCache.get(tenantId);
      if (hit && Date.now() - hit.at < 30_000) return hit.value;
      const engine = await serverEngine();
      const counted = engine.model_version ?? DEVICE_ENGINE?.model_version ?? null;
      let q = sb.from("face_embeddings").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId);
      if (counted) q = q.eq("model_version", counted);
      const { count } = await q;
      const faces = count ?? 0;
      const { allowed, reason } = recognitionAllowed(faces, EDGE_RECOGNITION_LIMIT);
      const value: GalleryFacts = {
        faces,
        recognition_limit: EDGE_RECOGNITION_LIMIT,
        recognition_allowed: allowed,
        recognition_reason: reason,
        engines: galleryEngines(engine.model_version, DEVICE_ENGINE),
        device_engine: DEVICE_ENGINE?.model_version ?? null,
      };
      if (DEVICE_ENGINE) {
        const { data } = await sb.rpc("device_template_progress", { p_tenant_id: tenantId, p_model_version: DEVICE_ENGINE.model_version });
        const row = (Array.isArray(data) ? data[0] : data) as { photos?: number; missing?: number; unreadable?: number } | null;
        if (row) value.device_templates = { photos: Number(row.photos) || 0, missing: Number(row.missing) || 0, unreadable: Number(row.unreadable) || 0 };
      }
      galleryCache.set(tenantId, { at: Date.now(), value });
      return value;
    }

    /** Refuses the face recognition mode for a gallery too big to copy to a device. */
    async function recognitionRefusal(tenantId: string, role: unknown): Promise<Response | null> {
      if (pickRole(role) !== "recognition") return null;
      const g = await galleryFacts(tenantId);
      if (g.recognition_allowed) return null;
      return json({
        error: `Face recognition on the device is off: ${g.recognition_reason}. Choose face feature extraction: the device makes each face's template and the server matches it.`,
        recognition: "off",
      }, 409);
    }

    // ── shared by the three intake routes ──
    async function hostedCamera(dev: Device, cameraId: unknown): Promise<{ id: string; name: string; edge_role: string | null } | null> {
      if (typeof cameraId !== "string" || !UUID_RE.test(cameraId)) return null;
      const { data } = await sb
        .from("cameras")
        .select("id, name, edge_role")
        .eq("id", cameraId)
        .eq("gateway_id", dev.gateway_id)
        .eq("tenant_id", dev.tenant_id)
        .maybeSingle();
      return data ?? null;
    }

    function imageB64(x: unknown): string | null {
      if (typeof x !== "string" || !x) return null;
      const b64 = x.includes(",") ? x.slice(x.indexOf(",") + 1) : x;
      return b64.length <= MAX_IMAGE_B64 && /^[A-Za-z0-9+/=\s]+$/.test(b64) ? b64.replace(/\s+/g, "") : null;
    }

    /** The face photo of an event, in storage; a link the console can show for 30 days. */
    async function storeEventPhoto(tenantId: string, b64: string | null): Promise<{ url: string | null; path: string | null }> {
      if (!b64) return { url: null, path: null };
      try {
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const photoPath = `match-captures/${tenantId}/${new Date().toISOString().slice(0, 10)}/${crypto.randomUUID()}.jpg`;
        const { error } = await sb.storage.from("enrollment-images").upload(photoPath, bytes, { contentType: "image/jpeg" });
        if (error) return { url: null, path: null };
        const { data } = await sb.storage.from("enrollment-images").createSignedUrl(photoPath, THUMBNAIL_LINK_SECONDS);
        // Relative: the console serves the storage API on its own address,
        // while the functions reach it at an internal one.
        const url = data?.signedUrl ? (() => { const u = new URL(data.signedUrl); return u.pathname + u.search; })() : null;
        return { url, path: photoPath };
      } catch {
        return { url: null, path: null };
      }
    }

    /** A camera's last frame (its thumbnail in the console): over the previous one, in storage, with a link. */
    async function storeCameraThumbnail(tenantId: string, cameraId: string, b64: string): Promise<boolean> {
      try {
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const path = `camera-thumbnails/${tenantId}/${cameraId}.jpg`;
        // Replaced each minute: kept in caches no longer than that.
        const { error } = await sb.storage
          .from("enrollment-images")
          .upload(path, bytes, { contentType: "image/jpeg", upsert: true, cacheControl: "60" });
        if (error) return false;
        const { data } = await sb.storage.from("enrollment-images").createSignedUrl(path, THUMBNAIL_LINK_SECONDS);
        if (!data?.signedUrl) return false;
        // Relative, as for event photos: the console reaches storage on its own address.
        // A new link each time (its token changes), so the console shows the new frame.
        // When: the server's clock, not the device's.
        const signed = new URL(data.signedUrl);
        const { error: rowError } = await sb.from("camera_thumbnails").upsert(
          { camera_id: cameraId, tenant_id: tenantId, url: signed.pathname + signed.search, path, taken_at: new Date().toISOString() },
          { onConflict: "camera_id" },
        );
        return !rowError;
      } catch {
        return false;
      }
    }

    /** One recognition from a device: the event row, and an alert for a watched person. */
    async function recordEdgeEvent(
      dev: Device,
      cam: { id: string; name: string },
      ev: { person_id: string | null; confidence: number; photo: string | null; metadata: Record<string, unknown> },
    ): Promise<{ id: string | null; photoPath: string | null }> {
      const photo = await storeEventPhoto(dev.tenant_id, ev.photo);
      const { data: row, error } = await sb.from("verification_logs").insert({
        tenant_id: dev.tenant_id,
        camera_id: cam.id,
        person_id: ev.person_id,
        mode: "identify",
        confidence: Number.isFinite(ev.confidence) ? ev.confidence : 0,
        matched: !!ev.person_id,
        thumbnail_url: photo.url,
        metadata: {
          source: "edge",
          device_id: dev.gateway_id,
          device_name: dev.name,
          camera_name: cam.name,
          thumbnail_path: photo.path,
          ...ev.metadata,
        },
      }).select("id").single();
      if (error) throw new Error(error.message);
      if (ev.person_id) {
        background(fetch(`${supabaseUrl}/functions/v1/watchlist-api?action=trigger`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${serviceKey}` },
          body: JSON.stringify({
            tenant_id: dev.tenant_id, person_id: ev.person_id,
            camera_id: cam.id, camera_name: cam.name, confidence: ev.confidence,
          }),
        }).then((r) => r.body?.cancel()), "watchlist trigger");
      }
      return { id: (row as { id?: string } | null)?.id ?? null, photoPath: photo.path };
    }

    interface GalleryHit {
      person_id: string;
      display_name: string;
      tags?: string[] | null;
      /** what it matched with: the cosine, less the template's shift if it learned */
      confidence: number;
      cosine?: number;
      template_id?: string;
      learned?: boolean;
      /** what matched: the photo, a learned template, or its masked / visor-cut version */
      reference?: string;
    }

    /**
     * The company's people whose best template scores at least `threshold`,
     * best first. A face the engine found occluded (`occlusion`) is also
     * compared with masked and visor-cut versions of enrolment photos, at the
     * occluded-face gate for the same false-match rate (occludedSearch).
     */
    async function searchGallery(
      tenantId: string, embedding: number[], threshold: number, limit: number, modelVersion?: string,
      occluded?: { calibration: unknown; occlusion: unknown },
    ) {
      const occ = occluded ? occludedSearch(occluded.calibration, occluded.occlusion, threshold) : null;
      const { data, error } = modelVersion
        ? await sb.rpc("identify_face_version", {
          p_tenant_id: tenantId, p_embedding: embedding, p_model_version: modelVersion, p_threshold: threshold, p_limit: limit,
          ...(occ ?? {}),
        })
        : await sb.rpc("identify_face", {
          p_tenant_id: tenantId, p_embedding: embedding, p_threshold: threshold, p_limit: limit, ...(occ ?? {}),
        });
      if (error) throw new Error(error.message);
      return (data ?? []) as GalleryHit[];
    }

    /** Search the company's gallery for one template, at the edge match floor. */
    async function identifyTemplate(
      tenantId: string, embedding: number[], calibration: unknown, modelVersion?: string, occlusion?: unknown,
    ) {
      const floor = matchFloor(calibration, EDGE_MATCH_CONFIDENCE, EDGE_RAW_THRESHOLD);
      const occluded = occludedSearch(calibration, occlusion, floor) !== null;
      const top = (await searchGallery(tenantId, embedding, floor, 1, modelVersion, { calibration, occlusion }))[0];
      return {
        top: top ?? null,
        floor,
        occluded,
        confidence: top ? reportedConfidence(calibration, top.confidence) : 0,
      };
    }

    const learnSetting = new Map<string, { at: number; on: boolean }>();
    /** Whether the company's templates learn from camera matches (on unless turned off); read every 30 s at most. */
    async function learningOn(tenantId: string): Promise<boolean> {
      const hit = learnSetting.get(tenantId);
      if (hit && Date.now() - hit.at < 30_000) return hit.on;
      const { data } = await sb.from("recognition_settings").select("learn_from_cameras").eq("tenant_id", tenantId).maybeSingle();
      const on = (data as { learn_from_cameras?: boolean } | null)?.learn_from_cameras !== false;
      learnSetting.set(tenantId, { at: Date.now(), on });
      return on;
    }

    /**
     * Learn a sure match's face (template updating, see learnDecision): kept
     * with the template it matched and fused into it. Returns what happened,
     * for the event's record; never fails the request.
     */
    async function learnFrom(
      dev: Device,
      cam: { id: string },
      m: {
        top: GalleryHit | null; calibration: unknown; embedding: number[]; modelVersion: string | null;
        segments: unknown; eventId: string | null; photoPath: string | null; versioned: boolean;
        occlusion?: unknown;
      },
    ): Promise<{ learned: boolean; reason: string | null; captures?: number }> {
      try {
        const top = m.top;
        if (!top?.template_id || !m.modelVersion) return { learned: false, reason: "no template to learn" };
        if (!(await learningOn(dev.tenant_id))) return { learned: false, reason: "learning is off" };
        const near = await searchGallery(dev.tenant_id, m.embedding, top.confidence - EDGE_LEARN_MARGIN, 3,
          m.versioned ? m.modelVersion : undefined, { calibration: m.calibration, occlusion: m.occlusion });
        const other = near.find((h) => h.person_id !== top.person_id);
        const decision = learnDecision(m.calibration, top.confidence, other ? other.confidence : null, {
          fmr: EDGE_LEARN_FMR, confidence: EDGE_LEARN_CONFIDENCE, margin: EDGE_LEARN_MARGIN,
        });
        if (!decision.learn) return { learned: false, reason: decision.reason };
        const weights = networkWeights(m.segments, m.modelVersion, m.embedding.length);
        if (!weights) return { learned: false, reason: "the engine's networks are not known" };
        const { data, error } = await sb.rpc("learn_face_capture", {
          p_tenant_id: dev.tenant_id,
          p_template_id: top.template_id,
          p_embedding: m.embedding,
          p_model_version: m.modelVersion,
          p_weights: weights,
          p_shift: decision.shift,
          p_keep: decision.keep,
          p_gap_seconds: EDGE_LEARN_GAP_SECONDS,
          p_camera_id: cam.id,
          p_event_id: m.eventId,
          p_photo_path: m.photoPath,
          p_cosine: top.cosine ?? top.confidence,
          p_confidence: reportedConfidence(m.calibration, top.confidence),
          p_min_card: decision.minCard,
          // Matched through a masked or visor-cut version: a face in a mask is
          // anchored to that version (at the occluded gate as loose as the
          // photo's own anchor), or it could never be learned.
          ...(top.reference === "mask" || top.reference === "visor"
            ? { p_min_variant: occludedFloor(m.calibration, decision.minCard) ?? decision.minCard }
            : {}),
        });
        if (error) return { learned: false, reason: error.message };
        const row = (Array.isArray(data) ? data[0] : data) as { learned?: boolean; captures?: number; reason?: string | null } | null;
        const out = { learned: !!row?.learned, reason: row?.reason ?? null, captures: Number(row?.captures) || 0 };
        if (out.learned && m.eventId) {
          // The event says it taught the template (the console shows it).
          const { data: ev } = await sb.from("verification_logs").select("metadata").eq("id", m.eventId).maybeSingle();
          const meta = ((ev as { metadata?: Record<string, unknown> } | null)?.metadata ?? {}) as Record<string, unknown>;
          await sb.from("verification_logs").update({ metadata: { ...meta, learned: true, learned_captures: out.captures } })
            .eq("id", m.eventId);
        }
        return out;
      } catch (e) {
        return { learned: false, reason: e instanceof Error ? e.message : String(e) };
      }
    }

    /** What the event records of how it was matched: the views fused, and the template that matched. */
    function matchMeta(
      top: GalleryHit | null, views: Record<string, number>[], fused: { used?: number } | null, occluded = false,
    ) {
      const out: Record<string, unknown> = {};
      if (views.length) out.views = views;
      if (fused) out.fused = fused;
      if (occluded) out.occluded = true;
      if (top) {
        out.raw_cosine = top.cosine ?? top.confidence;
        out.template_learned = !!top.learned;
        if (top.reference) out.matched_via = top.reference;
      }
      return out;
    }

    function trackMeta(body: Record<string, unknown>, role: string): Record<string, unknown> {
      const pick = (k: string) => (body[k] !== undefined && JSON.stringify(body[k] ?? null).length <= 4096 ? body[k] : undefined);
      return {
        role,
        track_id: pick("track_id"),
        captured_at: pick("captured_at"),
        landmarks: pick("landmarks"),
        bbox: pick("bbox"),
        detector_score: pick("score"),
        quality: pick("quality"),
      };
    }

    // ========================
    // EDGE DEVICES: FACES (detection role)
    // ========================
    // The best face of a track, with its landmarks: the server extracts the
    // template, matches it, and records the event.
    const facesMatch = path.match(/^\/gateways\/([^/]+)\/faces$/);
    if (facesMatch && method === "POST") {
      const dev = await deviceFor(facesMatch[1]);
      if (!dev) return err("Unauthorized", 401);
      const body = await req.json().catch(() => null);
      if (!body || typeof body !== "object") return err("JSON body required");
      const cam = await hostedCamera(dev, body.camera_id);
      if (!cam) return err("This device does not host that camera", 404);
      const licErr = await licensedFor(dev, cam.id);
      if (licErr) return licErr;
      const photo = imageB64(body.image);
      if (!photo) return err("image (base64 JPEG) required");
      if (!INFERENCE_SERVER_URL) return err("No recognition engine configured on the server", 503);

      // The track's other best views come too (agents from 1.0.99): the engine
      // fuses them into one template, far surer than one blurred or turned view.
      const views = faceViews(body, imageB64);
      const many = views.images.length > 1;
      // Where the device's face is in its photo (x, y, width, height): the
      // face the engine reads must be that one, not one in the margin beside
      // it (a box the device put on a pattern next to someone's head).
      const asked = deviceBox(body.bbox);
      const res = await fetch(`${INFERENCE_SERVER_URL}/extract`, {
        method: "POST",
        headers: inferenceHeaders(licenceKey),
        body: JSON.stringify({
          image: `data:image/jpeg;base64,${photo}`,
          closeup_retry: true,
          ...(asked ? { face_box: cornersOf(asked) } : {}),
          ...(many ? { images: views.images.map((b) => `data:image/jpeg;base64,${b}`), weights: views.weights } : {}),
        }),
        signal: AbortSignal.timeout(60_000),
      });
      if (!res.ok) {
        const text = await res.text();
        return err(`The engine could not read the face (HTTP ${res.status}): ${text.slice(0, 200)}`, res.status >= 500 ? 502 : 400);
      }
      const extracted = await res.json();
      const embedding = parseEmbedding(extracted?.embedding);
      if (!embedding) return json({ no_face: true });
      if (!engineReadThisFace(asked, extracted?.bbox)) return json({ no_face: true, elsewhere: true });

      const { top, floor, occluded, confidence } = await identifyTemplate(
        dev.tenant_id, embedding, extracted.calibration, undefined, extracted.occlusion,
      );
      const fused = extracted?.fused && typeof extracted.fused === "object" ? extracted.fused : null;
      const event = await recordEdgeEvent(dev, cam, {
        person_id: top?.person_id ?? null,
        confidence,
        photo,
        metadata: {
          ...trackMeta(body, "detection"), cosine: top?.confidence ?? null, floor, model_version: extracted.model_version ?? null,
          ...matchMeta(top, views.meta, fused, occluded),
        },
      });
      keepEventFace(dev.tenant_id, event.id, extracted.model_version, embedding, extracted.calibration, extracted.occlusion);
      const learned = top
        ? await learnFrom(dev, cam, {
          top, calibration: extracted.calibration, embedding, modelVersion: extracted.model_version ?? null,
          segments: extracted.segments, eventId: event.id, photoPath: event.photoPath, versioned: false,
          occlusion: extracted.occlusion,
        })
        : null;
      return json({
        matched: !!top, person_id: top?.person_id ?? null, display_name: top?.display_name ?? null, confidence,
        views: fused?.used ?? 1, learned: !!learned?.learned,
      });
    }

    // ========================
    // EDGE DEVICES: EMBEDDINGS (extraction role)
    // ========================
    // The device made the template with its own engine: the server's, or the
    // built-in one whose template of every face the server keeps too. It is
    // matched among that engine's templates.
    const embMatch = path.match(/^\/gateways\/([^/]+)\/embeddings$/);
    if (embMatch && method === "POST") {
      const dev = await deviceFor(embMatch[1]);
      if (!dev) return err("Unauthorized", 401);
      const body = await req.json().catch(() => null);
      if (!body || typeof body !== "object") return err("JSON body required");
      const cam = await hostedCamera(dev, body.camera_id);
      if (!cam) return err("This device does not host that camera", 404);
      const licErr = await licensedFor(dev, cam.id);
      if (licErr) return licErr;
      const embedding = parseEmbedding(body.embedding);
      if (!embedding) return err("embedding required (numbers, or base64 float32)");
      const engine = await serverEngine();
      const kept = galleryEngines(engine.model_version, DEVICE_ENGINE);
      const mv = typeof body.model_version === "string" ? body.model_version : null;
      if (kept.length && (!mv || !kept.includes(mv))) {
        return err(
          `This server keeps no templates of this device's engine (${mv ?? "unknown"}), only of ${kept.join(" and ")}: ` +
          "its faces cannot be matched here. Use the face detection mode on this device instead.",
          409,
        );
      }
      const { top, floor, occluded, confidence } = await identifyTemplate(
        dev.tenant_id, embedding, body.calibration, mv ?? undefined, body.occlusion,
      );
      const fused = body.fused && typeof body.fused === "object" ? body.fused as { used?: number } : null;
      const event = await recordEdgeEvent(dev, cam, {
        person_id: top?.person_id ?? null,
        confidence,
        photo: imageB64(body.image),
        metadata: {
          ...trackMeta(body, "extraction"), cosine: top?.confidence ?? null, floor, model_version: body.model_version ?? null,
          ...matchMeta(top, faceViews(body, imageB64).meta, fused, occluded),
        },
      });
      // A search by photo compares the server engine's templates: the device's
      // own engine's are left for a rescan to make again from the photo.
      if (mv && mv === engine.model_version) {
        keepEventFace(dev.tenant_id, event.id, mv, embedding, body.calibration, body.occlusion);
      }
      const learned = top
        ? await learnFrom(dev, cam, {
          top, calibration: body.calibration, embedding, modelVersion: mv, segments: body.segments,
          eventId: event.id, photoPath: event.photoPath, versioned: true, occlusion: body.occlusion,
        })
        : null;
      return json({
        matched: !!top, person_id: top?.person_id ?? null, display_name: top?.display_name ?? null, confidence,
        learned: !!learned?.learned,
      });
    }

    // ========================
    // EDGE DEVICES: EVENTS (recognition role)
    // ========================
    // The device matched against its copy of the gallery: the server records
    // the result and raises the alerts.
    const eventsMatch = path.match(/^\/gateways\/([^/]+)\/events$/);
    if (eventsMatch && method === "POST") {
      const dev = await deviceFor(eventsMatch[1]);
      if (!dev) return err("Unauthorized", 401);
      const body = await req.json().catch(() => null);
      if (!body || typeof body !== "object") return err("JSON body required");
      const cam = await hostedCamera(dev, body.camera_id);
      if (!cam) return err("This device does not host that camera", 404);
      const licErr = await licensedFor(dev, cam.id);
      if (licErr) return licErr;
      let personId: string | null = null;
      if (body.person_id != null) {
        if (typeof body.person_id !== "string" || !UUID_RE.test(body.person_id)) return err("person_id must be a person's id");
        const { data: person } = await sb
          .from("persons")
          .select("id")
          .eq("id", body.person_id)
          .eq("tenant_id", dev.tenant_id)
          .maybeSingle();
        if (!person) return err("No such person in this company", 404);
        personId = person.id;
      }
      const confidence = Number(body.confidence);
      await recordEdgeEvent(dev, cam, {
        person_id: personId,
        confidence: Number.isFinite(confidence) ? Math.max(0, Math.min(1, confidence)) : 0,
        photo: imageB64(body.image),
        metadata: { ...trackMeta(body, "recognition"), cosine: Number.isFinite(Number(body.cosine)) ? Number(body.cosine) : null, model_version: body.model_version ?? null },
      });
      return json({ ok: true });
    }

    /** An event's face template, kept for rescans and searches by photo (after the response). */
    function keepEventFace(
      tenantId: string, eventId: string | null, modelVersion: unknown, embedding: number[], calibration: unknown,
      occlusion?: unknown,
    ) {
      if (!eventId || typeof modelVersion !== "string" || !modelVersion) return;
      background(
        sb.from("event_faces").upsert({
          event_id: eventId, tenant_id: tenantId, model_version: modelVersion, embedding,
          calibration: calibration && typeof calibration === "object" ? calibration : null, missing: null,
          occlusion: occlusion && typeof occlusion === "object" ? occlusion : null,
        }, { onConflict: "event_id" }).then(({ error }) => {
          if (error) throw new Error(error.message);
        }),
        "event face",
      );
    }

    /** A company's licence, for the console's recognition requests. */
    async function companyLicensed(tenantId: string): Promise<Response | null> {
      const lic = await companyLicence(sb, tenantId, {
        publicKey: Deno.env.get("AYONIX_LICENSE_PUBLIC_KEY") || undefined, serverId: SERVER_ID, engine: LICENCE_ENGINE,
      });
      if (lic.ok) licenceKey = lic.key;
      return lic.ok ? null : json(licenceRefusal(lic), 402);
    }

    /** A face's template from the engine: none when it finds no face. */
    async function extractFace(
      b64: string,
    ): Promise<{ embedding: number[] | null; calibration: unknown; modelVersion: string | null; occlusion: unknown }> {
      const res = await fetch(`${INFERENCE_SERVER_URL}/extract`, {
        method: "POST",
        headers: inferenceHeaders(licenceKey),
        body: JSON.stringify({ image: `data:image/jpeg;base64,${b64}`, closeup_retry: true }),
        signal: AbortSignal.timeout(60_000),
      });
      if (!res.ok) {
        const text = await res.text();
        // 4xx: the photo itself (not an image, too large); 5xx: the engine.
        throw Object.assign(new Error(`The engine could not read the face (HTTP ${res.status}): ${text.slice(0, 200)}`), { status: res.status });
      }
      const out = await res.json();
      return {
        embedding: parseEmbedding(out?.embedding),
        calibration: out?.calibration ?? null,
        modelVersion: typeof out?.model_version === "string" ? out.model_version : null,
        occlusion: out?.occlusion ?? null,
      };
    }

    interface QueuedEvent {
      id: string;
      created_at: string;
      person_id: string | null;
      thumbnail_url: string | null;
      metadata: Record<string, unknown> | null;
    }
    interface KeptFace {
      event_id: string;
      model_version: string | null;
      embedding: number[] | null;
      calibration: unknown;
      occlusion?: unknown;
    }

    /** An event's photo as base64, read back from storage: null when it kept none. */
    async function eventPhotoB64(tenantId: string, ev: QueuedEvent): Promise<string | null> {
      const photo = eventPhoto(tenantId, ev.thumbnail_url, ev.metadata);
      if (!photo) return null;
      if ("b64" in photo) return photo.b64;
      const { data, error } = await sb.storage.from(PHOTO_BUCKET).download(photo.path);
      if (error || !data) return null;
      const bytes = new Uint8Array(await data.arrayBuffer());
      return bytes.length > 0 && bytes.length <= MAX_PHOTO_BYTES ? bytesToBase64(bytes) : null;
    }

    /**
     * Match one event again against the people enrolled now: with its kept
     * template when the server's engine made it, else from its photo. What it
     * finds is kept beside the event's own result; no alert, nothing learned.
     */
    async function rescanEvent(tenantId: string, ev: QueuedEvent, kept: KeptFace | null, engineVersion: string | null): Promise<RescanResult> {
      const now = new Date().toISOString();
      const save = async (row: Record<string, unknown>) => {
        const { error } = await sb.from("event_faces").upsert(
          { event_id: ev.id, tenant_id: tenantId, rematched_at: now, updated_at: now, ...row },
          { onConflict: "event_id" },
        );
        if (error) throw new Error(error.message);
      };
      try {
        let face: { embedding: number[] | null; calibration: unknown; modelVersion: string | null; occlusion: unknown } | null = null;
        const keptTemplate = kept?.embedding ? parseEmbedding(kept.embedding) : null;
        if (keptTemplate && kept?.model_version && kept.model_version === engineVersion) {
          face = {
            embedding: keptTemplate, calibration: kept.calibration ?? null, modelVersion: kept.model_version,
            occlusion: kept.occlusion ?? null,
          };
        } else {
          const photo = await eventPhotoB64(tenantId, ev);
          const missing = photo ? null : "no_photo";
          if (photo) face = await extractFace(photo);
          if (missing || !face?.embedding) {
            const why = missing ?? "no_face";
            await save({
              model_version: null, embedding: null, calibration: null, missing: why,
              rematch_person_id: null, rematch_confidence: null, rematch_cosine: null,
            });
            return rescanResult(ev.id, ev.person_id, { missing: why });
          }
        }
        const embedding = face.embedding!;
        const { top, confidence } = await identifyTemplate(tenantId, embedding, face.calibration, undefined, face.occlusion);
        await save({
          model_version: face.modelVersion ?? engineVersion,
          embedding,
          calibration: face.calibration && typeof face.calibration === "object" ? face.calibration : null,
          occlusion: face.occlusion && typeof face.occlusion === "object" ? face.occlusion : null,
          missing: null,
          rematch_person_id: top?.person_id ?? null,
          rematch_confidence: top ? confidence : null,
          rematch_cosine: top ? top.cosine ?? top.confidence : null,
        });
        const person: FoundPerson | null = top
          ? { id: top.person_id, display_name: top.display_name, tags: Array.isArray(top.tags) ? top.tags : [] }
          : null;
        return rescanResult(ev.id, ev.person_id, { person, confidence: top ? confidence : null });
      } catch (e) {
        return { ...rescanResult(ev.id, ev.person_id, { person: null, confidence: null }), error: e instanceof Error ? e.message : String(e) };
      }
    }

    // ========================
    // EVENT HISTORY: RESCAN (UI, administrators)
    // ========================
    // Past events matched again against the people enrolled now, a page at a
    // time, newest first: the console asks for the page after the last event
    // it got until there is none. Each event keeps its own result; what the
    // rescan finds is kept beside it (event_faces).
    if (path === "/events/rescan" && method === "POST") {
      const ask = parseRescanRequest(await req.json().catch(() => null));
      if ("error" in ask) return err(ask.error);
      const tErr = enforceUiTenant(ask.tenantId);
      if (tErr) return tErr;
      if (!uiUserIsPlatformAdmin && !uiUserIsAdmin) return err("Only an administrator can rescan events", 403);
      const range = { p_tenant_id: ask.tenantId, p_scope: ask.scope, p_since: ask.since, p_until: ask.until };
      if (ask.countOnly) {
        const { data, error } = await sb.rpc("event_rescan_count", range);
        if (error) return err(error.message, 500);
        return json({ total: Number(data) || 0 });
      }
      const licErr = await companyLicensed(ask.tenantId);
      if (licErr) return licErr;
      if (!INFERENCE_SERVER_URL) return err("No recognition engine configured on the server", 503);
      const engine = await serverEngine();
      const { data: rows, error } = await sb.rpc("event_rescan_queue", {
        ...range, p_after_created: ask.after?.created_at ?? null, p_after_id: ask.after?.id ?? null, p_limit: ask.limit,
      });
      if (error) return err(error.message, 500);
      const queue = (rows ?? []) as QueuedEvent[];
      const kept = new Map<string, KeptFace>();
      if (queue.length) {
        const { data: faces } = await sb.from("event_faces")
          .select("event_id, model_version, embedding, calibration, occlusion")
          .in("event_id", queue.map((r) => r.id));
        for (const f of (faces ?? []) as KeptFace[]) kept.set(f.event_id, f);
      }
      const results: RescanResult[] = [];
      for (const ev of queue) results.push(await rescanEvent(ask.tenantId, ev, kept.get(ev.id) ?? null, engine.model_version));
      const last = queue[queue.length - 1];
      return json({
        results,
        next: last && queue.length === ask.limit ? { created_at: last.created_at, id: last.id } : null,
      });
    }

    // ========================
    // EVENT HISTORY: SEARCH BY PHOTO (UI)
    // ========================
    // The events a face appears in: the photo's largest face against the
    // events' kept templates (the server engine's), most alike first, with
    // how much of the period could be searched.
    if (path === "/events/search" && method === "POST") {
      const body = await req.json().catch(() => null);
      const ask = parseSearchRequest(body);
      if ("error" in ask) return err(ask.error);
      const tErr = enforceUiTenant(ask.tenantId);
      if (tErr) return tErr;
      // A photo, or the template of a face the console has read already
      // (Verification's Image check reads each face once, for people and events).
      const raw = body as Record<string, unknown>;
      const given = parseEmbedding(raw.embedding);
      const photo = given ? null : imageB64(raw.image);
      if (!given && !photo) return err("image (a photo, base64) or embedding required");
      const licErr = await companyLicensed(ask.tenantId);
      if (licErr) return licErr;
      let face: { embedding: number[] | null; calibration: unknown; modelVersion: string | null };
      if (given) {
        face = {
          embedding: given,
          calibration: raw.calibration ?? null,
          modelVersion: typeof raw.model_version === "string" && raw.model_version ? raw.model_version : null,
        };
      } else {
        if (!INFERENCE_SERVER_URL) return err("No recognition engine configured on the server", 503);
        try {
          face = await extractFace(photo!);
        } catch (e) {
          const status = (e as { status?: number }).status ?? 502;
          if (status >= 400 && status < 500) return err("The photo could not be read as an image: choose a JPEG or PNG photo", 400);
          return err(e instanceof Error ? e.message : String(e), 502);
        }
      }
      if (!face.embedding) return json({ face: false, events: [], indexed: 0, total: 0 });
      const modelVersion = face.modelVersion ?? (await serverEngine()).model_version;
      const floor = searchFloor(face.calibration, ask.closeness, EDGE_MATCH_CONFIDENCE, EDGE_RAW_THRESHOLD);
      const [hits, coverage] = await Promise.all([
        sb.rpc("search_event_faces", {
          p_tenant_id: ask.tenantId, p_embedding: face.embedding, p_model_version: modelVersion, p_threshold: floor,
          p_limit: ask.limit, p_since: ask.since, p_until: ask.until,
        }),
        sb.rpc("event_search_coverage", { p_tenant_id: ask.tenantId, p_model_version: modelVersion, p_since: ask.since, p_until: ask.until }),
      ]);
      if (hits.error) return err(hits.error.message, 500);
      const found = (hits.data ?? []) as { event_id: string; cosine: number }[];
      // A search for a face is written to the company's audit trail under the
      // searcher's name, here where the search runs, so that it is recorded
      // however the API was called. What is recorded: the period, how close
      // a likeness was asked for and how many events came back. Never the
      // photo or the template. A search that cannot be recorded is not
      // answered; a database from before the audit trail has no such
      // function and answers as it always did.
      if (uiUserDb) {
        const { error: auditErr } = await uiUserDb.rpc("audit_log_action", {
          p_tenant: ask.tenantId, p_action: "biometric.search", p_entity_type: "search", p_entity_id: null,
          p_summary: "Search by photo",
          p_details: { by: given ? "face" : "photo", results: found.length, since: ask.since, until: ask.until, closeness: ask.closeness },
        });
        if (auditErr && !["PGRST202", "42883"].includes(auditErr.code ?? "")) {
          console.error("photo search not recorded:", auditErr.message);
          return err("The search could not be recorded in the audit trail, so it was not run. Try again.", 500);
        }
      }
      const cov = (Array.isArray(coverage.data) ? coverage.data[0] : coverage.data) as { total?: number; indexed?: number } | null;
      let events: Record<string, unknown>[] = [];
      if (found.length) {
        const { data, error } = await sb.from("verification_logs").select(EVENT_HISTORY_SELECT)
          .eq("tenant_id", ask.tenantId).in("id", found.map((h) => h.event_id));
        if (error) return err(error.message, 500);
        const byId = new Map(((data ?? []) as unknown as Record<string, unknown>[]).map((r) => [r.id as string, r]));
        events = found.flatMap((h) => {
          const row = byId.get(h.event_id);
          return row ? [{ ...row, similarity: reportedConfidence(face.calibration, h.cosine), cosine: h.cosine }] : [];
        });
      }
      return json({ face: true, events, indexed: Number(cov?.indexed) || 0, total: Number(cov?.total) || 0, floor });
    }

    // ========================
    // CAMERAS: ENROL A FACE (UI, administrators and operators)
    // ========================
    // A face a camera saw becomes an enrolment photo: of someone enrolled
    // already, or of a new person. Its template is the event's own when the
    // server's engine made it (as kept for rescans), else made now from the
    // event's photo. The photo is copied in with the person's others and the
    // template linked to it, so removing that photo removes the template; the
    // devices' engine gets its template of it as for any enrolment photo.
    if (path === "/events/enrol" && method === "POST") {
      const ask = parseEnrolRequest(await req.json().catch(() => null));
      if ("error" in ask) return err(ask.error);
      const tErr = enforceUiTenant(ask.tenantId);
      if (tErr) return tErr;
      if (!uiUserIsPlatformAdmin && !uiUserIsAdmin && !uiUserIsOperator) {
        return err("Only an administrator or an operator can enrol people", 403);
      }
      const licErr = await companyLicensed(ask.tenantId);
      if (licErr) return licErr;
      if (!INFERENCE_SERVER_URL) return err("No recognition engine configured on the server", 503);

      const { data: ev, error: evErr } = await sb.from("verification_logs")
        .select("id, created_at, person_id, camera_id, thumbnail_url, metadata")
        .eq("id", ask.eventId).eq("tenant_id", ask.tenantId).maybeSingle();
      if (evErr) return err(evErr.message, 500);
      if (!ev) return err("No such event in this company", 404);
      const event = ev as QueuedEvent & { camera_id: string | null };
      const photo = await eventPhotoB64(ask.tenantId, event);
      if (!photo) return err("This face's photo was not kept, so it cannot be enrolled", 422);

      const engine = await serverEngine();
      if (!engine.model_version) return err("The recognition engine is not answering: try again in a minute", 503);
      const { data: keptRow } = await sb.from("event_faces")
        .select("model_version, embedding, calibration").eq("event_id", event.id).maybeSingle();
      const kept = keptRow as Omit<KeptFace, "event_id"> | null;
      let embedding = kept?.model_version === engine.model_version ? parseEmbedding(kept?.embedding) : null;
      let calibration: unknown = kept?.calibration ?? null;
      const from = embedding ? "event" : "photo";
      if (!embedding) {
        try {
          const face = await extractFace(photo);
          embedding = face.embedding;
          calibration = face.calibration;
        } catch (e) {
          const status = (e as { status?: number }).status ?? 502;
          if (status >= 400 && status < 500) return err("This face's photo could not be read", 422);
          return err(e instanceof Error ? e.message : String(e), 502);
        }
        if (!embedding) return err("No face could be found in this photo, so it cannot be enrolled", 422);
      }

      // Who: someone enrolled, or a new person.
      let person: { id: string; display_name: string; status: string };
      const created = !ask.personId;
      if (ask.personId) {
        const { data } = await sb.from("persons").select("id, display_name, status")
          .eq("id", ask.personId).eq("tenant_id", ask.tenantId).maybeSingle();
        if (!data) return err("No such person in this company", 404);
        person = data;
        // The face must be this person: compared with their enrolment photos
        // (as enrolled, not as learned since) at the engine's 1:1 gate. A
        // stranger's face added to someone makes every later sighting of the
        // stranger match them, surely, since it is their own photo.
        const { data: tpls, error: tplErr } = await sb.from("face_embeddings")
          .select("embedding, card_embedding").eq("tenant_id", ask.tenantId).eq("person_id", person.id)
          .eq("model_version", engine.model_version);
        if (tplErr) return err(tplErr.message, 500);
        const photos = ((tpls ?? []) as { embedding: unknown; card_embedding: unknown }[])
          .map((t) => parseEmbedding(t.card_embedding) ?? parseEmbedding(t.embedding))
          .filter((e): e is number[] => !!e);
        const agreement = enrolmentAgreement(calibration, embedding, photos);
        if (agreement && !agreement.agrees) {
          const pct = Math.round(reportedConfidence(calibration, agreement.best) * 100);
          return json({
            error: `This face does not look like ${person.display_name} (${pct}% alike; the same person reads 50% or more). ` +
              "Enrol it as a new person, or choose the person it is.",
            code: "not_same_person",
            similarity: reportedConfidence(calibration, agreement.best),
          }, 409);
        }
      } else {
        const { data, error } = await sb.from("persons").insert({
          tenant_id: ask.tenantId, display_name: ask.person!.display_name, surname: ask.person!.surname,
          tags: ask.person!.tags, status: "enrolled",
        }).select("id, display_name, status").single();
        if (error || !data) return err(`The person could not be added: ${error?.message ?? "no row"}`, 500);
        person = data;
      }

      const bytes = base64ToBytes(photo);
      const photoPath = enrolledPhotoPath(ask.tenantId, person.id, crypto.randomUUID());
      let photoId: string | null = null;
      // A step failed: what was added for it goes, so nothing is left half made.
      const undo = async () => {
        if (created) await sb.from("persons").delete().eq("id", person.id).eq("tenant_id", ask.tenantId);
        else if (photoId) await sb.from("enrollment_images").delete().eq("id", photoId);
        await sb.storage.from(PHOTO_BUCKET).remove([photoPath]);
      };
      const stored = await sb.storage.from(PHOTO_BUCKET).upload(photoPath, bytes, { contentType: "image/jpeg" });
      if (stored.error) {
        await undo();
        return err(`The photo could not be stored: ${stored.error.message}`, 500);
      }
      const { data: img, error: imgErr } = await sb.from("enrollment_images").insert({
        tenant_id: ask.tenantId, person_id: person.id, source: "CAMERA_CAPTURE", camera_id: event.camera_id,
        image_url: photoPath, quality_score: enrolledQuality(event.metadata, bytes.length),
      }).select("id").single();
      if (imgErr || !img) {
        await undo();
        return err(`The photo could not be recorded: ${imgErr?.message ?? "no row"}`, 500);
      }
      photoId = img.id as string;
      const { error: feErr } = await sb.from("face_embeddings").insert({
        tenant_id: ask.tenantId, person_id: person.id, embedding, model_version: engine.model_version,
        enrollment_image_id: photoId,
      });
      if (feErr) {
        await undo();
        return err(`The face template could not be stored: ${feErr.message}`, 500);
      }
      if (person.status !== "enrolled") {
        await sb.from("persons").update({ status: "enrolled" }).eq("id", person.id).eq("tenant_id", ask.tenantId);
      }
      // The event: what a rescan finds now (this face is the person's own),
      // beside its own result, which stays.
      const now = new Date().toISOString();
      const { error: faceErr } = await sb.from("event_faces").upsert({
        event_id: event.id, tenant_id: ask.tenantId, model_version: engine.model_version, embedding,
        calibration: calibration && typeof calibration === "object" ? calibration : null, missing: null,
        rematch_person_id: person.id, rematch_confidence: 1, rematch_cosine: 1, rematched_at: now, updated_at: now,
      }, { onConflict: "event_id" });
      if (faceErr) console.warn("[enrol] event face:", faceErr.message);
      galleryCache.delete(ask.tenantId);
      return json({
        ok: true, created, template: from, photo_id: photoId,
        person: { id: person.id, display_name: person.display_name },
      });
    }

    // ========================
    // CAMERA THUMBNAILS (devices, once a minute)
    // ========================
    // The last frame of each camera the device reads, for the console's
    // Cameras page. Only the device's own cameras; a few at a time.
    const thumbsMatch = path.match(/^\/gateways\/([^/]+)\/thumbnails$/);
    if (thumbsMatch && method === "POST") {
      const gwAuth = await deviceFor(thumbsMatch[1]);
      if (!gwAuth) return err("Unauthorized", 401);
      const body = await req.json().catch(() => ({}));
      const items = (Array.isArray(body?.thumbnails) ? body.thumbnails : [])
        .slice(0, 16)
        .filter((x: unknown): x is { camera_id: string; image: string } =>
          !!x && typeof (x as { camera_id?: unknown }).camera_id === "string" && UUID_RE.test((x as { camera_id: string }).camera_id));
      if (!items.length) return json({ ok: true, stored: 0 });
      const { data: mine } = await sb
        .from("cameras")
        .select("id, tenant_id")
        .in("id", items.map((x: { camera_id: string }) => x.camera_id))
        .eq("gateway_id", gwAuth.gateway_id);
      const hosted = new Map((mine ?? []).map((c: { id: string; tenant_id: string }) => [c.id, c.tenant_id]));
      let stored = 0;
      for (const item of items) {
        const tenantId = hosted.get(item.camera_id);
        const b64 = imageB64(item.image);
        if (!tenantId || !b64) continue;
        if (await storeCameraThumbnail(tenantId as string, item.camera_id, b64)) stored++;
      }
      return json({ ok: true, stored });
    }

    // ========================
    // EDGE DEVICES: GALLERY (recognition role keeps a copy)
    // ========================
    const galleryVersionMatch = path.match(/^\/gateways\/([^/]+)\/gallery\/version$/);
    if (galleryVersionMatch && method === "GET") {
      const dev = await deviceFor(galleryVersionMatch[1]);
      if (!dev) return err("Unauthorized", 401);
      const galleryLic = await deviceLicence(dev);
      if (!galleryLic.ok) return json(galleryLic.refusal, 402);
      const mv = url.searchParams.get("model_version");
      if (!mv) return err("model_version required");
      // Changes when a template is added or removed, or a person renamed.
      const { count } = await sb
        .from("face_embeddings")
        .select("id", { count: "exact", head: true })
        .eq("tenant_id", dev.tenant_id)
        .eq("model_version", mv);
      const { data: newest } = await sb
        .from("face_embeddings")
        .select("created_at")
        .eq("tenant_id", dev.tenant_id)
        .eq("model_version", mv)
        .order("created_at", { ascending: false })
        .limit(1);
      const { data: renamed } = await sb
        .from("persons")
        .select("updated_at")
        .eq("tenant_id", dev.tenant_id)
        .order("updated_at", { ascending: false })
        .limit(1);
      // A template that learned (or forgot) a camera face changes too.
      const { data: learnedRow } = await sb
        .from("face_embeddings")
        .select("learned_at")
        .eq("tenant_id", dev.tenant_id)
        .eq("model_version", mv)
        .not("learned_at", "is", null)
        .order("learned_at", { ascending: false })
        .limit(1);
      const { count: learnedCount } = await sb
        .from("face_embeddings")
        .select("id", { count: "exact", head: true })
        .eq("tenant_id", dev.tenant_id)
        .eq("model_version", mv)
        .gt("score_shift", 0);
      const learned = learnedCount ? `:${learnedCount}:${learnedRow?.[0]?.learned_at ?? ""}` : "";
      return json({ version: `${count ?? 0}:${newest?.[0]?.created_at ?? ""}:${renamed?.[0]?.updated_at ?? ""}${learned}`, count: count ?? 0 });
    }

    const galleryMatch = path.match(/^\/gateways\/([^/]+)\/gallery$/);
    if (galleryMatch && method === "GET") {
      const dev = await deviceFor(galleryMatch[1]);
      if (!dev) return err("Unauthorized", 401);
      const galleryLic = await deviceLicence(dev);
      if (!galleryLic.ok) return json(galleryLic.refusal, 402);
      const mv = url.searchParams.get("model_version");
      if (!mv) return err("model_version required");
      const after = url.searchParams.get("after");
      const limit = Math.min(1000, Math.max(1, Number(url.searchParams.get("limit")) || 500));
      let q = sb
        .from("face_embeddings")
        .select("id, person_id, embedding, score_shift")
        .eq("tenant_id", dev.tenant_id)
        .eq("model_version", mv)
        .order("id", { ascending: true })
        .limit(limit);
      if (after) {
        if (!UUID_RE.test(after)) return err("after must be a template id");
        q = q.gt("id", after);
      }
      const { data: rows, error } = await q;
      if (error) return err(error.message, 500);
      const personIds = [...new Set((rows ?? []).map((r: { person_id: string }) => r.person_id))];
      const { data: persons } = personIds.length
        ? await sb.from("persons").select("id, display_name, tags").eq("tenant_id", dev.tenant_id).in("id", personIds)
        : { data: [] };
      return json({
        templates: (rows ?? [])
          .filter((r: { embedding: number[] | null }) => Array.isArray(r.embedding) && r.embedding.length > 0)
          .map((r: { id: string; person_id: string; embedding: number[]; score_shift?: number | null }) => ({
            id: r.id, person_id: r.person_id, embedding: float32ToBase64(r.embedding),
            // A template that learned camera faces scores this much lower (as the server scores it).
            ...(r.score_shift ? { shift: r.score_shift } : {}),
          })),
        persons: persons ?? [],
        next: rows && rows.length === limit ? rows[rows.length - 1].id : null,
      });
    }

    // ========================
    // CAMERAS ON EDGE DEVICES (UI)
    // ========================
    // Adding a camera to a device, and changing its role or its host. The
    // credentials go to camera_secrets, never back to the console.
    function str(x: unknown, max: number): string | null {
      return typeof x === "string" && x.trim() ? x.trim().slice(0, max) : null;
    }
    function maskUrl(u: string | null): string | null {
      return u ? u.replace(/:\/\/([^:/@]+):([^@]+)@/, "://***:***@") : null;
    }
    function streamUrlOk(u: string | null): boolean {
      return !u || /^(rtsps?|https?):\/\/[^\s]+$/i.test(u);
    }
    async function companyDevice(tenantId: string, gatewayId: unknown): Promise<{ id: string } | Response> {
      if (typeof gatewayId !== "string" || !UUID_RE.test(gatewayId)) return err("gateway_id must be a device's id");
      const { data } = await sb.from("gateways").select("id, tenant_id, status").eq("id", gatewayId).maybeSingle();
      if (!data || data.tenant_id !== tenantId) return err("No such device", 404);
      if (data.status === "REVOKED") return err("That device has been revoked", 409);
      return { id: data.id };
    }
    async function saveSecrets(cameraId: string, tenantId: string, body: Record<string, unknown>) {
      const touched = ["username", "password", "rtsp_url"].some((k) => body[k] !== undefined);
      if (!touched) return null;
      const { data: old } = await sb.from("camera_secrets").select("username, password, stream_url").eq("camera_id", cameraId).maybeSingle();
      const keep = (k: string, oldValue: string | null, max: number) =>
        body[k] === undefined ? oldValue : body[k] === null ? null : str(body[k], max);
      const { error } = await sb.from("camera_secrets").upsert({
        camera_id: cameraId,
        tenant_id: tenantId,
        username: keep("username", old?.username ?? null, 200),
        password: keep("password", old?.password ?? null, 200),
        stream_url: keep("rtsp_url", old?.stream_url ?? null, 1000),
        updated_at: new Date().toISOString(),
      });
      return error;
    }

    if (path === "/cameras" && method === "POST") {
      const body = await req.json().catch(() => ({}));
      const tErr = enforceUiTenant(body?.tenant_id ?? null);
      if (tErr) return tErr;
      const aErr = requireAdmin();
      if (aErr) return aErr;
      const name = str(body.name, 100);
      if (!name) return err("name required");
      const device = await companyDevice(body.tenant_id, body.gateway_id);
      if (device instanceof Response) return device;
      const rtsp = str(body.rtsp_url, 1000);
      if (!streamUrlOk(rtsp)) return err("rtsp_url must be an rtsp:// (or http://) address");
      if (body.edge_role != null && !pickRole(body.edge_role)) return err("edge_role must be detection, extraction or recognition");
      const recErr = await recognitionRefusal(body.tenant_id, body.edge_role);
      if (recErr) return recErr;
      const port = Number(body.port);
      const { data: cam, error } = await sb
        .from("cameras")
        .insert({
          tenant_id: body.tenant_id,
          gateway_id: device.id,
          name,
          type: rtsp ? "RTSP" : "ONVIF",
          ip: str(body.ip, 100),
          port: Number.isInteger(port) && port > 0 && port < 65536 ? port : 80,
          vendor: str(body.vendor, 100),
          model: str(body.model, 100),
          mac: str(body.mac, 50),
          serial: str(body.serial, 100),
          xaddr: str(body.xaddr, 500),
          rtsp_url: maskUrl(rtsp),
          onvif_username: str(body.username, 200),
          edge_role: pickRole(body.edge_role),
          status: "UNKNOWN",
        })
        .select()
        .single();
      if (error) {
        if ((error as { code?: string }).code === "23505") return err(`A camera named "${name}" is already on that device`, 409);
        // The database's licence check: no licence, or no camera left on it.
        if ((error as { code?: string }).code === "PT402") return json({ error: error.message, licence: "cameras" }, 402);
        return err(error.message, 500);
      }
      const secErr = await saveSecrets(cam.id, body.tenant_id, body);
      if (secErr) return err(secErr.message, 500);
      return json(cam);
    }

    // ========================
    // VMS (UI, administrators)
    // ========================
    // Connect to a video management system: test signs in and counts its
    // cameras; connect adds the VMS as an NVR-like group and each of its
    // cameras under it, read by the chosen device from the VMS server's own
    // streams (the login is kept in camera_secrets, as an NVR's is). Connecting
    // again adds what is new and brings the others' addresses up to date.
    if (path === "/vms" && method === "POST") {
      const ask = parseVmsRequest(await req.json().catch(() => null));
      if ("error" in ask) return err(ask.error);
      const tErr = enforceUiTenant(ask.tenantId);
      if (tErr) return tErr;
      const aErr = requireAdmin();
      if (aErr) return aErr;
      let read: VmsRead;
      try {
        read = await readVms(ask, lanFetch);
      } catch (e) {
        return err((e as Error).message, 502);
      }
      if (ask.test) {
        const known = read.cameras.filter((c) => c.online !== null);
        return json({ ok: true, cameras: read.cameras.length, online: known.length ? known.filter((c) => c.online).length : undefined, note: read.note });
      }
      const device = await companyDevice(ask.tenantId, ask.gatewayId);
      if (device instanceof Response) return device;
      const at = new URL(read.base);
      const host = at.hostname;
      const port = Number(at.port) || (at.protocol === "http:" ? 80 : 443);
      const login = { username: ask.username, password: ask.password };
      const { vendor, product } = VMS_NAMES[ask.platform];
      const groupName = `${product} ${host}`.slice(0, 100);
      let { data: group } = await sb.from("cameras").select("id").eq("tenant_id", ask.tenantId)
        .eq("gateway_id", device.id).eq("kind", "NVR").eq("name", groupName).maybeSingle();
      if (!group) {
        const made = await sb.from("cameras").insert({
          tenant_id: ask.tenantId, gateway_id: device.id, name: groupName, kind: "NVR", type: "RTSP",
          ip: host, port, vendor, model: product, onvif_username: ask.username,
          edge_role: null, status: "UNKNOWN",
        }).select("id").single();
        if (made.error) return err(made.error.message, 500);
        group = made.data;
      }
      const groupSecret = await saveSecrets(group!.id, ask.tenantId, login);
      if (groupSecret) return err(groupSecret.message, 500);
      const { data: before } = await sb.from("cameras").select("id, name").eq("tenant_id", ask.tenantId).eq("parent_camera_id", group!.id);
      const have = new Map((before ?? []).map((c: { id: string; name: string }) => [c.name, c.id]));
      // Only what the camera's stream needs is kept with it: a HikCentral
      // address carries its own permission, and a login would break it.
      const streamLogin = read.streamLogin ? login : { username: null, password: null };
      const shown = (url: string) => read.streamLogin ? maskLogin(url) : url.replace(/^(rtsps?:\/\/[^/]+)\/.*$/i, "$1/***");
      const added: string[] = [];
      const refused: { name: string; error: string }[] = [];
      for (const cam of read.cameras) {
        let stream: string;
        try {
          stream = await read.stream(cam);
        } catch (e) {
          refused.push({ name: cam.name, error: (e as Error).message });
          continue;
        }
        const old = have.get(cam.name);
        if (old) {
          // Added before: its address and login are brought up to date.
          const { error } = await sb.from("cameras").update({ rtsp_url: shown(stream) }).eq("id", old).eq("tenant_id", ask.tenantId);
          const secErr = error ?? await saveSecrets(old, ask.tenantId, { ...streamLogin, rtsp_url: stream });
          refused.push({ name: cam.name, error: secErr ? secErr.message : "already added" });
          continue;
        }
        const { data: row, error } = await sb.from("cameras").insert({
          tenant_id: ask.tenantId, gateway_id: device.id, parent_camera_id: group!.id,
          name: cam.name, kind: "CAMERA", type: "RTSP", ip: cam.ip ?? host, port,
          vendor: cam.vendor, model: cam.model, rtsp_url: shown(stream),
          onvif_username: read.streamLogin ? ask.username : null, edge_role: null, status: "UNKNOWN",
        }).select("id").single();
        if (error) {
          const code = (error as { code?: string }).code;
          refused.push({ name: cam.name, error: code === "23505" ? "another camera on this gateway has that name" : error.message });
          if (code === "PT402") break;
          continue;
        }
        const secErr = await saveSecrets(row.id, ask.tenantId, { ...streamLogin, rtsp_url: stream });
        if (secErr) refused.push({ name: cam.name, error: secErr.message });
        else added.push(cam.name);
      }
      return json({ ok: true, found: read.cameras.length, added: added.length, refused, note: read.note });
    }

    // ========================
    // NVRS (UI, administrators)
    // ========================
    // An NVR and the channels chosen from its check (the device's NVR_PROBE):
    // the NVR as a camera of kind NVR, which streams nothing itself, and each
    // channel a camera under it, read by the same device. The NVR's login is
    // kept with each (camera_secrets), as a camera's is. A channel the licence
    // has no room for, or whose name is taken, is said and left out.
    if (path === "/nvrs" && method === "POST") {
      const ask = parseNvrRequest(await req.json().catch(() => null));
      if ("error" in ask) return err(ask.error);
      const tErr = enforceUiTenant(ask.tenantId);
      if (tErr) return tErr;
      const aErr = requireAdmin();
      if (aErr) return aErr;
      const device = await companyDevice(ask.tenantId, ask.gatewayId);
      if (device instanceof Response) return device;
      for (const role of new Set(ask.channels.map((c) => c.edge_role))) {
        const recErr = await recognitionRefusal(ask.tenantId, role);
        if (recErr) return recErr;
      }
      const login = { username: ask.username, password: ask.password };
      const { data: nvr, error: nvrError } = await sb.from("cameras").insert({
        tenant_id: ask.tenantId,
        gateway_id: device.id,
        name: ask.name,
        kind: "NVR",
        type: "ONVIF",
        ip: ask.ip,
        port: ask.port,
        vendor: ask.vendor,
        model: ask.model,
        serial: ask.serial,
        firmware: ask.firmware,
        xaddr: `http://${ask.ip.includes(":") && !ask.ip.startsWith("[") ? `[${ask.ip}]` : ask.ip}:${ask.port}/onvif/device_service`,
        onvif_username: ask.username,
        edge_role: null,
        status: "UNKNOWN",
      }).select().single();
      if (nvrError) {
        if ((nvrError as { code?: string }).code === "23505") return err(`A camera named "${ask.name}" is already on that device`, 409);
        return err(nvrError.message, 500);
      }
      const nvrSecret = await saveSecrets(nvr.id, ask.tenantId, login);
      if (nvrSecret) return err(nvrSecret.message, 500);

      const added: Record<string, unknown>[] = [];
      const refused: { channel_number: number; error: string; licence?: boolean }[] = [];
      for (const ch of ask.channels) {
        const { data: cam, error } = await sb.from("cameras").insert({
          tenant_id: ask.tenantId,
          gateway_id: device.id,
          parent_camera_id: nvr.id,
          name: ch.name,
          kind: "CAMERA",
          type: "RTSP",
          ip: streamHost(ch.rtsp_url) ?? ask.ip,
          port: streamPort(ch.rtsp_url),
          vendor: ask.vendor,
          model: ask.model,
          channel_number: ch.channel_number,
          rtsp_url: maskLogin(ch.rtsp_url),
          substream_url: maskLogin(ch.substream_url),
          onvif_username: ask.username,
          edge_role: ch.edge_role,
          status: "UNKNOWN",
        }).select().single();
        if (error) {
          const code = (error as { code?: string }).code;
          if (code === "PT402") {
            // No room left on the licence: neither for this channel nor for the ones after it.
            for (const rest of ask.channels.filter((c) => c.channel_number >= ch.channel_number)) {
              refused.push({ channel_number: rest.channel_number, error: error.message, licence: true });
            }
            break;
          }
          refused.push({
            channel_number: ch.channel_number,
            error: code === "23505" ? `A camera named "${ch.name}" is already on that device` : error.message,
          });
          continue;
        }
        const secErr = await saveSecrets(cam.id, ask.tenantId, { ...login, rtsp_url: ch.rtsp_url });
        if (secErr) {
          refused.push({ channel_number: ch.channel_number, error: secErr.message });
          await sb.from("cameras").delete().eq("id", cam.id);
          continue;
        }
        added.push(cam);
      }
      return json({ nvr, channels: added, refused });
    }

    const camPatchMatch = path.match(/^\/cameras\/([^/]+)$/);
    if (camPatchMatch && method === "PATCH") {
      const camId = camPatchMatch[1];
      if (!UUID_RE.test(camId)) return err("Not found", 404);
      const body = await req.json().catch(() => ({}));
      const tErr = enforceUiTenant(body?.tenant_id ?? null);
      if (tErr) return tErr;
      const aErr = requireAdmin();
      if (aErr) return aErr;
      const { data: existing } = await sb.from("cameras").select("id, tenant_id, name").eq("id", camId).maybeSingle();
      if (!existing || existing.tenant_id !== body.tenant_id) return err("No such camera", 404);

      const update: Record<string, unknown> = {};
      if (body.name !== undefined) {
        const name = str(body.name, 100);
        if (!name) return err("name must not be empty");
        update.name = name;
      }
      if (body.gateway_id !== undefined) {
        if (body.gateway_id === null) {
          update.gateway_id = null;
        } else {
          const device = await companyDevice(body.tenant_id, body.gateway_id);
          if (device instanceof Response) return device;
          update.gateway_id = device.id;
        }
      }
      if (body.edge_role !== undefined) {
        if (body.edge_role !== null && !pickRole(body.edge_role)) return err("edge_role must be detection, extraction or recognition");
        const recErr = await recognitionRefusal(body.tenant_id, body.edge_role);
        if (recErr) return recErr;
        update.edge_role = body.edge_role === null ? null : pickRole(body.edge_role);
      }
      if (body.rtsp_url !== undefined) {
        const rtsp = body.rtsp_url === null ? null : str(body.rtsp_url, 1000);
        if (!streamUrlOk(rtsp)) return err("rtsp_url must be an rtsp:// (or http://) address");
        update.rtsp_url = maskUrl(rtsp);
        if (rtsp) update.type = "RTSP";
      }
      if (body.username !== undefined) update.onvif_username = body.username === null ? null : str(body.username, 200);
      if (body.ip !== undefined) update.ip = str(body.ip, 100);

      let cam = existing;
      if (Object.keys(update).length) {
        const { data, error } = await sb.from("cameras").update(update).eq("id", camId).select().single();
        if (error) {
          if ((error as { code?: string }).code === "23505") return err(`A camera named "${update.name ?? existing.name}" is already on that device`, 409);
          return err(error.message, 500);
        }
        cam = data;
      }
      const secErr = await saveSecrets(camId, body.tenant_id, body);
      if (secErr) return err(secErr.message, 500);
      return json(cam);
    }

    return err("Not found", 404);
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : "Internal error";
    return err(message, 500);
  }
});
