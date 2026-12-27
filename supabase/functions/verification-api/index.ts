import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { companyLicence, engineLicence, licenceRefusal, serverIdFrom } from "../_shared/license.ts";
import { secondStep } from "../_shared/mfa.ts";

// This server, for licences bound to one (see _shared/license.ts).
const SERVER_ID = await serverIdFrom(Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "");

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

// Inference provider config
const HF_FACE_DETECT_URL = Deno.env.get("HF_FACE_DETECT_URL");
const HF_ARCFACE_EMBED_URL = Deno.env.get("HF_ARCFACE_EMBED_URL");
const HF_API_TOKEN = Deno.env.get("HF_API_TOKEN");
const INFERENCE_SERVER_URL = Deno.env.get("INFERENCE_SERVER_URL");
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// The inference server authenticates every route (see inference-server/app/auth.py).
// Set this to the same value as its AYONIX_API_KEY.
const INFERENCE_SERVER_TOKEN = Deno.env.get("INFERENCE_SERVER_TOKEN");
// The company's licence key goes with each request: the engine of a
// customer's own server works only with a licence for its machine.
const inferenceHeaders = (licenceKey?: string | null): Record<string, string> => ({
  "Content-Type": "application/json",
  ...(INFERENCE_SERVER_TOKEN ? { "X-Ayonix-Token": INFERENCE_SERVER_TOKEN } : {}),
  ...(licenceKey ? { "X-Ayonix-Licence": licenceKey } : {}),
});
// The engine's licence check: this machine, and the licence's clock.
const LICENCE_ENGINE = engineLicence(INFERENCE_SERVER_URL, INFERENCE_SERVER_TOKEN);

// Cloudflare-hosted inference (Workers / Workers AI / R2-fronted endpoint)
const CF_FACE_DETECT_URL = Deno.env.get("CF_FACE_DETECT_URL");
const CF_ARCFACE_EMBED_URL = Deno.env.get("CF_ARCFACE_EMBED_URL");
const CF_API_TOKEN = Deno.env.get("CF_API_TOKEN");

// Azure-hosted inference (FastAPI + ONNX Runtime on Ubuntu VM)
const AZURE_INFERENCE_URL = Deno.env.get("AZURE_INFERENCE_URL");
const AZURE_INFERENCE_TOKEN = Deno.env.get("AZURE_INFERENCE_TOKEN");

type InferenceProvider = "azure" | "cloudflare" | "huggingface" | "fastapi" | "disabled";

// What the console shows when no backend is set (the server's own engine is
// the one deployments use; the hosted ones are set the same way, by secret).
const NO_ENGINE = "No recognition engine configured. Set INFERENCE_SERVER_URL and INFERENCE_SERVER_TOKEN for the functions.";

function getProvider(): InferenceProvider {
  if (AZURE_INFERENCE_URL) return "azure";
  if (CF_ARCFACE_EMBED_URL && CF_API_TOKEN) return "cloudflare";
  if (HF_ARCFACE_EMBED_URL && HF_API_TOKEN) return "huggingface";
  if (INFERENCE_SERVER_URL) return "fastapi";
  return "disabled";
}

/**
 * The recognition engine behind INFERENCE_SERVER_URL, as its /health reports
 * it — for the console to name it; matching never looks at this. null when
 * the engine does not answer within a few seconds, or does not say.
 */
async function engineStatus(): Promise<Record<string, unknown> | null> {
  if (!INFERENCE_SERVER_URL) return null;
  try {
    const res = await fetch(`${INFERENCE_SERVER_URL}/health`, {
      headers: inferenceHeaders(),
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) {
      await res.body?.cancel();
      return null;
    }
    const rec = (await res.json())?.recognition;
    if (!rec || typeof rec.engine !== "string") return null;
    return {
      name: rec.engine,
      state: typeof rec.state === "string" ? rec.state : null,
      model_version: typeof rec.id === "string" ? rec.id : null,
      dim: typeof rec.dim === "number" ? rec.dim : null,
      // Whether it makes masked and visor-cut versions of enrolment photos.
      occlusion: rec.occlusion === true,
    };
  } catch {
    return null;
  }
}

function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", ...extraHeaders },
  });
}

/**
 * Run work after the response has gone out: the caller does not wait for it.
 * The edge runtime keeps the worker alive for it (EdgeRuntime.waitUntil).
 */
function background(work: PromiseLike<unknown>, what: string): void {
  const done = Promise.resolve(work).catch((e) => console.warn(`[${what}]`, e));
  const runtime = (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }).EdgeRuntime;
  runtime?.waitUntil?.(done);
}

/**
 * Who a token belongs to, kept for a minute.
 *
 * Every request used to ask the sign-in service (getUser) and then the
 * database (profiles) before doing anything: two internal round trips for
 * every frame the webcam sends. The functions router has already checked the
 * token's signature; getUser additionally catches a deleted or banned user, so
 * the answer is only kept briefly, and never past the token's own expiry.
 */
interface Caller {
  userId: string;
  tenantId: string | null;
  isPlatformAdmin: boolean;
  until: number;
}
const CALLER_TTL_MS = 60_000;
const CALLER_CACHE_MAX = 500;
const callers = new Map<string, Caller>();

