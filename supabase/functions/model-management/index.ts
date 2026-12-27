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

function maskSecret(value: string): string {
  if (!value || value.length <= 8) return "••••••••";
  return value.substring(0, 4) + "••••" + value.substring(value.length - 4);
}

// ==================== AES-256-GCM ENCRYPTION ====================
async function getEncryptionKey(): Promise<CryptoKey> {
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const encoder = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    "raw", encoder.encode(serviceKey), "HKDF", false, ["deriveKey"]
  );
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: encoder.encode("model-secrets-v1"), info: encoder.encode("aes-key") },
    keyMaterial, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]
  );
}

async function encryptSecret(plaintext: string): Promise<string> {
  const key = await getEncryptionKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(plaintext);
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoded);
  const combined = new Uint8Array(iv.length + new Uint8Array(ciphertext).length);
  combined.set(iv);
  combined.set(new Uint8Array(ciphertext), iv.length);
  return "enc::" + btoa(String.fromCharCode(...combined));
}

async function decryptSecret(stored: string): Promise<string> {
  if (!stored.startsWith("enc::")) return stored; // legacy plaintext fallback
  const raw = Uint8Array.from(atob(stored.slice(5)), c => c.charCodeAt(0));
  const iv = raw.slice(0, 12);
  const ciphertext = raw.slice(12);
  const key = await getEncryptionKey();
  const decrypted = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
  return new TextDecoder().decode(decrypted);
}

