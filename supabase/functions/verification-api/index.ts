import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function err(message: string, status = 400) {
  return json({ error: message }, status);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/verification-api/, "");
  const method = req.method;
  const sb = createClient(supabaseUrl, serviceKey);

  try {
    // ========================
    // POST /extract-embedding - Proxy to inference server for embedding extraction
    // ========================
    if (path === "/extract-embedding" && method === "POST") {
      const inferenceUrl = Deno.env.get("INFERENCE_SERVER_URL");
      if (!inferenceUrl) {
        return err("INFERENCE_SERVER_URL not configured. Set it in backend secrets.", 503);
      }

      const { image } = await req.json();
      if (!image) return err("image (base64 JPEG) required");

      const res = await fetch(`${inferenceUrl}/extract`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image }),
      });

      if (!res.ok) {
        const text = await res.text();
        return err(`Inference server error: ${text}`, 502);
      }

      const result = await res.json();
      return json(result);
    }

    // ========================
    // POST /register - Register embedding for a person
    // ========================
    if (path === "/register" && method === "POST") {
      const { tenant_id, person_id, embedding, model_version } = await req.json();
      if (!tenant_id || !person_id || !embedding) {
        return err("tenant_id, person_id, embedding required");
      }
      if (!Array.isArray(embedding) || embedding.length < 64) {
        return err("embedding must be a float array of at least 64 dimensions");
      }

      const { data, error } = await sb
        .from("face_embeddings")
        .insert({
          tenant_id,
          person_id,
          embedding,
          model_version: model_version || "arcface-v1.0",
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

      const { data, error } = await sb.rpc("verify_face", {
        p_tenant_id: tenant_id,
        p_person_id: person_id,
        p_embedding: embedding,
        p_threshold: threshold || 0.6,
      });
      if (error) return err(error.message, 500);

      const result = data?.[0] || { matched: false, confidence: 0, display_name: "" };

      // Log the verification attempt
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
      const { tenant_id, embedding, threshold, limit, camera_id, thumbnail_url } = await req.json();
      if (!tenant_id || !embedding) {
        return err("tenant_id, embedding required");
      }

      const { data, error } = await sb.rpc("identify_face", {
        p_tenant_id: tenant_id,
        p_embedding: embedding,
        p_threshold: threshold || 0.6,
        p_limit: limit || 5,
      });
      if (error) return err(error.message, 500);

      const matches = data || [];
      const topMatch = matches[0] || null;

      // Log the identification
      await sb.from("verification_logs").insert({
        tenant_id,
        camera_id: camera_id || null,
        person_id: topMatch?.person_id || null,
        mode: "identify",
        confidence: topMatch?.confidence || 0,
        matched: matches.length > 0,
        thumbnail_url: thumbnail_url || null,
        metadata: { match_count: matches.length },
      });

      return json({ matches, top_match: topMatch });
    }

    // ========================
    // GET /logs - Query verification logs
    // ========================
    if (path === "/logs" && method === "GET") {
      const tenant_id = url.searchParams.get("tenant_id");
      if (!tenant_id) return err("tenant_id required");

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
