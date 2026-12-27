import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { secondStep } from "../_shared/mfa.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function maskSecret(val: string): string {
  if (!val || val.length < 8) return "••••••••";
  return val.slice(0, 4) + "••••" + val.slice(-4);
}

function maskConfigSecrets(config: Record<string, unknown>, schema: any[]): Record<string, unknown> {
  const masked = { ...config };
  for (const field of schema) {
    if (field.type === "secret" && masked[field.key] && typeof masked[field.key] === "string") {
      masked[field.key] = maskSecret(masked[field.key] as string);
    }
  }
  return masked;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const sb = createClient(supabaseUrl, serviceKey);

  const authHeader = req.headers.get("authorization");
  if (!authHeader) return json({ error: "Unauthorized" }, 401);
  const token = authHeader.replace("Bearer ", "");
  const { data: { user: caller } } = await sb.auth.getUser(token);
  if (!caller) return json({ error: "Invalid token" }, 401);
  const second = await secondStep(authHeader);
  if (second) return json({ error: second.error, code: second.code }, second.status);

  const { data: callerProfile } = await sb
    .from("profiles")
    .select("tenant_id, is_platform_admin, email, full_name")
    .eq("id", caller.id)
    .single();

  const { data: callerRole } = await sb
    .from("user_roles")
    .select("role")
    .eq("user_id", caller.id)
    .single();

  const isPlatformAdmin = callerProfile?.is_platform_admin === true;
  const isAdmin = callerRole?.role === "admin";
  const callerTenantId = callerProfile?.tenant_id || "";

  if (!isPlatformAdmin && !isAdmin) {
    return json({ error: "Admin access required" }, 403);
  }

  async function writeAuditLog(action: string, entityType: string, entityId: string, oldValue: unknown, newValue: unknown, tenantContext: string) {
    await sb.from("admin_audit_logs").insert({
      actor_id: caller!.id,
      actor_email: callerProfile?.email || "",
      actor_role: isPlatformAdmin ? "super_admin" : (callerRole?.role || "viewer"),
      action,
      entity_type: entityType,
      entity_id: entityId,
      old_value: oldValue as any,
      new_value: newValue as any,
      tenant_context: tenantContext,
    });
  }

  try {
    const body = await req.json();
    const { action } = body;

    // ========== EXTERNAL SERVICE CONFIGS ==========

    if (action === "list_service_types") {
      const { data } = await sb.from("external_service_types").select("*").eq("active", true).order("name");
      return json({ data: data || [] });
    }

    if (action === "list_service_configs") {
      const tenantId = isPlatformAdmin ? (body.tenant_id || callerTenantId) : callerTenantId;
      const { data } = await sb
        .from("external_service_configs")
        .select("*, external_service_types(code, name, category, icon_name, config_schema)")
        .or(`tenant_id.eq.${tenantId},tenant_id.is.null`)
        .order("created_at", { ascending: false });

      // Mask secrets in config_json
      const masked = (data || []).map((cfg: any) => {
        const schema = cfg.external_service_types?.config_schema || [];
        return { ...cfg, config_json: maskConfigSecrets(cfg.config_json || {}, schema) };
      });
      return json({ data: masked });
    }

    if (action === "upsert_service_config") {
      const { id, service_type_id, title, config_json, status, tenant_id } = body;
      const effectiveTenantId = isPlatformAdmin ? (tenant_id || callerTenantId) : callerTenantId;

      if (!isPlatformAdmin && tenant_id && tenant_id !== callerTenantId) {
        return json({ error: "Cannot manage configs for other tenants" }, 403);
      }

      // If updating, merge secrets (don't overwrite masked values)
      let finalConfig = config_json || {};
      if (id) {
        const { data: existing } = await sb.from("external_service_configs")
          .select("config_json, external_service_types(config_schema)")
          .eq("id", id).single();
        if (existing) {
          const schema = (existing as any).external_service_types?.config_schema || [];
          for (const field of schema) {
            if (field.type === "secret" && finalConfig[field.key] && (finalConfig[field.key] as string).includes("••••")) {
              finalConfig[field.key] = (existing.config_json as any)?.[field.key] || "";
            }
          }
        }
      }

      const record: any = {
        service_type_id,
        title: title || "Untitled",
        config_json: finalConfig,
        status: status || "active",
        tenant_id: effectiveTenantId,
        updated_by: caller.id,
      };

      let result;
      if (id) {
        const { data, error } = await sb.from("external_service_configs").update(record).eq("id", id).select().single();
        if (error) return json({ error: error.message }, 500);
        result = data;
        await writeAuditLog("service_config_updated", "external_service", id, {}, { title, status }, effectiveTenantId);
      } else {
        record.created_by = caller.id;
        const { data, error } = await sb.from("external_service_configs").insert(record).select().single();
        if (error) return json({ error: error.message }, 500);
        result = data;
        await writeAuditLog("service_config_created", "external_service", result.id, {}, { title, service_type_id, status }, effectiveTenantId);
      }

      return json({ data: result });
    }

    if (action === "delete_service_config") {
      const { id } = body;
      if (!id) return json({ error: "id required" }, 400);

      const { data: existing } = await sb.from("external_service_configs").select("title, tenant_id").eq("id", id).single();
      if (!existing) return json({ error: "Not found" }, 404);
      if (!isPlatformAdmin && existing.tenant_id !== callerTenantId) return json({ error: "Forbidden" }, 403);

      const { error } = await sb.from("external_service_configs").delete().eq("id", id);
      if (error) return json({ error: error.message }, 500);

      await writeAuditLog("service_config_deleted", "external_service", id, { title: existing.title }, {}, existing.tenant_id || "");
      return json({ ok: true });
    }

    if (action === "test_service") {
      const { id } = body;
      if (!id) return json({ error: "id required" }, 400);

      const { data: cfg } = await sb.from("external_service_configs")
        .select("*, external_service_types(code)")
        .eq("id", id).single();
      if (!cfg) return json({ error: "Not found" }, 404);

      const serviceCode = (cfg as any).external_service_types?.code;
      const config = cfg.config_json as any;

      try {
        if (serviceCode === "slack" && config.webhook_url) {
          const resp = await fetch(config.webhook_url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text: "🔔 Ayonix FRS test message" }),
          });
          if (!resp.ok) throw new Error(`Slack returned ${resp.status}`);
          return json({ ok: true, message: "Slack test message sent" });
        }
        if (serviceCode === "teams" && config.webhook_url) {
          const resp = await fetch(config.webhook_url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text: "🔔 Ayonix FRS test message" }),
          });
          if (!resp.ok) throw new Error(`Teams returned ${resp.status}`);
          return json({ ok: true, message: "Teams test message sent" });
        }
        return json({ ok: true, message: `Test for ${serviceCode} is not yet automated` });
      } catch (err: any) {
        return json({ error: err.message }, 400);
      }
    }

    // ========== WEBHOOKS ==========

    if (action === "list_webhooks") {
      const tenantId = isPlatformAdmin ? (body.tenant_id || callerTenantId) : callerTenantId;
      const { data } = await sb.from("webhook_configs")
        .select("*")
        .or(`tenant_id.eq.${tenantId},tenant_id.is.null`)
        .order("created_at", { ascending: false });

      // Mask secret tokens
      const masked = (data || []).map((wh: any) => ({
        ...wh,
        secret_token: wh.secret_token ? maskSecret(wh.secret_token) : "",
      }));
      return json({ data: masked });
    }

    if (action === "upsert_webhook") {
      const { id, title, url, method, headers_json, secret_token, event_subscriptions, status, tenant_id } = body;
      const effectiveTenantId = isPlatformAdmin ? (tenant_id || callerTenantId) : callerTenantId;

      if (!title || !url) return json({ error: "title and url required" }, 400);
      if (!url.startsWith("https://")) return json({ error: "Webhook URL must use HTTPS" }, 400);

      let finalSecret = secret_token || "";
      if (id && finalSecret.includes("••••")) {
        const { data: existing } = await sb.from("webhook_configs").select("secret_token").eq("id", id).single();
        finalSecret = existing?.secret_token || "";
      }

      const record: any = {
        title,
        url,
        method: method || "POST",
        headers_json: headers_json || {},
        secret_token: finalSecret,
        event_subscriptions: event_subscriptions || [],
        status: status || "active",
        tenant_id: effectiveTenantId,
        updated_by: caller.id,
      };

      let result;
      if (id) {
        const { data, error } = await sb.from("webhook_configs").update(record).eq("id", id).select().single();
        if (error) return json({ error: error.message }, 500);
        result = data;
        await writeAuditLog("webhook_updated", "webhook", id, {}, { title, url, status }, effectiveTenantId);
      } else {
        record.created_by = caller.id;
        const { data, error } = await sb.from("webhook_configs").insert(record).select().single();
        if (error) return json({ error: error.message }, 500);
        result = data;
        await writeAuditLog("webhook_created", "webhook", result.id, {}, { title, url }, effectiveTenantId);
      }
      return json({ data: result });
    }

    if (action === "delete_webhook") {
      const { id } = body;
      if (!id) return json({ error: "id required" }, 400);
      const { data: existing } = await sb.from("webhook_configs").select("title, tenant_id").eq("id", id).single();
      if (!existing) return json({ error: "Not found" }, 404);
      if (!isPlatformAdmin && existing.tenant_id !== callerTenantId) return json({ error: "Forbidden" }, 403);

      await sb.from("webhook_configs").delete().eq("id", id);
      await writeAuditLog("webhook_deleted", "webhook", id, { title: existing.title }, {}, existing.tenant_id || "");
      return json({ ok: true });
    }

    if (action === "test_webhook") {
      const { id } = body;
      if (!id) return json({ error: "id required" }, 400);
      const { data: wh } = await sb.from("webhook_configs").select("*").eq("id", id).single();
      if (!wh) return json({ error: "Not found" }, 404);

      try {
        const resp = await fetch(wh.url, {
          method: wh.method || "POST",
          headers: { "Content-Type": "application/json", ...(wh.headers_json as any || {}) },
          body: JSON.stringify({ event: "test", timestamp: new Date().toISOString(), source: "ayonix_frs" }),
        });
        await writeAuditLog("webhook_tested", "webhook", id, {}, { status: resp.status }, wh.tenant_id || "");
        return json({ ok: resp.ok, status: resp.status });
      } catch (err: any) {
        return json({ error: err.message }, 400);
      }
    }

    // ========== TOOLS ==========

    if (action === "list_tools") {
      const { data: tools } = await sb.from("tool_registry").select("*").eq("active", true).order("category, name");
      const tenantId = isPlatformAdmin ? (body.tenant_id || callerTenantId) : callerTenantId;
      const { data: configs } = await sb.from("tool_configurations")
        .select("*")
        .or(`tenant_id.eq.${tenantId},tenant_id.is.null`);

      const configMap = new Map((configs || []).map((c: any) => [c.tool_id, c]));
      const merged = (tools || []).map((t: any) => ({
        ...t,
        enabled: configMap.get(t.id)?.enabled || false,
        config: configMap.get(t.id)?.config_json || {},
        config_id: configMap.get(t.id)?.id || null,
      }));
      return json({ data: merged });
    }

    if (action === "toggle_tool") {
      const { tool_id, enabled, tenant_id } = body;
      if (!tool_id) return json({ error: "tool_id required" }, 400);
      const effectiveTenantId = isPlatformAdmin ? (tenant_id || callerTenantId) : callerTenantId;

      // Check dependency
      const { data: tool } = await sb.from("tool_registry").select("requires_service, name").eq("id", tool_id).single();
      if (enabled && tool?.requires_service) {
        const { data: svcType } = await sb.from("external_service_types").select("id").eq("code", tool.requires_service).single();
        if (svcType) {
          const { data: svcCfg } = await sb.from("external_service_configs")
            .select("id").eq("service_type_id", svcType.id).eq("status", "active")
            .or(`tenant_id.eq.${effectiveTenantId},tenant_id.is.null`).limit(1);
          if (!svcCfg?.length) {
            return json({ error: `Requires active ${tool.requires_service} service configuration` }, 400);
          }
        }
      }

      const { error } = await sb.from("tool_configurations").upsert({
        tool_id,
        tenant_id: effectiveTenantId,
        enabled: !!enabled,
        updated_by: caller.id,
        created_by: caller.id,
      }, { onConflict: "tenant_id,tool_id" });

      if (error) return json({ error: error.message }, 500);
      await writeAuditLog("tool_toggled", "tool", tool_id, {}, { enabled, tool_name: tool?.name }, effectiveTenantId);
      return json({ ok: true });
    }

    // ========== VOICE PROVIDER ==========

    if (action === "get_voice_config") {
      const tenantId = isPlatformAdmin ? (body.tenant_id || callerTenantId) : callerTenantId;
      const { data } = await sb.from("voice_provider_configs")
        .select("*")
        .or(`tenant_id.eq.${tenantId},tenant_id.is.null`)
        .order("created_at", { ascending: false })
        .limit(1);

      const cfg = data?.[0] || null;
      if (cfg) {
        const c = cfg.config_json as any;
        if (c?.api_key) c.api_key = maskSecret(c.api_key);
        cfg.config_json = c;
      }
      return json({ data: cfg });
    }

    if (action === "upsert_voice_config") {
      const { id, provider_code, enabled, config_json, active, tenant_id } = body;
      const effectiveTenantId = isPlatformAdmin ? (tenant_id || callerTenantId) : callerTenantId;

      let finalConfig = config_json || {};
      if (id && finalConfig.api_key && (finalConfig.api_key as string).includes("••••")) {
        const { data: existing } = await sb.from("voice_provider_configs").select("config_json").eq("id", id).single();
        if (existing) finalConfig.api_key = (existing.config_json as any)?.api_key || "";
      }

      const record: any = {
        provider_code: provider_code || "elevenlabs",
        enabled: enabled !== undefined ? enabled : false,
        config_json: finalConfig,
        active: active !== undefined ? active : false,
        tenant_id: effectiveTenantId,
        updated_by: caller.id,
      };

      let result;
      if (id) {
        const { data, error } = await sb.from("voice_provider_configs").update(record).eq("id", id).select().single();
        if (error) return json({ error: error.message }, 500);
        result = data;
        await writeAuditLog("voice_config_updated", "voice_provider", id, {}, { provider_code, enabled }, effectiveTenantId);
      } else {
        record.created_by = caller.id;
        const { data, error } = await sb.from("voice_provider_configs").insert(record).select().single();
        if (error) return json({ error: error.message }, 500);
        result = data;
        await writeAuditLog("voice_config_created", "voice_provider", result.id, {}, { provider_code }, effectiveTenantId);
      }
      return json({ data: result });
    }

    if (action === "delete_voice_config") {
      const { id } = body;
      if (!id) return json({ error: "id required" }, 400);
      const { data: existing } = await sb.from("voice_provider_configs").select("tenant_id").eq("id", id).single();
      if (!existing) return json({ error: "Not found" }, 404);
      if (!isPlatformAdmin && existing.tenant_id !== callerTenantId) return json({ error: "Forbidden" }, 403);

      await sb.from("voice_provider_configs").delete().eq("id", id);
      await writeAuditLog("voice_config_deleted", "voice_provider", id, {}, {}, existing.tenant_id || "");
      return json({ ok: true });
    }

    if (action === "test_voice") {
      const { id } = body;
      if (!id) return json({ error: "id required" }, 400);
      const { data: cfg } = await sb.from("voice_provider_configs").select("*").eq("id", id).single();
      if (!cfg) return json({ error: "Not found" }, 404);

      const config = cfg.config_json as any;
      if (!config?.api_key) return json({ error: "API key not configured" }, 400);

      try {
        const voiceId = config.default_voice || "JBFqnCBsd6RMkjVDRZzb";
        const resp = await fetch(
          `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}?output_format=mp3_22050_32`,
          {
            method: "POST",
            headers: {
              "xi-api-key": config.api_key,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              text: "Hello, this is a test from Ayonix Face Recognition System.",
              model_id: config.model || "eleven_multilingual_v2",
              voice_settings: {
                stability: config.stability ?? 0.5,
                similarity_boost: config.similarity ?? 0.75,
              },
            }),
          }
        );
        if (!resp.ok) {
          const errText = await resp.text();
          throw new Error(`ElevenLabs API returned ${resp.status}: ${errText}`);
        }
        await writeAuditLog("voice_config_tested", "voice_provider", id, {}, { result: "success" }, cfg.tenant_id || "");
        return json({ ok: true, message: "Voice test successful" });
      } catch (err: any) {
        return json({ error: err.message }, 400);
      }
    }

    // ========== EVENT SUBSCRIPTIONS ==========

    if (action === "list_event_subscriptions") {
      const { service_config_id } = body;
      if (!service_config_id) return json({ error: "service_config_id required" }, 400);
      const { data } = await sb.from("service_event_subscriptions")
        .select("*").eq("service_config_id", service_config_id);
      return json({ data: data || [] });
    }

    if (action === "upsert_event_subscriptions") {
      const { service_config_id, events } = body;
      if (!service_config_id || !Array.isArray(events)) return json({ error: "service_config_id and events required" }, 400);

      // Delete existing and re-insert
      await sb.from("service_event_subscriptions").delete().eq("service_config_id", service_config_id);
      if (events.length > 0) {
        const rows = events.map((e: any) => ({
          service_config_id,
          event_code: e.event_code,
          enabled: e.enabled !== false,
        }));
        await sb.from("service_event_subscriptions").insert(rows);
      }

      await writeAuditLog("event_subscriptions_updated", "external_service", service_config_id, {}, { events }, callerTenantId);
      return json({ ok: true });
    }

    return json({ error: `Unknown action: ${action}` }, 400);
  } catch (err: any) {
    return json({ error: err.message }, 500);
  }
});