// Parse HuggingFace URL to extract repo identifier
function parseHfUrl(url: string): string | null {
  try {
    const u = new URL(url);
    if (!u.hostname.includes("huggingface.co")) return null;
    const parts = u.pathname.split("/").filter(Boolean);
    // e.g. /deepinsight/insightface or /deepinsight/insightface/tree/main
    if (parts.length >= 2) return `${parts[0]}/${parts[1]}`;
    return null;
  } catch {
    return null;
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const sb = createClient(supabaseUrl, serviceKey);

  // Authenticate caller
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

    // ==================== DISCOVER HUGGING FACE ONNX FILES ====================
    if (action === "discover_hf") {
      const { url } = body;
      if (!url) return json({ error: "url required" }, 400);

      const repoId = parseHfUrl(url);
      if (!repoId) return json({ error: "Invalid Hugging Face URL. Expected format: https://huggingface.co/owner/model" }, 400);

      console.log(`[discover_hf] Fetching repo: ${repoId}`);

      // Fetch repo info which includes siblings (file list)
      const repoRes = await fetch(`https://huggingface.co/api/models/${repoId}`, {
        headers: { "User-Agent": "Ayonix-ModelManager/1.0" },
      });

      if (!repoRes.ok) {
        const status = repoRes.status;
        await repoRes.text();
        if (status === 404) return json({ error: `Repository not found: ${repoId}` }, 404);
        if (status === 401 || status === 403) return json({ error: "Repository is private or access denied" }, 403);
        return json({ error: `Failed to fetch repository (HTTP ${status})` }, 502);
      }

      const repoData = await repoRes.json();
      const siblings = repoData.siblings || [];

      // Also try to list files from tree API for more complete results
      let treeFiles: any[] = [];
      try {
        const treeRes = await fetch(`https://huggingface.co/api/models/${repoId}/tree/main`, {
          headers: { "User-Agent": "Ayonix-ModelManager/1.0" },
        });
        if (treeRes.ok) {
          treeFiles = await treeRes.json();
        } else {
          await treeRes.text();
        }
      } catch {
        // Tree API may not work for all repos
      }

      // Combine file lists and find ONNX files
      const allFiles = new Map<string, any>();

      for (const s of siblings) {
        if (s.rfilename?.endsWith(".onnx")) {
          allFiles.set(s.rfilename, {
            filename: s.rfilename.split("/").pop(),
            path: s.rfilename,
            size: s.size || null,
            lastModified: s.lastModified || null,
            downloadUrl: `https://huggingface.co/${repoId}/resolve/main/${s.rfilename}`,
          });
        }
      }

      for (const f of treeFiles) {
        const path = f.path || f.rfilename;
        if (path?.endsWith(".onnx") && !allFiles.has(path)) {
          allFiles.set(path, {
            filename: path.split("/").pop(),
            path,
            size: f.size || null,
            lastModified: f.lastModified || null,
            downloadUrl: `https://huggingface.co/${repoId}/resolve/main/${path}`,
          });
        }
      }

      const onnxFiles = Array.from(allFiles.values());

      if (onnxFiles.length === 0) {
        // Try subdirectories
        const subdirs = treeFiles.filter((f: any) => f.type === "directory");
        for (const dir of subdirs.slice(0, 10)) {
          try {
            const subRes = await fetch(`https://huggingface.co/api/models/${repoId}/tree/main/${dir.path}`, {
              headers: { "User-Agent": "Ayonix-ModelManager/1.0" },
            });
            if (subRes.ok) {
              const subFiles = await subRes.json();
              for (const sf of subFiles) {
                const p = sf.path || `${dir.path}/${sf.rfilename || sf.name}`;
                if (p?.endsWith(".onnx")) {
                  onnxFiles.push({
                    filename: p.split("/").pop(),
                    path: p,
                    size: sf.size || null,
                    lastModified: sf.lastModified || null,
                    downloadUrl: `https://huggingface.co/${repoId}/resolve/main/${p}`,
                  });
                }
              }
            } else {
              await subRes.text();
            }
          } catch { /* skip */ }
        }
      }

      await writeAuditLog("hf_discovery", "model", repoId,
        { url },
        { onnx_count: onnxFiles.length, files: onnxFiles.map(f => f.path) },
        callerTenantId
      );

      return json({
        repo_id: repoId,
        repo_name: repoData.modelId || repoId,
        description: repoData.description || "",
        tags: repoData.tags || [],
        onnx_files: onnxFiles,
      });
    }

    // ==================== ADD FACE MODEL ====================
    if (action === "add_face_model") {
      const {
        model_name, version, source_mode, model_work_type,
        artifact_url, artifact_path, artifact_filename,
        architecture, embedding_dim, training_dataset,
        description, metadata, tenant_id: targetTenantId,
      } = body;

      if (!model_name) return json({ error: "model_name required" }, 400);
      if (!model_work_type) return json({ error: "model_work_type required" }, 400);
      if (!source_mode || !["online", "offline"].includes(source_mode)) {
        return json({ error: "source_mode must be 'online' or 'offline'" }, 400);
      }
      if (source_mode === "online" && !artifact_url) {
        return json({ error: "artifact_url required for online source" }, 400);
      }
      if (source_mode === "offline" && !artifact_path) {
        return json({ error: "artifact_path required for offline source" }, 400);
      }

      // Scope check
      const effectiveTenantId = targetTenantId || null;
      if (effectiveTenantId && !isPlatformAdmin && effectiveTenantId !== callerTenantId) {
        return json({ error: "Cannot add models for other tenants" }, 403);
      }

      // Map model_work_type to task_type for backwards compat
      const taskTypeMap: Record<string, string> = {
        fd: "detection", fr: "embedding", tracker: "tracking",
        expression: "expression", gender_age: "gender_age", race: "race",
        illumination: "illumination", mask: "mask",
      };

      const { data: model, error } = await sb.from("model_registry").insert({
        model_name,
        version: version || "1.0.0",
        category: "face",
        source_mode,
        model_work_type,
        task_type: taskTypeMap[model_work_type] || model_work_type,
        artifact_url: artifact_url || null,
        artifact_path: artifact_path || "",
        artifact_filename: artifact_filename || null,
        architecture: architecture || "",
        embedding_dim: embedding_dim || 512,
        training_dataset: training_dataset || "",
        description: description || "",
        metadata: metadata || {},
        config_json: {},
        validation_status: source_mode === "offline" ? "validated" : "pending",
        status: "available",
        created_by: caller.id,
        updated_by: caller.id,
        tenant_id: effectiveTenantId,
      }).select().single();

      if (error) return json({ error: error.message }, 500);

      // Validate online artifact accessibility
      if (source_mode === "online" && artifact_url) {
        try {
          const headRes = await fetch(artifact_url, { method: "HEAD" });
          if (headRes.ok) {
            await sb.from("model_registry")
              .update({ validation_status: "validated" })
              .eq("id", model.id);
          } else {
            await headRes.text();
            await sb.from("model_registry")
              .update({ validation_status: "unreachable" })
              .eq("id", model.id);
          }
        } catch {
          await sb.from("model_registry")
            .update({ validation_status: "unreachable" })
            .eq("id", model.id);
        }
      }

      await writeAuditLog("face_model_added", "model", model.id,
        null,
        { model_name, source_mode, model_work_type, version: version || "1.0.0" },
        effectiveTenantId || callerTenantId
      );

      return json({ ok: true, model });
    }

    // ==================== ADD LLM MODEL ====================
    if (action === "add_llm_model") {
      const {
        model_name, provider_type, model_code, base_url,
        api_key, description, config, tenant_id: targetTenantId,
        organization_id, default_model,
      } = body;

      if (!model_name) return json({ error: "model_name required" }, 400);
      if (!provider_type) return json({ error: "provider_type required" }, 400);

      const validProviders = ["ollama", "deepseek", "openai", "gemini", "kimi", "anthropic", "qwen"];
      if (!validProviders.includes(provider_type)) {
        return json({ error: `Invalid provider_type. Must be one of: ${validProviders.join(", ")}` }, 400);
      }

      const effectiveTenantId = targetTenantId || null;
      if (effectiveTenantId && !isPlatformAdmin && effectiveTenantId !== callerTenantId) {
        return json({ error: "Cannot add models for other tenants" }, 403);
      }

      const configJson: Record<string, any> = {
        base_url: base_url || "",
        model_code: model_code || model_name,
        organization_id: organization_id || "",
        is_default: default_model || false,
        ...(config || {}),
      };

      const { data: model, error } = await sb.from("model_registry").insert({
        model_name,
        version: "1.0.0",
        category: "llm",
        provider_type,
        source_mode: provider_type === "ollama" ? "local" : "api",
        task_type: "llm",
        description: description || "",
        config_json: configJson,
        metadata: {},
        metrics: {},
        architecture: provider_type,
        embedding_dim: 0,
        training_dataset: "",
        artifact_path: "",
        validation_status: "pending",
        status: "available",
        created_by: caller.id,
        updated_by: caller.id,
        tenant_id: effectiveTenantId,
      }).select().single();

      if (error) return json({ error: error.message }, 500);

      // Store API key encrypted
      if (api_key) {
        const encryptedKey = await encryptSecret(api_key);
        await sb.from("model_secrets").upsert({
          model_id: model.id,
          secret_name: "api_key",
          encrypted_value: encryptedKey,
        }, { onConflict: "model_id,secret_name" });
      }

      await writeAuditLog("llm_model_added", "model", model.id,
        null,
        { model_name, provider_type, has_api_key: !!api_key },
        effectiveTenantId || callerTenantId
      );

      return json({ ok: true, model: { ...model, api_key_masked: api_key ? maskSecret(api_key) : null } });
    }

    // ==================== UPDATE MODEL ====================
    if (action === "update_model") {
      const { model_id, updates, api_key } = body;
      if (!model_id) return json({ error: "model_id required" }, 400);

      const { data: existing } = await sb.from("model_registry").select("*").eq("id", model_id).single();
      if (!existing) return json({ error: "Model not found" }, 404);

      // Scope check
      if (!isPlatformAdmin) {
        if (existing.tenant_id && existing.tenant_id !== callerTenantId) {
          return json({ error: "Cannot edit models from other tenants" }, 403);
        }
        if (!existing.tenant_id && !isPlatformAdmin) {
          return json({ error: "Super Admin required to edit global models" }, 403);
        }
      }

      const allowedFields = [
        "model_name", "version", "description", "model_work_type",
        "architecture", "embedding_dim", "training_dataset",
        "status", "config_json", "metadata", "artifact_url",
        "artifact_path", "artifact_filename", "provider_type",
      ];

      const safeUpdates: Record<string, any> = { updated_by: caller.id };
      for (const [k, v] of Object.entries(updates || {})) {
        if (allowedFields.includes(k)) safeUpdates[k] = v;
      }

      const { error } = await sb.from("model_registry").update(safeUpdates).eq("id", model_id);
      if (error) return json({ error: error.message }, 500);

      // Update API key if provided
      if (api_key !== undefined) {
        if (api_key) {
          const encryptedKey = await encryptSecret(api_key);
          await sb.from("model_secrets").upsert({
            model_id,
            secret_name: "api_key",
            encrypted_value: encryptedKey,
          }, { onConflict: "model_id,secret_name" });
        } else {
          await sb.from("model_secrets").delete().eq("model_id", model_id).eq("secret_name", "api_key");
        }
      }

      await writeAuditLog("model_updated", "model", model_id,
        { model_name: existing.model_name, status: existing.status },
        safeUpdates,
        existing.tenant_id || callerTenantId
      );

      return json({ ok: true });
    }

    // ==================== REMOVE MODEL ====================
    if (action === "remove_model") {
      const { model_id } = body;
      if (!model_id) return json({ error: "model_id required" }, 400);

      const { data: existing } = await sb.from("model_registry").select("*").eq("id", model_id).single();
      if (!existing) return json({ error: "Model not found" }, 404);

      if (!isPlatformAdmin) {
        if (existing.tenant_id && existing.tenant_id !== callerTenantId) {
          return json({ error: "Cannot remove models from other tenants" }, 403);
        }
        if (!existing.tenant_id) {
          return json({ error: "Super Admin required to remove global models" }, 403);
        }
      }

      // Check if model is actively assigned
      const { data: assignments } = await sb.from("model_assignments")
        .select("id")
        .eq("model_id", model_id)
        .eq("active", true);

      if (assignments && assignments.length > 0) {
        return json({ error: "Cannot remove an actively assigned model. Deactivate it first." }, 400);
      }

      // Delete secrets and model
      await sb.from("model_secrets").delete().eq("model_id", model_id);
      const { error } = await sb.from("model_registry").delete().eq("id", model_id);
      if (error) return json({ error: error.message }, 500);

      await writeAuditLog("model_removed", "model", model_id,
        { model_name: existing.model_name, category: existing.category },
        null,
        existing.tenant_id || callerTenantId
      );

      return json({ ok: true });
    }

    // ==================== TEST LLM CONNECTION ====================
    if (action === "test_llm") {
      const { model_id } = body;
      if (!model_id) return json({ error: "model_id required" }, 400);

      const { data: model } = await sb.from("model_registry").select("*").eq("id", model_id).single();
      if (!model || model.category !== "llm") return json({ error: "LLM model not found" }, 404);

      const { data: secret } = await sb.from("model_secrets")
        .select("encrypted_value")
        .eq("model_id", model_id)
        .eq("secret_name", "api_key")
        .maybeSingle();

      const apiKey = secret?.encrypted_value ? await decryptSecret(secret.encrypted_value) : "";
      const config = model.config_json as any || {};
      const baseUrl = config.base_url || "";
      const modelCode = config.model_code || model.model_name;
      const provider = model.provider_type;

      try {
        let testResult: { ok: boolean; message: string; latency_ms: number } = {
          ok: false, message: "Unknown provider", latency_ms: 0,
        };
        const start = Date.now();

        if (provider === "ollama") {
          const url = `${baseUrl || "http://localhost:11434"}/api/tags`;
          const res = await fetch(url);
          const data = await res.json();
          testResult = {
            ok: res.ok,
            message: res.ok ? `Connected. ${(data.models || []).length} models available.` : "Connection failed",
            latency_ms: Date.now() - start,
          };
        } else if (provider === "openai") {
          const url = `${baseUrl || "https://api.openai.com"}/v1/models`;
          const res = await fetch(url, {
            headers: { Authorization: `Bearer ${apiKey}` },
          });
          const text = await res.text();
          testResult = {
            ok: res.ok,
            message: res.ok ? "Connected to OpenAI API" : `Error: ${text.substring(0, 200)}`,
            latency_ms: Date.now() - start,
          };
        } else if (provider === "deepseek") {
          const url = `${baseUrl || "https://api.deepseek.com"}/v1/models`;
          const res = await fetch(url, {
            headers: { Authorization: `Bearer ${apiKey}` },
          });
          const text = await res.text();
          testResult = {
            ok: res.ok,
            message: res.ok ? "Connected to DeepSeek API" : `Error: ${text.substring(0, 200)}`,
            latency_ms: Date.now() - start,
          };
        } else if (provider === "gemini") {
          const url = `https://generativelanguage.googleapis.com/v1/models?key=${apiKey}`;
          const res = await fetch(url);
          const text = await res.text();
          testResult = {
            ok: res.ok,
            message: res.ok ? "Connected to Gemini API" : `Error: ${text.substring(0, 200)}`,
            latency_ms: Date.now() - start,
          };
        } else if (provider === "anthropic") {
          const url = `${baseUrl || "https://api.anthropic.com"}/v1/messages`;
          const res = await fetch(url, {
            method: "POST",
            headers: {
              "x-api-key": apiKey,
              "anthropic-version": "2023-06-01",
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              model: modelCode || "claude-3-haiku-20240307",
              messages: [{ role: "user", content: "Hello" }],
              max_tokens: 1,
            }),
          });
          const text = await res.text();
          testResult = {
            ok: res.ok || res.status === 200,
            message: res.ok ? "Connected to Anthropic API" : `Error: ${text.substring(0, 200)}`,
            latency_ms: Date.now() - start,
          };
        } else if (provider === "kimi" || provider === "qwen") {
          // OpenAI-compatible APIs
          const defaultUrls: Record<string, string> = {
            kimi: "https://api.moonshot.cn",
            qwen: "https://dashscope.aliyuncs.com/compatible-mode",
          };
          const url = `${baseUrl || defaultUrls[provider]}/v1/models`;
          const res = await fetch(url, {
            headers: { Authorization: `Bearer ${apiKey}` },
          });
          const text = await res.text();
          testResult = {
            ok: res.ok,
            message: res.ok ? `Connected to ${provider} API` : `Error: ${text.substring(0, 200)}`,
            latency_ms: Date.now() - start,
          };
        }

        // Update validation status
        await sb.from("model_registry")
          .update({ validation_status: testResult.ok ? "validated" : "failed" })
          .eq("id", model_id);

        return json(testResult);
      } catch (err: any) {
        await sb.from("model_registry")
          .update({ validation_status: "failed" })
          .eq("id", model_id);
        return json({ ok: false, message: `Connection error: ${err.message}`, latency_ms: 0 });
      }
    }

    // ==================== ACTIVATE MODEL ====================
    if (action === "activate_model") {
      const { model_id, scope_type, scope_id } = body;
      if (!model_id) return json({ error: "model_id required" }, 400);

      const effectiveScope = scope_type || "global";
      const effectiveScopeId = scope_id || "";

      if (effectiveScope === "global" && !isPlatformAdmin) {
        return json({ error: "Super Admin required for global changes" }, 403);
      }
      if (effectiveScope === "tenant" && !isPlatformAdmin && (!isAdmin || effectiveScopeId !== callerTenantId)) {
        return json({ error: "Cannot manage model for other tenants" }, 403);
      }

      const { data: model } = await sb.from("model_registry").select("*").eq("id", model_id).single();
      if (!model) return json({ error: "Model not found" }, 404);
      if (model.status === "deprecated") return json({ error: "Cannot activate a deprecated model" }, 400);
      if (model.validation_status === "failed") return json({ error: "Cannot activate a model that failed validation" }, 400);

      // For LLM models, check that API key exists (except Ollama)
      if (model.category === "llm" && model.provider_type !== "ollama") {
        const { data: secret } = await sb.from("model_secrets")
          .select("id")
          .eq("model_id", model_id)
          .eq("secret_name", "api_key")
          .maybeSingle();
        if (!secret) return json({ error: "Cannot activate: API key not configured" }, 400);
      }

      // Determine task_type for assignment
      const taskType = model.category === "llm" ? "llm" : (model.task_type || "embedding");

      // Deactivate current assignment for same scope+task
      await sb.from("model_assignments")
        .update({ active: false })
        .eq("scope_type", effectiveScope)
        .eq("scope_id", effectiveScopeId)
        .eq("task_type", taskType)
        .eq("active", true);

      // Create new assignment
      const { error } = await sb.from("model_assignments").insert({
        scope_type: effectiveScope,
        scope_id: effectiveScopeId,
        task_type: taskType,
        model_id,
        active: true,
        assigned_by: caller.id,
        assigned_at: new Date().toISOString(),
      });

      if (error) return json({ error: error.message }, 500);

      await sb.from("model_registry").update({ status: "active" }).eq("id", model_id);

      // FR model embedding dimension warning
      let warning = null;
      if (model.model_work_type === "fr" && model.embedding_dim !== 512) {
        warning = `This model uses ${model.embedding_dim}d embeddings. Existing 512d embeddings will need re-generation.`;
      }

      await writeAuditLog("model_activated", "model", model_id,
        null,
        { model_name: model.model_name, scope: effectiveScope, scope_id: effectiveScopeId, task_type: taskType },
        effectiveScopeId || callerTenantId
      );

      return json({ ok: true, warning });
    }

    // ==================== DEACTIVATE MODEL ====================
    if (action === "deactivate_model") {
      const { model_id, scope_type, scope_id } = body;
      if (!model_id) return json({ error: "model_id required" }, 400);

      const effectiveScope = scope_type || "global";
      const effectiveScopeId = scope_id || "";

      if (effectiveScope === "global" && !isPlatformAdmin) {
        return json({ error: "Super Admin required" }, 403);
      }

      const { error } = await sb.from("model_assignments")
        .update({ active: false })
        .eq("model_id", model_id)
        .eq("scope_type", effectiveScope)
        .eq("scope_id", effectiveScopeId);

      if (error) return json({ error: error.message }, 500);

      await sb.from("model_registry").update({ status: "available" }).eq("id", model_id);

      await writeAuditLog("model_deactivated", "model", model_id,
        null,
        { scope: effectiveScope, scope_id: effectiveScopeId },
        effectiveScopeId || callerTenantId
      );

      return json({ ok: true });
    }

    // ==================== LIST MODELS ====================
    if (action === "list_models") {
      const { category, tenant_id: filterTenantId } = body;

      let query = sb.from("model_registry").select("*").order("created_at", { ascending: false });

      if (category) query = query.eq("category", category);

      // Scope filtering
      if (!isPlatformAdmin) {
        query = query.or(`tenant_id.is.null,tenant_id.eq.${callerTenantId}`);
      } else if (filterTenantId) {
        query = query.or(`tenant_id.is.null,tenant_id.eq.${filterTenantId}`);
      }

      const { data: models, error } = await query;
      if (error) return json({ error: error.message }, 500);

      // Get assignments
      const { data: assignments } = await sb.from("model_assignments").select("*").eq("active", true);

      // Get masked secrets info (just which models have keys)
      const { data: secretsInfo } = await sb.from("model_secrets")
        .select("model_id, secret_name");

      const secretsMap = new Map<string, string[]>();
      for (const s of secretsInfo || []) {
        const arr = secretsMap.get(s.model_id) || [];
        arr.push(s.secret_name);
        secretsMap.set(s.model_id, arr);
      }

      const enriched = (models || []).map(m => ({
        ...m,
        assignments: (assignments || []).filter(a => a.model_id === m.id),
        has_secrets: secretsMap.has(m.id),
        secret_names: secretsMap.get(m.id) || [],
      }));

      return json({ models: enriched, assignments: assignments || [] });
    }

    // ==================== GET TENANT PROFILE ====================
    if (action === "get_tenant_profile") {
      const { tenant_id: targetTenantId } = body;
      if (!targetTenantId) return json({ error: "tenant_id required" }, 400);

      if (!isPlatformAdmin && targetTenantId !== callerTenantId) {
        return json({ error: "Cannot view other tenant profiles" }, 403);
      }

      const { data: profile } = await sb.from("tenant_model_profile")
        .select("*")
        .eq("tenant_id", targetTenantId)
        .maybeSingle();

      if (!profile) {
        // Return default profile
        return json({
          profile: {
            tenant_id: targetTenantId,
            use_case: "other",
            environment_type: "indoor",
            camera_profile_json: {},
            assignment_mode: "llm_recommendation_with_manual_approval",
            notes: "",
          },
        });
      }

      return json({ profile });
    }

    // ==================== UPDATE TENANT PROFILE ====================
    if (action === "update_tenant_profile") {
      const { tenant_id: targetTenantId, use_case, environment_type, camera_profile_json, assignment_mode, notes } = body;
      if (!targetTenantId) return json({ error: "tenant_id required" }, 400);

      if (!isPlatformAdmin && targetTenantId !== callerTenantId) {
        return json({ error: "Cannot update other tenant profiles" }, 403);
      }

      const { data: existing } = await sb.from("tenant_model_profile")
        .select("*")
        .eq("tenant_id", targetTenantId)
        .maybeSingle();

      const profileData = {
        tenant_id: targetTenantId,
        use_case: use_case || "other",
        environment_type: environment_type || "indoor",
        camera_profile_json: camera_profile_json || {},
        assignment_mode: assignment_mode || "llm_recommendation_with_manual_approval",
        notes: notes || "",
        updated_by: caller.id,
      };

      if (existing) {
        const { error } = await sb.from("tenant_model_profile")
          .update(profileData)
          .eq("id", existing.id);
        if (error) return json({ error: error.message }, 500);
      } else {
        const { error } = await sb.from("tenant_model_profile")
          .insert({ ...profileData, created_by: caller.id });
        if (error) return json({ error: error.message }, 500);
      }

      await writeAuditLog("tenant_profile_updated", "tenant_model_profile", targetTenantId,
        existing || {},
        profileData,
        targetTenantId
      );

      return json({ ok: true });
    }

    // ==================== ANALYZE TENANT ====================
    if (action === "analyze_tenant") {
      const { tenant_id: targetTenantId } = body;
      if (!targetTenantId) return json({ error: "tenant_id required" }, 400);

      if (!isPlatformAdmin) {
        return json({ error: "Super Admin access required" }, 403);
      }

      const periodEnd = new Date();
      const periodStart = new Date(periodEnd.getTime() - 30 * 24 * 60 * 60 * 1000); // Last 30 days

      // Compute analytics metrics
      const { data: verificationLogs } = await sb.from("verification_logs")
        .select("*")
        .eq("tenant_id", targetTenantId)
        .gte("created_at", periodStart.toISOString())
        .lte("created_at", periodEnd.toISOString());

      const { data: persons } = await sb.from("persons")
        .select("id")
        .eq("tenant_id", targetTenantId);

      const { data: cameras } = await sb.from("cameras")
        .select("*")
        .eq("tenant_id", targetTenantId);

      const { data: enrollmentImages } = await sb.from("enrollment_images")
        .select("quality_score, source")
        .eq("tenant_id", targetTenantId);

      // Calculate metrics
      const totalMatches = (verificationLogs || []).filter(v => v.matched).length;
      const totalUnmatched = (verificationLogs || []).filter(v => !v.matched).length;
      const totalEvents = (verificationLogs || []).length;

      const confidenceScores = (verificationLogs || []).map(v => v.confidence).filter(c => c > 0);
      const avgConfidence = confidenceScores.length > 0
        ? confidenceScores.reduce((a, b) => a + b, 0) / confidenceScores.length
        : 0;

      const confidenceBuckets = {
        high: confidenceScores.filter(c => c >= 0.8).length,
        medium: confidenceScores.filter(c => c >= 0.6 && c < 0.8).length,
        low: confidenceScores.filter(c => c < 0.6).length,
      };

      const qualityScores = (enrollmentImages || []).map(e => e.quality_score).filter(q => q != null && q > 0);
      const avgQuality = qualityScores.length > 0
        ? qualityScores.reduce((a, b) => a + b, 0) / qualityScores.length
        : 0;

      const cameraTypes = (cameras || []).reduce((acc, c) => {
        acc[c.type] = (acc[c.type] || 0) + 1;
        return acc;
      }, {} as Record<string, number>);

      const enrollmentSources = (enrollmentImages || []).reduce((acc, e) => {
        acc[e.source] = (acc[e.source] || 0) + 1;
        return acc;
      }, {} as Record<string, number>);

      const metricsJson = {
        period_start: periodStart.toISOString(),
        period_end: periodEnd.toISOString(),
        enrollment: {
          person_count: (persons || []).length,
          image_count: (enrollmentImages || []).length,
          avg_quality_score: avgQuality,
          sources: enrollmentSources,
        },
        verification: {
          total_events: totalEvents,
          matched: totalMatches,
          unmatched: totalUnmatched,
          match_rate: totalEvents > 0 ? totalMatches / totalEvents : 0,
          avg_confidence: avgConfidence,
          confidence_distribution: confidenceBuckets,
        },
        cameras: {
          total: (cameras || []).length,
          types: cameraTypes,
          status_distribution: (cameras || []).reduce((acc, c) => {
            acc[c.status] = (acc[c.status] || 0) + 1;
            return acc;
          }, {} as Record<string, number>),
        },
        signals: {
          use_case_indicators: {
            high_quality_controlled: avgQuality > 0.7 && cameraTypes["WEBCAM"] > 0,
            surveillance_outdoor: cameraTypes["ONVIF"] > 0 || cameraTypes["RTSP"] > 0,
            low_light_conditions: avgConfidence < 0.6,
            high_volume: totalEvents > 1000,
          },
        },
      };

      // Insert snapshot
      const { data: snapshot, error: snapshotError } = await sb.from("tenant_model_analytics_snapshot")
        .insert({
          tenant_id: targetTenantId,
          snapshot_period_start: periodStart.toISOString(),
          snapshot_period_end: periodEnd.toISOString(),
          metrics_json: metricsJson,
        })
        .select()
        .single();

      if (snapshotError) return json({ error: snapshotError.message }, 500);

      await writeAuditLog("analytics_snapshot_generated", "tenant_model_analytics_snapshot", snapshot.id,
        null,
        { tenant_id: targetTenantId, event_count: totalEvents },
        targetTenantId
      );

      return json({ ok: true, snapshot });
    }

    // ==================== RECOMMEND MODELS ====================
    if (action === "recommend_models") {
      const { tenant_id: targetTenantId, snapshot_id } = body;
      if (!targetTenantId) return json({ error: "tenant_id required" }, 400);

      if (!isPlatformAdmin) {
        return json({ error: "Super Admin access required" }, 403);
      }

      const LOVABLE_API_KEY = Deno.env.get("LOVABLE_API_KEY");
      if (!LOVABLE_API_KEY) {
        return json({ error: "LOVABLE_API_KEY not configured. Cannot generate recommendations." }, 500);
      }

      // Get snapshot
      let snapshot;
      if (snapshot_id) {
        const { data: s } = await sb.from("tenant_model_analytics_snapshot")
          .select("*")
          .eq("id", snapshot_id)
          .single();
        snapshot = s;
      } else {
        const { data: s } = await sb.from("tenant_model_analytics_snapshot")
          .select("*")
          .eq("tenant_id", targetTenantId)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        snapshot = s;
      }

      if (!snapshot) {
        return json({ error: "No analytics snapshot found. Run analyze_tenant first." }, 400);
      }

      // Get tenant profile
      const { data: profile } = await sb.from("tenant_model_profile")
        .select("*")
        .eq("tenant_id", targetTenantId)
        .maybeSingle();

      // Get available candidate models
      const { data: candidateModels } = await sb.from("model_registry")
        .select("*")
        .eq("category", "face")
        .or(`tenant_id.is.null,tenant_id.eq.${targetTenantId}`)
        .eq("status", "available");

      const modelsByWorkType = (candidateModels || []).reduce((acc, m) => {
        const wt = m.model_work_type || "unknown";
        if (!acc[wt]) acc[wt] = [];
        acc[wt].push({
          id: m.id,
          name: m.model_name,
          work_type: m.model_work_type,
          embedding_dim: m.embedding_dim,
          architecture: m.architecture,
          specialization: m.specialization_json || {},
          description: m.description,
        });
        return acc;
      }, {} as Record<string, any[]>);

      // Build LLM prompt
      const systemPrompt = `You are a face recognition model selection expert. Analyze the tenant's operational profile and performance data to recommend the most appropriate models for each task type.

Your recommendations must be data-driven and based on:
1. Tenant use case and environment
2. Camera infrastructure and quality
3. Match performance metrics
4. Enrollment quality
5. Model specializations

Return structured recommendations with clear reasoning.`;

      const userPrompt = `Analyze this tenant and recommend optimal face recognition models:

TENANT PROFILE:
- Use Case: ${profile?.use_case || "unknown"}
- Environment: ${profile?.environment_type || "unknown"}
- Camera Profile: ${JSON.stringify(profile?.camera_profile_json || {})}

ANALYTICS SNAPSHOT (${snapshot.snapshot_period_start} to ${snapshot.snapshot_period_end}):
${JSON.stringify(snapshot.metrics_json, null, 2)}

AVAILABLE CANDIDATE MODELS:
${JSON.stringify(modelsByWorkType, null, 2)}

TASK:
Recommend the best model for each work type (fd, fr, tracker, expression, gender_age) based on the data.
Consider:
- Access control use cases need high accuracy in controlled conditions
- City surveillance needs robustness to low quality, outdoor, varying distances
- Indoor environments have better lighting control
- Outdoor requires weatherproofing and low-light tolerance
- High enrollment quality → can use more precise models
- Low match rates → may need more robust detection/recognition

For each recommendation, provide:
- model_id: the ID of the recommended model
- confidence: 0-1 score for recommendation strength
- reasoning: brief explanation of why this model fits
- signals: list of key data points that informed this choice
- warnings: any concerns or limitations

If no suitable model exists for a work type, omit it from recommendations.`;

      try {
        // Call Lovable AI Gateway with structured output
        const aiResponse = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${LOVABLE_API_KEY}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: "google/gemini-2.5-flash",
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: userPrompt },
            ],
            tools: [{
              type: "function",
              function: {
                name: "recommend_models",
                description: "Return model recommendations for each face recognition task type",
                parameters: {
                  type: "object",
                  properties: {
                    recommendations: {
                      type: "object",
                      properties: {
                        fd: {
                          type: "object",
                          properties: {
                            model_id: { type: "string" },
                            confidence: { type: "number" },
                            reasoning: { type: "string" },
                            signals: { type: "array", items: { type: "string" } },
                            warnings: { type: "array", items: { type: "string" } },
                          },
                        },
                        fr: {
                          type: "object",
                          properties: {
                            model_id: { type: "string" },
                            confidence: { type: "number" },
                            reasoning: { type: "string" },
                            signals: { type: "array", items: { type: "string" } },
                            warnings: { type: "array", items: { type: "string" } },
                          },
                        },
                        tracker: {
                          type: "object",
                          properties: {
                            model_id: { type: "string" },
                            confidence: { type: "number" },
                            reasoning: { type: "string" },
                            signals: { type: "array", items: { type: "string" } },
                            warnings: { type: "array", items: { type: "string" } },
                          },
                        },
                        expression: {
                          type: "object",
                          properties: {
                            model_id: { type: "string" },
                            confidence: { type: "number" },
                            reasoning: { type: "string" },
                            signals: { type: "array", items: { type: "string" } },
                            warnings: { type: "array", items: { type: "string" } },
                          },
                        },
                        gender_age: {
                          type: "object",
                          properties: {
                            model_id: { type: "string" },
                            confidence: { type: "number" },
                            reasoning: { type: "string" },
                            signals: { type: "array", items: { type: "string" } },
                            warnings: { type: "array", items: { type: "string" } },
                          },
                        },
                      },
                    },
                    summary: { type: "string" },
                    auto_assign_eligible: { type: "boolean" },
                    overall_confidence: { type: "number" },
                  },
                  required: ["recommendations", "summary", "auto_assign_eligible", "overall_confidence"],
                  additionalProperties: false,
                },
              },
            }],
            tool_choice: { type: "function", function: { name: "recommend_models" } },
          }),
        });

        if (!aiResponse.ok) {
          const errorText = await aiResponse.text();
          console.error("[recommend_models] AI Gateway error:", errorText);
          return json({ error: `AI Gateway error: ${aiResponse.status}` }, 502);
        }

        const aiData = await aiResponse.json();
        const toolCall = aiData.choices?.[0]?.message?.tool_calls?.[0];

        if (!toolCall || toolCall.function.name !== "recommend_models") {
          return json({ error: "Invalid AI response format" }, 502);
        }

        const recommendationData = JSON.parse(toolCall.function.arguments);

        // Store recommendation
        const { data: recommendation, error: recError } = await sb.from("tenant_model_recommendation")
          .insert({
            tenant_id: targetTenantId,
            analytics_snapshot_id: snapshot.id,
            llm_model_registry_id: null,
            recommendation_json: recommendationData.recommendations || {},
            confidence_score: recommendationData.overall_confidence || 0,
            summary: recommendationData.summary || "",
            status: "pending",
            auto_assign_eligible: recommendationData.auto_assign_eligible === true,
            created_by: caller.id,
          })
          .select()
          .single();

        if (recError) return json({ error: recError.message }, 500);

        await writeAuditLog("llm_recommendation_generated", "tenant_model_recommendation", recommendation.id,
          null,
          { tenant_id: targetTenantId, confidence: recommendationData.overall_confidence },
          targetTenantId
        );

        return json({ ok: true, recommendation });
      } catch (err: any) {
        console.error("[recommend_models] Error:", err);
        return json({ error: `Recommendation failed: ${err.message}` }, 500);
      }
    }

    // ==================== MANUAL ASSIGN TENANT MODEL ====================
    if (action === "manual_assign_tenant_model") {
      const { tenant_id: targetTenantId, model_work_type, model_id, override_reason, notes } = body;
      if (!targetTenantId) return json({ error: "tenant_id required" }, 400);
      if (!model_work_type) return json({ error: "model_work_type required" }, 400);
      if (!model_id) return json({ error: "model_id required" }, 400);

      if (!isPlatformAdmin) {
        return json({ error: "Super Admin access required" }, 403);
      }

      // Verify model exists
      const { data: model } = await sb.from("model_registry")
        .select("*")
        .eq("id", model_id)
        .single();

      if (!model) return json({ error: "Model not found" }, 404);
      if (model.model_work_type !== model_work_type) {
        return json({ error: `Model work type mismatch: expected ${model_work_type}, got ${model.model_work_type}` }, 400);
      }

      // Check existing assignment
      const { data: existingAssignment } = await sb.from("model_assignments")
        .select("*")
        .eq("scope_type", "tenant")
        .eq("scope_id", targetTenantId)
        .eq("task_type", model.task_type || "embedding")
        .eq("active", true)
        .maybeSingle();

      // Deactivate old assignment
      if (existingAssignment) {
        await sb.from("model_assignments")
          .update({ active: false })
          .eq("id", existingAssignment.id);
      }

      // Create new assignment
      const { error: assignError } = await sb.from("model_assignments").insert({
        scope_type: "tenant",
        scope_id: targetTenantId,
        task_type: model.task_type || "embedding",
        model_id,
        active: true,
        assigned_by: caller.id,
        assignment_source: "manual",
        override_flag: !!override_reason,
        override_reason: override_reason || null,
        notes: notes || null,
      });

      if (assignError) return json({ error: assignError.message }, 500);

      await writeAuditLog("manual_model_assigned", "model_assignments", model_id,
        existingAssignment ? { model_id: existingAssignment.model_id, source: existingAssignment.assignment_source } : null,
        { tenant_id: targetTenantId, model_id, model_work_type, override: !!override_reason },
        targetTenantId
      );

      return json({ ok: true });
    }

    // ==================== APPLY RECOMMENDATION ====================
    if (action === "apply_recommendation") {
      const { recommendation_id } = body;
      if (!recommendation_id) return json({ error: "recommendation_id required" }, 400);

      if (!isPlatformAdmin) {
        return json({ error: "Super Admin access required" }, 403);
      }

      const { data: recommendation } = await sb.from("tenant_model_recommendation")
        .select("*")
        .eq("id", recommendation_id)
        .single();

      if (!recommendation) return json({ error: "Recommendation not found" }, 404);

      const targetTenantId = recommendation.tenant_id;
      const recommendations = recommendation.recommendation_json as Record<string, any>;

      // Apply each recommended model
      const taskTypeMap: Record<string, string> = {
        fd: "detection", fr: "embedding", tracker: "tracking",
        expression: "expression", gender_age: "gender_age", race: "race",
      };

      const appliedCount = [];

      for (const [workType, rec] of Object.entries(recommendations)) {
        if (!rec || typeof rec !== "object" || !rec.model_id) continue;

        const taskType = taskTypeMap[workType] || workType;

        // Deactivate existing
        await sb.from("model_assignments")
          .update({ active: false })
          .eq("scope_type", "tenant")
          .eq("scope_id", targetTenantId)
          .eq("task_type", taskType)
          .eq("active", true);

        // Create new assignment
        const { error: assignError } = await sb.from("model_assignments").insert({
          scope_type: "tenant",
          scope_id: targetTenantId,
          task_type: taskType,
          model_id: rec.model_id,
          active: true,
          assigned_by: caller.id,
          assignment_source: "llm_recommended",
          llm_recommendation_id: recommendation_id,
          notes: rec.reasoning || null,
        });

        if (!assignError) appliedCount.push(workType);
      }

      // Update recommendation status
      await sb.from("tenant_model_recommendation")
        .update({ status: "applied" })
        .eq("id", recommendation_id);

      await writeAuditLog("recommendation_applied", "tenant_model_recommendation", recommendation_id,
        null,
        { tenant_id: targetTenantId, applied_count: appliedCount.length },
        targetTenantId
      );

      return json({ ok: true, applied_count: appliedCount.length, applied_work_types: appliedCount });
    }

    // ==================== REVERT TO GLOBAL ====================
    if (action === "revert_to_global") {
      const { tenant_id: targetTenantId, model_work_type } = body;
      if (!targetTenantId) return json({ error: "tenant_id required" }, 400);

      if (!isPlatformAdmin) {
        return json({ error: "Super Admin access required" }, 403);
      }

      const taskTypeMap: Record<string, string> = {
        fd: "detection", fr: "embedding", tracker: "tracking",
        expression: "expression", gender_age: "gender_age", race: "race",
      };

      if (model_work_type) {
        // Revert specific work type
        const taskType = taskTypeMap[model_work_type] || model_work_type;
        await sb.from("model_assignments")
          .update({ active: false })
          .eq("scope_type", "tenant")
          .eq("scope_id", targetTenantId)
          .eq("task_type", taskType)
          .eq("active", true);

        await writeAuditLog("reverted_to_global", "model_assignments", targetTenantId,
          { work_type: model_work_type },
          null,
          targetTenantId
        );
      } else {
        // Revert all tenant-specific assignments
        await sb.from("model_assignments")
          .update({ active: false })
          .eq("scope_type", "tenant")
          .eq("scope_id", targetTenantId)
          .eq("active", true);

        await writeAuditLog("reverted_all_to_global", "model_assignments", targetTenantId,
          { scope: "all" },
          null,
          targetTenantId
        );
      }

      return json({ ok: true });
    }

    // ==================== GET TENANT ASSIGNMENTS ====================
    if (action === "get_tenant_assignments") {
      const { tenant_id: targetTenantId } = body;
      if (!targetTenantId) return json({ error: "tenant_id required" }, 400);

      if (!isPlatformAdmin && targetTenantId !== callerTenantId) {
        return json({ error: "Cannot view other tenant assignments" }, 403);
      }

      // Get tenant-specific assignments
      const { data: tenantAssignments } = await sb.from("model_assignments")
        .select("*, model:model_registry(*)")
        .eq("scope_type", "tenant")
        .eq("scope_id", targetTenantId)
        .eq("active", true);

      // Get global fallback assignments
      const { data: globalAssignments } = await sb.from("model_assignments")
        .select("*, model:model_registry(*)")
        .eq("scope_type", "global")
        .eq("scope_id", "")
        .eq("active", true);

      // Get assignment history
      const { data: history } = await sb.from("model_assignments")
        .select("*, model:model_registry(model_name, model_work_type)")
        .eq("scope_type", "tenant")
        .eq("scope_id", targetTenantId)
        .order("assigned_at", { ascending: false })
        .limit(50);

      return json({
        tenant_assignments: tenantAssignments || [],
        global_assignments: globalAssignments || [],
        history: history || [],
      });
    }

    return json({ error: `Unknown action: ${action}` }, 400);
  } catch (err: any) {
    console.error("[model-management] Error:", err);
    return json({ error: err.message }, 500);
  }
});
