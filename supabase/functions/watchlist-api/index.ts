import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { stripBearerPrefix, timingSafeEqual } from "../_shared/timing-safe-equal.ts";
import { secondStep } from "../_shared/mfa.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
  "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,OPTIONS",
};

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY");
const TWILIO_ACCOUNT_SID = Deno.env.get("TWILIO_ACCOUNT_SID");
const TWILIO_AUTH_TOKEN = Deno.env.get("TWILIO_AUTH_TOKEN");
const TWILIO_WHATSAPP_FROM = Deno.env.get("TWILIO_WHATSAPP_FROM"); // e.g. whatsapp:+14155238886
const META_WA_TOKEN = Deno.env.get("META_WHATSAPP_TOKEN");
const META_WA_PHONE_ID = Deno.env.get("META_WHATSAPP_PHONE_ID");

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
const err = (m: string, s = 400) => json({ error: m }, s);

function redactConfig(type: string, cfg: any) {
  const c = { ...(cfg || {}) };
  // No secrets stored client-side, but be defensive.
  if (c.token) c.token = "***";
  if (c.api_key) c.api_key = "***";
  return c;
}

function renderTemplate(tpl: string, ctx: Record<string, string | number>): string {
  if (!tpl) return "";
  return String(tpl).replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, k) =>
    ctx[k] !== undefined ? String(ctx[k]) : "",
  );
}

function escapeHtml(s: string) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}

function isEmail(s: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
}
function isUrl(s: string) {
  try { const u = new URL(s); return u.protocol === "http:" || u.protocol === "https:"; } catch { return false; }
}
function isPhone(s: string) {
  return /^\+?[1-9]\d{6,14}$/.test(String(s).replace(/[\s-]/g, ""));
}

/** ===== Dispatchers ===== */