function tokenExpiry(authHeader: string): number {
  try {
    const payload = authHeader.slice(7).split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const exp = JSON.parse(atob(payload)).exp;
    return typeof exp === "number" ? exp * 1000 : 0;
  } catch {
    return 0;
  }
}

function rememberCaller(authHeader: string, caller: Omit<Caller, "until">): void {
  const exp = tokenExpiry(authHeader);
  const until = Math.min(Date.now() + CALLER_TTL_MS, exp || Infinity);
  if (until <= Date.now()) return;
  callers.delete(authHeader);
  callers.set(authHeader, { ...caller, until });
  while (callers.size > CALLER_CACHE_MAX) callers.delete(callers.keys().next().value!);
}

function knownCaller(authHeader: string): Caller | null {
  const hit = callers.get(authHeader);
  if (!hit) return null;
  if (hit.until > Date.now()) return hit;
  callers.delete(authHeader);
  return null;
}

function err(message: string, status = 400) {
  return json({ error: message }, status);
}

/**
 * Convert base64 data URL to binary Uint8Array
 */
function base64ToBytes(dataUrl: string): Uint8Array {
  const base64 = dataUrl.includes(",") ? dataUrl.split(",")[1] : dataUrl;
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * Call an inference endpoint (HuggingFace or Cloudflare Worker) with raw image bytes.
 */
async function callBinaryEndpoint(url: string, imageBytes: Uint8Array, token: string): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${token}`,
      "Content-Type": "application/octet-stream",
    },
    body: imageBytes,
  });
}

/**
 * Call an inference endpoint with a JSON body.
 */
async function callJsonEndpoint(url: string, body: Record<string, unknown>, token: string): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

// Backwards-compatible aliases (other call sites in this file may still use them)
const callHFEndpoint = callBinaryEndpoint;
const callHFEndpointJson = callJsonEndpoint;

/**
 * Parse common embedding response shapes (HF feature-extraction, Cloudflare
 * Workers AI, custom Workers) into a flat number[] embedding.
 */
function parseEmbeddingResponse(payload: unknown): number[] | null {
  if (!payload) return null;
  if (Array.isArray(payload)) {
    if (Array.isArray(payload[0])) return payload[0] as number[];
    if (typeof payload[0] === "number") return payload as number[];
  }
  const obj = payload as Record<string, unknown>;
  if (Array.isArray(obj.embedding)) return obj.embedding as number[];
  if (Array.isArray(obj.data)) {
    const first = (obj.data as unknown[])[0] as Record<string, unknown> | undefined;
    if (first && Array.isArray(first.embedding)) return first.embedding as number[];
  }
  if (Array.isArray((obj as { embeddings?: unknown[] }).embeddings)) {
    const arr = (obj as { embeddings: unknown[] }).embeddings;
    if (Array.isArray(arr[0])) return arr[0] as number[];
  }
  if (obj.result && typeof obj.result === "object") {
    const r = obj.result as Record<string, unknown>;
    if (Array.isArray(r.embedding)) return r.embedding as number[];
    if (Array.isArray(r.data)) return r.data as number[];
  }
  return null;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

const PHOTO_BUCKET = "enrollment-images";
const PUBLIC_PHOTO_MARKER = `/storage/v1/object/public/${PHOTO_BUCKET}/`;

/** An enrolment photo's bytes, from its storage path (or a legacy public link). null when gone. */
async function photoBytes(sb: SupabaseClient, imageUrl: string): Promise<Uint8Array | null> {
  if (!imageUrl) return null;
  let path = imageUrl;
  if (imageUrl.includes(PUBLIC_PHOTO_MARKER)) {
    path = imageUrl.split(PUBLIC_PHOTO_MARKER)[1] ?? "";
  } else if (/^https?:\/\//.test(imageUrl)) {
    const res = await fetch(imageUrl, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) {
      await res.body?.cancel();
      return null;
    }
    return new Uint8Array(await res.arrayBuffer());
  }
  if (!path) return null;
  const { data, error } = await sb.storage.from(PHOTO_BUCKET).download(path);
  if (error || !data) return null;
  return new Uint8Array(await data.arrayBuffer());
}

function cosine(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na > 0 && nb > 0 ? dot / Math.sqrt(na * nb) : 0;
}

/**
 * The versions of a face made from another face are worth nothing: the
 * engine's crop of the stored photo must be the face the template came from.
 * Re-encoding the photo moves a template by a few thousandths; a different
 * face is far below this.
 */
const SAME_FACE_COSINE = 0.9;

type VariantOutcome = "made" | "none" | "unsupported" | "failed";

/**
 * The masked and visor-cut versions of one template's enrolment photo
 * (inference-server /variants; supabase/migrations/..._masked_faces.sql),
 * stored with it. "none": the photo is gone, holds no face the engine can
 * place the eyes on, or is not the template's face (then it is not tried
 * again); "unsupported": the engine makes no versions (ArcFace, an engine
 * before this feature; tried again once it does).
 */
async function makeVariants(
  sb: SupabaseClient,
  tenantId: string,
  item: { template_id: string; person_id: string; image_url: string | null },
  licenceKey: string | null,
): Promise<VariantOutcome> {
  const tried = async () => {
    await sb.from("face_embeddings").update({ variants_at: new Date().toISOString() })
      .eq("id", item.template_id).eq("tenant_id", tenantId);
  };
  const { data: tpl, error: tplErr } = await sb
    .from("face_embeddings")
    .select("embedding, card_embedding, model_version")
    .eq("id", item.template_id)
    .eq("tenant_id", tenantId)
    .maybeSingle();
  if (tplErr || !tpl) return "failed";
  const bytes = item.image_url ? await photoBytes(sb, item.image_url) : null;
  if (!bytes) {
    await tried();
    return "none";
  }
  const res = await fetch(`${INFERENCE_SERVER_URL}/variants`, {
    method: "POST",
    headers: inferenceHeaders(licenceKey),
    body: JSON.stringify({ image: bytesToBase64(bytes), closeup_retry: true }),
    signal: AbortSignal.timeout(60_000),
  });
  if (res.status === 404) {
    await res.body?.cancel();
    return "unsupported";
  }
  if (!res.ok) {
    console.warn("[variants] engine:", res.status, (await res.text()).slice(0, 200));
    return "failed";
  }
  const out = await res.json();
  if (out?.supported !== true) return "unsupported";
  if (out.model_version !== tpl.model_version) return "unsupported";
  const enrolled = (tpl.card_embedding ?? tpl.embedding) as number[];
  const versions = Array.isArray(out.variants) ? out.variants : [];
  if (out.no_face || versions.length === 0 || !Array.isArray(out.template)
      || cosine(out.template, enrolled) < SAME_FACE_COSINE) {
    await tried();
    return "none";
  }
  const rows = versions
    .filter((v: { kind?: unknown; embedding?: unknown }) =>
      (v.kind === "mask" || v.kind === "visor") && Array.isArray(v.embedding) && v.embedding.length === enrolled.length)
    .map((v: { kind: string; embedding: number[] }) => ({
      tenant_id: tenantId,
      face_embedding_id: item.template_id,
      person_id: item.person_id,
      kind: v.kind,
      embedding: v.embedding,
      model_version: tpl.model_version,
    }));
  if (rows.length) {
    const { error } = await sb.from("face_variants").upsert(rows, { onConflict: "face_embedding_id,kind" });
    if (error) {
      console.warn("[variants] store:", error.message);
      return "failed";
    }
  }
  await tried();
  return rows.length ? "made" : "none";
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/verification-api/, "");
  const method = req.method;
  const sb = createClient(supabaseUrl, serviceKey);
  const provider = getProvider();

  // --- JWT Authentication & Tenant Resolution ---
  const publicPaths = ["/provider-status", "/warmup"];
  let authenticatedUserId: string | null = null;
  let userTenantId: string | null = null;
  let userIsPlatformAdmin = false;

  if (!publicPaths.includes(path)) {
    const authHeader = req.headers.get("authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return err("Unauthorized — missing Authorization header", 401);
    }
    const known = knownCaller(authHeader);
    if (known) {
      authenticatedUserId = known.userId;
      userTenantId = known.tenantId;
      userIsPlatformAdmin = known.isPlatformAdmin;
    } else {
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
      authenticatedUserId = user.id;

      // Resolve caller's tenant and admin status
      const { data: profile } = await sb
        .from("profiles")
        .select("tenant_id, is_platform_admin")
        .eq("id", user.id)
        .single();
      userTenantId = profile?.tenant_id ?? null;
      userIsPlatformAdmin = profile?.is_platform_admin ?? false;
      rememberCaller(authHeader, { userId: user.id, tenantId: userTenantId, isPlatformAdmin: userIsPlatformAdmin });
    }
  }

  // Helper: enforce tenant ownership on a request-supplied tenant_id
  function enforceTenant(requestedTenantId: string | null): Response | null {
    if (!requestedTenantId) return err("tenant_id required");
    if (userIsPlatformAdmin) return null; // platform admins can access any tenant
    if (requestedTenantId !== userTenantId) {
      return err("Forbidden: tenant mismatch", 403);
    }
    return null;
  }

  // No face is detected or recognised for a company without a valid licence.
  // Without a company in the request, the caller's own is meant; a platform
  // administrator with none of their own is the vendor.
  // The key of the licence this request runs under, for the engine.
  let licenceKey: string | null = null;
  async function licenceGate(tenantId: string | null): Promise<Response | null> {
    if (!tenantId) return userIsPlatformAdmin ? null : err("Your account has no company: sign in again", 403);
    const lic = await companyLicence(sb, tenantId, {
      publicKey: Deno.env.get("AYONIX_LICENSE_PUBLIC_KEY") || undefined, serverId: SERVER_ID, engine: LICENCE_ENGINE,
    });
    if (lic.ok) licenceKey = lic.key;
    return lic.ok ? null : json(licenceRefusal(lic), 402);
  }

  try {
    // ========================
    // GET /provider-status — Check what inference backend is available
    // ========================
    if (path === "/provider-status" && method === "GET") {
      return json({
        provider,
        has_detect:
          provider === "azure" ? true :
          provider === "cloudflare" ? !!CF_FACE_DETECT_URL :
          provider === "huggingface" ? !!HF_FACE_DETECT_URL :
          provider === "fastapi",
        has_embed: provider !== "disabled",
        engine: provider === "fastapi" ? await engineStatus() : null,
        message: provider === "disabled"
          ? NO_ENGINE
          : `Using ${provider} backend`,
      });
    }

    // ========================
    // GET/POST /warmup — Wake the inference backend (no-op for disabled).
    // Sends a tiny dummy request so cold-start latency is paid up-front,
    // not on the user's first verification.
    // ========================
    if (path === "/warmup" && (method === "GET" || method === "POST")) {
      if (provider === "disabled") {
        return json({ warmed: false, provider, reason: "no backend configured" });
      }
      const t0 = Date.now();
      // The licence's key, which the engine of a customer's server asks for
      // (an unlicensed company's warm-up just does not warm anything).
      if (userTenantId) await licenceGate(userTenantId).catch(() => null);
      try {
        // 8x8 white JPEG (no face) — just enough to wake the model.
        // Model will respond with "no face detected" but the worker is now hot.
        const tinyJpegB64 =
          "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/2wBDAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/wAARCAAIAAgDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAn/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AL+AB//Z";
        const dummyImage = `data:image/jpeg;base64,${tinyJpegB64}`;

        if (provider === "huggingface") {
          const file = new File([base64ToBytes(dummyImage)], "warmup.jpg", { type: "image/jpeg" });
          const fd = new FormData();
          fd.append("file", file);
          // Fire and forget with short timeout — we just want to wake the worker.
          await fetch(HF_ARCFACE_EMBED_URL!, {
            method: "POST",
            headers: { "Authorization": `Bearer ${HF_API_TOKEN}` },
            body: fd,
          }).catch(() => {});
        } else if (provider === "cloudflare" && CF_ARCFACE_EMBED_URL) {
          await fetch(CF_ARCFACE_EMBED_URL, {
            method: "POST",
            headers: { "Authorization": `Bearer ${CF_API_TOKEN}`, "Content-Type": "application/octet-stream" },
            body: base64ToBytes(dummyImage),
          }).catch(() => {});
        } else if (provider === "azure" && AZURE_INFERENCE_URL) {
          const headers: Record<string, string> = { "Content-Type": "application/json" };
          if (AZURE_INFERENCE_TOKEN) headers["Authorization"] = `Bearer ${AZURE_INFERENCE_TOKEN}`;
          await fetch(`${AZURE_INFERENCE_URL.replace(/\/$/, "")}/extract-embedding`, {
            method: "POST",
            headers,
            body: JSON.stringify({ image: tinyJpegB64 }),
          }).catch(() => {});
        } else if (provider === "fastapi" && INFERENCE_SERVER_URL) {
          await fetch(`${INFERENCE_SERVER_URL}/extract`, {
            method: "POST",
            headers: inferenceHeaders(licenceKey),
            body: JSON.stringify({ image: dummyImage }),
          }).catch(() => {});
        }
        const ms = Date.now() - t0;
        console.log(`[warmup] ${provider} warmed in ${ms}ms`);
        return json({ warmed: true, provider, ms });
      } catch (e) {
        const ms = Date.now() - t0;
        console.warn(`[warmup] ${provider} failed after ${ms}ms:`, e);
        return json({ warmed: false, provider, ms, error: String(e) });
      }
    }

    // ========================
    // POST /detect-face — Detect faces in image via HF InsightFace or FastAPI
    // ========================
    if (path === "/detect-face" && method === "POST") {
      if (provider === "disabled") {
        return err(NO_ENGINE, 503);
      }
      const licErr = await licenceGate(userTenantId);
      if (licErr) return licErr;

      const { image } = await req.json();
      if (!image) return err("image (base64 JPEG) required");

      if (provider === "azure") {
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (AZURE_INFERENCE_TOKEN) headers["Authorization"] = `Bearer ${AZURE_INFERENCE_TOKEN}`;
        const res = await fetch(`${AZURE_INFERENCE_URL!.replace(/\/$/, "")}/detect-face`, {
          method: "POST",
          headers,
          body: JSON.stringify({ image: image.includes(",") ? image.split(",")[1] : image }),
        });
        if (!res.ok) {
          const text = await res.text();
          console.error("[detect-face] Azure error:", res.status, text.slice(0, 200));
          return err(`Azure detection error (HTTP ${res.status})`, 502);
        }
        const result = await res.json();
        const detections = Array.isArray(result?.detections) ? result.detections : [];
        return json({ provider: "azure", detections });
      }

      if (provider === "cloudflare" && CF_FACE_DETECT_URL) {
        const imageBytes = base64ToBytes(image);
        const res = await callBinaryEndpoint(CF_FACE_DETECT_URL, imageBytes, CF_API_TOKEN!);
        if (!res.ok) {
          const text = await res.text();
          console.error("[detect-face] CF error:", res.status, text.slice(0, 200));
          return err(`Cloudflare detection error (${res.status})`, 502);
        }
        const result = await res.json();
        const detections = Array.isArray(result?.detections) ? result.detections
          : Array.isArray(result) ? result.map((d: any) => ({
              label: d.label || "face",
              score: d.score || d.confidence || 0,
              box: d.box || d.bbox || null,
              landmarks: d.landmarks || null,
            })) : [];
        return json({ provider: "cloudflare", detections });
      }

      if (provider === "huggingface" && HF_FACE_DETECT_URL) {
        const imageBytes = base64ToBytes(image);
        const res = await callBinaryEndpoint(HF_FACE_DETECT_URL, imageBytes, HF_API_TOKEN!);
        if (!res.ok) {
          const text = await res.text();
          console.error("[detect-face] HF error:", res.status, text);
          return err(`HuggingFace detection error (${res.status}): ${text}`, 502);
        }
        const hfResult = await res.json();
        // HF object-detection pipeline returns: [{label, score, box: {xmin, ymin, xmax, ymax}}]
        // Normalize to our format
        const detections = Array.isArray(hfResult) ? hfResult.map((d: any) => ({
          label: d.label || "face",
          score: d.score || 0,
          box: d.box || null,
          // Some models return landmarks
          landmarks: d.landmarks || null,
        })) : [];
        return json({ provider: "huggingface", detections });
      }

      if (provider === "fastapi") {
        const res = await fetch(`${INFERENCE_SERVER_URL}/detect`, {
          method: "POST",
          headers: inferenceHeaders(licenceKey),
          body: JSON.stringify({ image }),
        });
        if (!res.ok) {
          const text = await res.text();
          return err(`FastAPI detection error: ${text}`, 502);
        }
        const result = await res.json();
        return json({ provider: "fastapi", ...result });
      }

      return err("Detection not available for current provider", 503);
    }

    // ========================
    // POST /extract-embedding — Extract face embedding via HF ArcFace or FastAPI
    // ========================
    if (path === "/extract-embedding" && method === "POST") {
      if (provider === "disabled") {
        return err(NO_ENGINE, 503);
      }
      const licErr = await licenceGate(userTenantId);
      if (licErr) return licErr;

      // closeup_retry: an enrolment photo; if no face is found, the engine
      // looks again with a margin added (a face that fills the photo and runs
      // off its edges is often missed). The live view leaves it off: the retry
      // costs a second detection pass on every frame without a face.
      // images / weights: several views of one face (a live track's latest
      // few, `image` first), which the engine fuses, best views first.
      const { image, closeup_retry, images, weights, face_box } = await req.json();
      if (!image) return err("image (base64 JPEG) required");

      if (provider === "azure") {
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (AZURE_INFERENCE_TOKEN) headers["Authorization"] = `Bearer ${AZURE_INFERENCE_TOKEN}`;
        const res = await fetch(`${AZURE_INFERENCE_URL!.replace(/\/$/, "")}/extract-embedding`, {
          method: "POST",
          headers,
          body: JSON.stringify({ image: image.includes(",") ? image.split(",")[1] : image }),
        });
        if (!res.ok) {
          const text = await res.text();
          console.error("[extract-embedding] Azure error:", res.status, text.slice(0, 200));
          const friendly = res.status >= 500
            ? `Azure inference is temporarily unavailable (HTTP ${res.status}). Please try again in a moment.`
            : `Azure embedding error (HTTP ${res.status})`;
          return err(friendly, 502);
        }
        const azResult = await res.json();
        if (azResult?.no_face === true || azResult?.embedding == null) {
          return json({ provider: "azure", embedding: null, no_face: true });
        }
        const embedding = parseEmbeddingResponse(azResult);
        if (!embedding) {
          console.error("[extract-embedding] Unexpected Azure response shape:", JSON.stringify(azResult).slice(0, 500));
          return err("Unexpected embedding response format from Azure", 502);
        }
        console.log(`[extract-embedding] Azure embedding: ${embedding.length} dims`);
        return json({ provider: "azure", embedding });
      }

      if (provider === "cloudflare") {
        const imageBytes = base64ToBytes(image);
        // Try binary octet-stream first (typical for Workers AI/SCRFD/ArcFace workers)
        let res = await callBinaryEndpoint(CF_ARCFACE_EMBED_URL!, imageBytes, CF_API_TOKEN!);
        // Fallback: JSON body with base64 payload
        if (!res.ok && (res.status === 415 || res.status === 422 || res.status === 400)) {
          await res.text();
          res = await callJsonEndpoint(CF_ARCFACE_EMBED_URL!, {
            image: image.includes(",") ? image.split(",")[1] : image,
          }, CF_API_TOKEN!);
        }
        if (!res.ok) {
          const text = await res.text();
          if (res.status === 404) {
            return json({ provider: "cloudflare", embedding: null, no_face: true });
          }
          console.error("[extract-embedding] CF error:", res.status, text.slice(0, 200));
          const friendly = res.status >= 500
            ? `Cloudflare inference is temporarily unavailable (HTTP ${res.status}). Please try again in a moment.`
            : `Cloudflare embedding error (HTTP ${res.status})`;
          return err(friendly, 502);
        }
        const cfResult = await res.json();
        if (cfResult?.no_face === true) {
          return json({ provider: "cloudflare", embedding: null, no_face: true });
        }
        const embedding = parseEmbeddingResponse(cfResult);
        if (!embedding) {
          console.error("[extract-embedding] Unexpected CF response shape:", JSON.stringify(cfResult).slice(0, 500));
          return err("Unexpected embedding response format from Cloudflare", 502);
        }
        console.log(`[extract-embedding] CF embedding: ${embedding.length} dims`);
        return json({ provider: "cloudflare", embedding });
      }

      if (provider === "huggingface") {
        const imageBytes = base64ToBytes(image);

        // Build multipart/form-data with a "file" field (what the HF endpoint expects)
        const file = new File([imageBytes], "image.jpg", { type: "image/jpeg" });
        const formData = new FormData();
        formData.append("file", file);

        // Retry with exponential backoff on HF 5xx errors (upstream infra hiccups)
        const fetchWithRetry = async (): Promise<Response> => {
          let lastRes: Response | null = null;
          const delays = [0, 800, 2000]; // 3 attempts
          for (const delay of delays) {
            if (delay > 0) await new Promise((r) => setTimeout(r, delay));
            const r = await fetch(HF_ARCFACE_EMBED_URL!, {
              method: "POST",
              headers: { "Authorization": `Bearer ${HF_API_TOKEN}` },
              body: formData,
            });
            lastRes = r;
            if (r.ok || r.status < 500) return r; // only retry 5xx
            console.warn(`[extract-embedding] HF ${r.status}, retrying...`);
          }
          return lastRes!;
        };
        let res = await fetchWithRetry();

        // Fallback: try octet-stream if form-data fails
        if (!res.ok && (res.status === 422 || res.status === 415)) {
          await res.text();
          res = await callHFEndpoint(HF_ARCFACE_EMBED_URL!, imageBytes, HF_API_TOKEN!);
        }

        // Fallback: try JSON
        if (!res.ok && (res.status === 422 || res.status === 415)) {
          await res.text();
          res = await callHFEndpointJson(HF_ARCFACE_EMBED_URL!, {
            inputs: image.includes(",") ? image.split(",")[1] : image,
          }, HF_API_TOKEN!);
        }

        if (!res.ok) {
          const text = await res.text();
          // 404 = "No face detected" — normal for bad crops, return gracefully
          if (res.status === 404) {
            console.log("[extract-embedding] HF: no face in crop");
            return json({ provider: "huggingface", embedding: null, no_face: true });
          }
          console.error("[extract-embedding] HF error:", res.status, text.slice(0, 200));
          // Strip HTML noise — HF returns full error pages on 5xx
          const isHtml = text.trim().startsWith("<");
          const friendly = res.status >= 500
            ? `The face recognition service (Hugging Face) is temporarily unavailable (HTTP ${res.status}). Please try again in a moment.`
            : isHtml
              ? `Embedding service error (HTTP ${res.status})`
              : `Embedding service error (HTTP ${res.status}): ${text.slice(0, 200)}`;
          return err(friendly, 502);
        }

        const hfResult = await res.json();
        // HF feature-extraction pipeline returns: [[float, float, ...]] or [float, float, ...]
        let embedding: number[] | null = null;
        if (Array.isArray(hfResult)) {
          if (Array.isArray(hfResult[0])) {
            embedding = hfResult[0]; // [[...]]
          } else if (typeof hfResult[0] === "number") {
            embedding = hfResult; // [...]
          }
        } else if (hfResult?.embedding) {
          embedding = hfResult.embedding;
        } else if (hfResult?.embeddings?.[0]) {
          embedding = hfResult.embeddings[0];
        }

        if (!embedding || !Array.isArray(embedding)) {
          console.error("[extract-embedding] Unexpected HF response shape:", JSON.stringify(hfResult).slice(0, 500));
          return err("Unexpected embedding response format from HuggingFace", 502);
        }

        console.log(`[extract-embedding] HF embedding: ${embedding.length} dims`);
        return json({ provider: "huggingface", embedding });
      }

      if (provider === "fastapi") {
        const t0 = performance.now();
        const views = Array.isArray(images)
          ? images.filter((x: unknown) => typeof x === "string" && x.length > 0).slice(0, 6)
          : [];
        const viewWeights = Array.isArray(weights)
          ? weights.slice(0, views.length).map((w: unknown) => (typeof w === "number" && Number.isFinite(w) ? w : 1))
          : undefined;
        // Where in the picture the face asked about is (x1, y1, x2, y2): the
        // engine reads that face, not a stronger one in the margin beside it.
        const faceBox = Array.isArray(face_box) && face_box.length === 4 && face_box.every((v: unknown) => typeof v === "number" && Number.isFinite(v))
          ? face_box
          : null;
        const res = await fetch(`${INFERENCE_SERVER_URL}/extract`, {
          method: "POST",
          headers: inferenceHeaders(licenceKey),
          body: JSON.stringify({
            image,
            closeup_retry: closeup_retry === true,
            ...(faceBox ? { face_box: faceBox } : {}),
            ...(views.length > 1 ? { images: views, ...(viewWeights ? { weights: viewWeights } : {}) } : {}),
          }),
        });
        if (!res.ok) {
          const text = await res.text();
          // A 4xx is about the photo (not an image, damaged): say what the engine said.
          if (res.status >= 400 && res.status < 500) {
            let detail = text;
            try { detail = JSON.parse(text).detail ?? text; } catch { /* plain text */ }
            return err(String(detail), 400);
          }
          return err(`FastAPI embedding error: ${text}`, 502);
        }
        const result = await res.json();
        return json({ provider: "fastapi", ...result }, 200, { "Server-Timing": `engine;dur=${(performance.now() - t0).toFixed(1)}` });
      }

      return err("Embedding extraction not available", 503);
    }

    // ========================
    // POST /register - Register embedding for a person
    // ========================
    if (path === "/register" && method === "POST") {
      const { tenant_id, person_id, embedding, model_version, enrollment_image_id } = await req.json();
      if (!tenant_id || !person_id || !embedding) {
        return err("tenant_id, person_id, embedding required");
      }
      const tenantErr = enforceTenant(tenant_id);
      if (tenantErr) return tenantErr;
      const licErr = await licenceGate(tenant_id);
      if (licErr) return licErr;
      if (!Array.isArray(embedding) || embedding.length < 64) {
        return err("embedding must be a float array of at least 64 dimensions");
      }
      // The enrolment photo this template was made from, if one was stored.
      // Linked, the template is deleted with the photo, so removing a photo
      // stops the person being recognised from that face.
      if (enrollment_image_id != null) {
        if (typeof enrollment_image_id !== "string" || !UUID_RE.test(enrollment_image_id)) {
          return err("enrollment_image_id must be the id of an enrolment photo");
        }
        const { data: photo, error: photoErr } = await sb
          .from("enrollment_images")
          .select("id")
          .eq("id", enrollment_image_id)
          .eq("tenant_id", tenant_id)
          .eq("person_id", person_id)
          .maybeSingle();
        if (photoErr) return err(photoErr.message, 500);
        if (!photo) return err("enrollment_image_id is not a photo of this person");
      }

      const { data, error } = await sb
        .from("face_embeddings")
        .insert({
          tenant_id,
          person_id,
          embedding,
          model_version: model_version || "arcface-v1.0",
          enrollment_image_id: enrollment_image_id ?? null,
        })
        .select()
        .single();
      if (error) return err(error.message, 500);
      return json({ ok: true, embedding_id: data.id });
    }

    // ========================
    // POST /verify - 1:1 verification
    // ========================
    if (path === "/verify" && method === "POST") {
      const { tenant_id, person_id, embedding, threshold } = await req.json();
      if (!tenant_id || !person_id || !embedding) {
        return err("tenant_id, person_id, embedding required");
      }
      const tenantErr = enforceTenant(tenant_id);
      if (tenantErr) return tenantErr;
      const licErr = await licenceGate(tenant_id);
      if (licErr) return licErr;

      const { data, error } = await sb.rpc("verify_face", {
        p_tenant_id: tenant_id,
        p_person_id: person_id,
        p_embedding: embedding,
        p_threshold: threshold || 0.6,
      });
      if (error) return err(error.message, 500);

      const result = data?.[0] || { matched: false, confidence: 0, display_name: "" };

      await sb.from("verification_logs").insert({
        tenant_id,
        person_id,
        mode: "verify",
        confidence: result.confidence,
        matched: result.matched,
      });

      return json(result);
    }

    // ========================
    // POST /identify - 1:N identification
    // ========================
    if (path === "/identify" && method === "POST") {
      // `log: false` is for callers that record events themselves, or are not
      // recognitions at all: the console's webcam loop (it logs a match once,
      // with its photo, not every frame) and batch enrolment's duplicate check.
      // occluded / threshold_occ / occ_delta: the face looks occluded (the
      // engine's `occlusion`), so it is also matched against the masked and
      // visor-cut versions of enrolment photos, at threshold_occ (a cosine,
      // the occluded-face gate at the same false-match rate as `threshold`).
      const { tenant_id, embedding, threshold, limit, camera_id, thumbnail_url, log, occluded, threshold_occ, occ_delta } =
        await req.json();
      if (!tenant_id || !embedding) {
        return err("tenant_id, embedding required");
      }
      const occludedRule = occluded === true && typeof threshold_occ === "number" && Number.isFinite(threshold_occ);
      const tenantErr = enforceTenant(tenant_id);
      if (tenantErr) return tenantErr;
      const licErr = await licenceGate(tenant_id);
      if (licErr) return licErr;

      const t0 = performance.now();
      const { data, error } = await sb.rpc("identify_face", {
        p_tenant_id: tenant_id,
        p_embedding: embedding,
        p_threshold: threshold || 0.6,
        p_limit: limit || 5,
        ...(occludedRule
          ? {
            p_occluded: true,
            p_threshold_occ: threshold_occ,
            p_occ_delta: typeof occ_delta === "number" && Number.isFinite(occ_delta) ? occ_delta : 0,
          }
          : {}),
      });
      if (error) return err(error.message, 500);
      const searchMs = performance.now() - t0;

      const matches = data || [];
      const topMatch = matches[0] || null;

      if (log !== false) {
        // After the response: the caller should not wait for the log.
        background(sb.from("verification_logs").insert({
          tenant_id,
          camera_id: camera_id || null,
          person_id: topMatch?.person_id || null,
          mode: "identify",
          confidence: topMatch?.confidence || 0,
          matched: matches.length > 0,
          thumbnail_url: thumbnail_url || null,
          metadata: { match_count: matches.length },
        }).then(({ error }) => { if (error) throw error; }), "identify log");

        if (topMatch?.person_id) {
          background(fetch(`${supabaseUrl}/functions/v1/watchlist-api?action=trigger`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${serviceKey}` },
            body: JSON.stringify({
              tenant_id, person_id: topMatch.person_id,
              camera_id: camera_id || null, confidence: topMatch.confidence,
            }),
          }).then((r) => r.body?.cancel()), "watchlist trigger");
        }
      }

      return json({ matches, top_match: topMatch }, 200, { "Server-Timing": `search;dur=${searchMs.toFixed(1)}` });
    }

    // ========================
    // POST /prepare-variants - masked and visor-cut versions of enrolment photos
    // ========================
    // A few templates at a time (three engine passes each), newest first:
    // the console calls it after enrolling, and again and again from
    // Settings to prepare a whole gallery. Returns what is left to do.
    if (path === "/prepare-variants" && method === "POST") {
      const { tenant_id, limit } = await req.json();
      const tenantErr = enforceTenant(tenant_id);
      if (tenantErr) return tenantErr;
      const licErr = await licenceGate(tenant_id);
      if (licErr) return licErr;
      if (provider !== "fastapi") return json({ supported: false, done: 0, remaining: 0 });
      const status = await engineStatus();
      const modelVersion = typeof status?.model_version === "string" ? status.model_version : null;
      if (!modelVersion || status?.name !== "ayonix" || status?.occlusion !== true) {
        return json({ supported: false, done: 0, remaining: 0 });
      }
      // limit 0: how far the gallery is, nothing made.
      const n = Math.max(0, Math.min(8, Number.isFinite(Number(limit)) && limit !== null ? Number(limit) : 3));
      const { data, error } = await sb.rpc("templates_without_variants", {
        p_tenant_id: tenant_id, p_model_version: modelVersion, p_limit: n,
      });
      if (error) return err(error.message, 500);
      const items = (data ?? []) as Array<{
        template_id: string | null; person_id: string; image_url: string | null;
        remaining: number; with_variants: number; templates: number;
      }>;
      const counts = items[0] ?? { remaining: 0, with_variants: 0, templates: 0 };
      const outcomes: Record<VariantOutcome, number> = { made: 0, none: 0, unsupported: 0, failed: 0 };
      for (const item of items) {
        if (!item.template_id) continue;
        const outcome = await makeVariants(sb, tenant_id, { ...item, template_id: item.template_id }, licenceKey);
        outcomes[outcome] += 1;
        if (outcome === "unsupported") break;
      }
      const done = outcomes.made + outcomes.none;
      return json({
        supported: outcomes.unsupported === 0,
        done,
        made: outcomes.made,
        failed: outcomes.failed,
        remaining: Math.max(0, Number(counts.remaining) - done),
        with_variants: Number(counts.with_variants) + outcomes.made,
        templates: Number(counts.templates),
      });
    }

    // ========================
    // GET /logs - Query verification logs
    // ========================
    if (path === "/logs" && method === "GET") {
      const tenant_id = url.searchParams.get("tenant_id");
      if (!tenant_id) return err("tenant_id required");
      const tenantErr = enforceTenant(tenant_id);
      if (tenantErr) return tenantErr;

      const camera_id = url.searchParams.get("camera_id");
      const from = url.searchParams.get("from");
      const to = url.searchParams.get("to");
      const limitParam = parseInt(url.searchParams.get("limit") || "50");

      let query = sb
        .from("verification_logs")
        .select("*, persons(display_name, tags), cameras(name)")
        .eq("tenant_id", tenant_id)
        .order("created_at", { ascending: false })
        .limit(Math.min(limitParam, 200));

      if (camera_id) query = query.eq("camera_id", camera_id);
      if (from) query = query.gte("created_at", from);
      if (to) query = query.lte("created_at", to);

      const { data, error } = await query;
      if (error) return err(error.message, 500);
      return json(data);
    }

    // ========================
    // GET /persons/search - Search enrolled persons
    // ========================
    if (path === "/persons/search" && method === "GET") {
      const tenant_id = url.searchParams.get("tenant_id");
      const q = url.searchParams.get("q");
      if (!tenant_id) return err("tenant_id required");
      const tenantErr = enforceTenant(tenant_id);
      if (tenantErr) return tenantErr;

      let query = sb
        .from("persons")
        .select("id, display_name, tags, status, created_at")
        .eq("tenant_id", tenant_id)
        .eq("status", "enrolled")
        .order("display_name")
        .limit(20);

      if (q) {
        query = query.ilike("display_name", `%${q}%`);
      }

      const { data, error } = await query;
      if (error) return err(error.message, 500);
      return json(data);
    }

    return err("Not found", 404);
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : "Internal error";
    return err(message, 500);
  }
});