async function sendEmail(cfg: any, ctx: Record<string, string | number>) {
  const recipients: string[] = String(cfg?.recipients || "")
    .split(/[,;\n]/).map((s) => s.trim()).filter(Boolean);
  if (!recipients.length || !recipients.every(isEmail)) {
    return { ok: false, error: "invalid_recipients", request: { recipients }, response: {} };
  }
  const subject = renderTemplate(cfg.subject || "Ayonix Watchlist Alert", ctx);
  const body = renderTemplate(cfg.message || "{{person_name}} was seen on {{camera}} at {{timestamp}} (confidence {{confidence}}).", ctx);
  const html = `<div style="font-family:system-ui,sans-serif;line-height:1.5">${escapeHtml(body).replace(/\n/g, "<br/>")}</div>`;
  const request = { to: recipients, subject };
  if (!RESEND_API_KEY) {
    return { ok: false, error: "email_provider_not_configured (set RESEND_API_KEY)", request, response: {} };
  }
  const from = cfg.from || "Ayonix Alerts <onboarding@resend.dev>";
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${RESEND_API_KEY}` },
    body: JSON.stringify({ from, to: recipients, subject, html, text: body }),
  });
  const text = await r.text();
  return { ok: r.ok, error: r.ok ? undefined : `http_${r.status}`, request, response: { status: r.status, body: text.slice(0, 2000) } };
}

async function sendHttp(cfg: any, ctx: Record<string, string | number>) {
  const url = String(cfg?.url || "");
  if (!isUrl(url)) return { ok: false, error: "invalid_url", request: { url }, response: {} };
  const method = (cfg.method || "GET").toUpperCase() === "POST" ? "POST" : "GET";
  const timeoutMs = Math.min(Math.max(parseInt(String(cfg.timeout_ms || 5000), 10) || 5000, 500), 30000);
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const init: RequestInit = { method, signal: ctrl.signal, redirect: "manual" };
    if (method === "POST") {
      (init.headers as any) = { "Content-Type": "application/json" };
      init.body = JSON.stringify({
        event: "watchlist_alert",
        person_id: ctx.person_id, person_name: ctx.person_name,
        camera: ctx.camera, camera_id: ctx.camera_id,
        confidence: ctx.confidence, timestamp: ctx.timestamp,
      });
    }
    const r = await fetch(url, init);
    const body = await r.text().catch(() => "");
    return { ok: r.ok, error: r.ok ? undefined : `http_${r.status}`, request: { url, method, timeoutMs }, response: { status: r.status, body: body.slice(0, 4000) } };
  } catch (e) {
    return { ok: false, error: (e as Error).message || "fetch_failed", request: { url, method, timeoutMs }, response: {} };
  } finally { clearTimeout(tid); }
}

async function sendWhatsApp(cfg: any, ctx: Record<string, string | number>) {
  const to = String(cfg?.phone || "").replace(/[\s-]/g, "");
  if (!isPhone(to)) return { ok: false, error: "invalid_phone", request: { to }, response: {} };
  const message = renderTemplate(cfg.message || "Watchlist alert: {{person_name}} on {{camera}} at {{timestamp}}", ctx);
  const provider = cfg.provider || (TWILIO_ACCOUNT_SID ? "twilio" : META_WA_TOKEN ? "meta_cloud" : "none");

  if (provider === "twilio") {
    if (!TWILIO_ACCOUNT_SID || !TWILIO_AUTH_TOKEN || !TWILIO_WHATSAPP_FROM) {
      return { ok: false, error: "whatsapp_provider_not_configured (twilio secrets missing)", request: { to, provider }, response: {} };
    }
    const url = `https://api.twilio.com/2010-04-01/Accounts/${TWILIO_ACCOUNT_SID}/Messages.json`;
    const form = new URLSearchParams({
      From: TWILIO_WHATSAPP_FROM,
      To: `whatsapp:${to.startsWith("+") ? to : "+" + to}`,
      Body: message,
    });
    const auth = btoa(`${TWILIO_ACCOUNT_SID}:${TWILIO_AUTH_TOKEN}`);
    const r = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    const body = await r.text();
    return { ok: r.ok, error: r.ok ? undefined : `http_${r.status}`, request: { to, provider }, response: { status: r.status, body: body.slice(0, 2000) } };
  }

  if (provider === "meta_cloud") {
    if (!META_WA_TOKEN || !META_WA_PHONE_ID) {
      return { ok: false, error: "whatsapp_provider_not_configured (meta secrets missing)", request: { to, provider }, response: {} };
    }
    const r = await fetch(`https://graph.facebook.com/v20.0/${META_WA_PHONE_ID}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${META_WA_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", to, type: "text", text: { body: message } }),
    });
    const body = await r.text();
    return { ok: r.ok, error: r.ok ? undefined : `http_${r.status}`, request: { to, provider }, response: { status: r.status, body: body.slice(0, 2000) } };
  }

  return { ok: false, error: "whatsapp_provider_not_configured", request: { to, provider }, response: {} };
}

async function dispatchChannel(type: string, cfg: any, ctx: Record<string, string | number>) {
  if (type === "email") return sendEmail(cfg, ctx);
  if (type === "http") return sendHttp(cfg, ctx);
  if (type === "whatsapp") return sendWhatsApp(cfg, ctx);
  return { ok: false, error: "unknown_channel_type", request: {}, response: {} };
}

/** ===== Handler ===== */

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  const url = new URL(req.url);
  const action = url.searchParams.get("action") || "";

  const authHeader = req.headers.get("Authorization") || "";
  const bearer = stripBearerPrefix(authHeader);
  // Constant-time: this one guards the service-role key, so a short-circuiting
  // compare here leaks more than the publish token in gateway-api does.
  const isServiceCall = Boolean(bearer) && (await timingSafeEqual(bearer, SERVICE_KEY));

  const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });

  // For user-authenticated actions
  let userId: string | null = null;
  let tenantId: string | null = null;

  if (!isServiceCall) {
    if (!bearer) return err("Unauthorized — missing Authorization header", 401);
    const userClient = createClient(SUPABASE_URL, ANON_KEY, {
      global: { headers: { Authorization: `Bearer ${bearer}` } },
      auth: { persistSession: false },
    });
    const { data: u, error: uErr } = await userClient.auth.getUser();
    if (uErr || !u?.user) return err("Unauthorized", 401);
    const second = await secondStep(`Bearer ${bearer}`);
    if (second) return err(second.error, second.status);
    userId = u.user.id;
    const { data: prof } = await admin.from("profiles").select("tenant_id").eq("id", userId).maybeSingle();
    tenantId = prof?.tenant_id || null;
    if (!tenantId) return err("No tenant for user", 403);
  }

  try {
    if (action === "list" && req.method === "GET") {
      const { data: items, error: iErr } = await admin
        .from("watchlist_items")
        .select("*, persons!inner(display_name, surname, tags)")
        .eq("tenant_id", tenantId)
        .order("created_at", { ascending: false });
      if (iErr) return err(iErr.message, 500);
      const ids = (items || []).map((i: any) => i.id);
      let channelsByItem: Record<string, any[]> = {};
      let lastLogByItem: Record<string, any> = {};
      if (ids.length) {
        const { data: chans } = await admin.from("watchlist_alert_channels").select("*").in("watchlist_item_id", ids);
        for (const c of chans || []) {
          (channelsByItem[c.watchlist_item_id] ||= []).push({ ...c, config: redactConfig(c.type, c.config) });
        }
        const { data: logs } = await admin
          .from("watchlist_alert_logs").select("watchlist_item_id, created_at, status, channel_type")
          .in("watchlist_item_id", ids).order("created_at", { ascending: false });
        for (const l of logs || []) if (!lastLogByItem[l.watchlist_item_id]) lastLogByItem[l.watchlist_item_id] = l;
      }
      return json({
        items: (items || []).map((i: any) => ({
          ...i,
          person: { display_name: i.persons?.display_name, surname: i.persons?.surname, tags: i.persons?.tags },
          channels: channelsByItem[i.id] || [],
          last_log: lastLogByItem[i.id] || null,
        })),
      });
    }

    if (action === "create" && req.method === "POST") {
      const body = await req.json();
      const { person_id, enrollment_id, cooldown_seconds, notes, status, channels } = body || {};
      if (!person_id) return err("person_id required");
      // Verify person belongs to tenant
      const { data: p } = await admin.from("persons").select("id,tenant_id").eq("id", person_id).maybeSingle();
      if (!p || p.tenant_id !== tenantId) return err("Person not found in tenant", 404);

      const { data: item, error: cErr } = await admin
        .from("watchlist_items")
        .insert({
          tenant_id: tenantId, person_id, enrollment_id: enrollment_id || null,
          created_by: userId, status: status || "active",
          cooldown_seconds: Math.max(0, parseInt(String(cooldown_seconds ?? 300), 10) || 300),
          notes: notes || null,
        }).select().single();
      if (cErr) return err(cErr.message, 400);

      if (Array.isArray(channels) && channels.length) {
        const rows = channels.map((c: any) => ({
          watchlist_item_id: item.id, type: c.type, enabled: !!c.enabled, config: c.config || {},
        }));
        const { error: chErr } = await admin.from("watchlist_alert_channels").insert(rows);
        if (chErr) return err(chErr.message, 400);
      }
      return json({ item });
    }

    if (action === "update" && req.method === "POST") {
      const body = await req.json();
      const { id, cooldown_seconds, notes, status, channels } = body || {};
      if (!id) return err("id required");
      const { data: it } = await admin.from("watchlist_items").select("tenant_id").eq("id", id).maybeSingle();
      if (!it || it.tenant_id !== tenantId) return err("Not found", 404);

      const patch: any = {};
      if (cooldown_seconds !== undefined) patch.cooldown_seconds = Math.max(0, parseInt(String(cooldown_seconds), 10) || 0);
      if (notes !== undefined) patch.notes = notes;
      if (status !== undefined) patch.status = status;
      if (Object.keys(patch).length) await admin.from("watchlist_items").update(patch).eq("id", id);

      if (Array.isArray(channels)) {
        await admin.from("watchlist_alert_channels").delete().eq("watchlist_item_id", id);
        if (channels.length) {
          const rows = channels.map((c: any) => ({
            watchlist_item_id: id, type: c.type, enabled: !!c.enabled, config: c.config || {},
          }));
          await admin.from("watchlist_alert_channels").insert(rows);
        }
      }
      return json({ ok: true });
    }

    if (action === "remove" && req.method === "POST") {
      const body = await req.json();
      const id = body?.id;
      if (!id) return err("id required");
      const { data: it } = await admin.from("watchlist_items").select("tenant_id").eq("id", id).maybeSingle();
      if (!it || it.tenant_id !== tenantId) return err("Not found", 404);
      await admin.from("watchlist_items").delete().eq("id", id);
      return json({ ok: true });
    }

    if (action === "logs" && req.method === "GET") {
      const id = url.searchParams.get("id");
      const limit = Math.min(parseInt(url.searchParams.get("limit") || "50", 10) || 50, 200);
      if (!id) return err("id required");
      const { data: it } = await admin.from("watchlist_items").select("tenant_id").eq("id", id).maybeSingle();
      if (!it || it.tenant_id !== tenantId) return err("Not found", 404);
      const { data: logs } = await admin.from("watchlist_alert_logs").select("*").eq("watchlist_item_id", id).order("created_at", { ascending: false }).limit(limit);
      return json({ logs: logs || [] });
    }

    if (action === "test_channel" && req.method === "POST") {
      const body = await req.json();
      const { type, config } = body || {};
      const ctx = {
        person_id: "test-person", person_name: "Test Person",
        camera: "Test Camera", camera_id: "test-cam",
        confidence: "0.95", timestamp: new Date().toISOString(),
      };
      const result = await dispatchChannel(type, config, ctx);
      return json(result);
    }

    // Internal trigger from verification pipeline (or anyone authenticated)
    if (action === "trigger" && req.method === "POST") {
      const body = await req.json();
      const { tenant_id, person_id, camera_id, camera_name, confidence } = body || {};
      if (!tenant_id || !person_id) return err("tenant_id, person_id required");
      // If user call, must match their tenant
      if (!isServiceCall && tenant_id !== tenantId) return err("Forbidden", 403);

      const { data: items } = await admin
        .from("watchlist_items")
        .select("*, persons(display_name)")
        .eq("tenant_id", tenant_id).eq("person_id", person_id).eq("status", "active");
      if (!items || !items.length) return json({ dispatched: 0 });

      let dispatched = 0;
      for (const item of items) {
        // Cooldown check + atomic update
        const cooldown = item.cooldown_seconds || 0;
        const cutoff = new Date(Date.now() - cooldown * 1000).toISOString();
        const { data: updated } = await admin
          .from("watchlist_items")
          .update({ last_alert_sent_at: new Date().toISOString() })
          .eq("id", item.id)
          .or(`last_alert_sent_at.is.null,last_alert_sent_at.lt.${cutoff}`)
          .select("id");
        if (!updated || !updated.length) continue;

        const { data: channels } = await admin
          .from("watchlist_alert_channels").select("*").eq("watchlist_item_id", item.id).eq("enabled", true);
        const ctx = {
          person_id, person_name: item.persons?.display_name || "Unknown",
          camera: camera_name || camera_id || "Unknown camera",
          camera_id: camera_id || "",
          confidence: typeof confidence === "number" ? confidence.toFixed(3) : String(confidence ?? ""),
          timestamp: new Date().toISOString(),
        };

        for (const ch of channels || []) {
          const r = await dispatchChannel(ch.type, ch.config, ctx);
          await admin.from("watchlist_alert_logs").insert({
            watchlist_item_id: item.id,
            channel_type: ch.type,
            status: r.ok ? "success" : "failed",
            request_payload: r.request || {},
            response_payload: r.response || {},
            error_message: r.ok ? null : (r.error || "unknown"),
          });
        }
        dispatched++;
      }
      return json({ dispatched });
    }

    return err("Unknown action", 404);
  } catch (e) {
    return err((e as Error).message || "internal_error", 500);
  }
});
