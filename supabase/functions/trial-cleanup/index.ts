import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { timingSafeEqual } from "../_shared/timing-safe-equal.ts";
import { secondStep } from "../_shared/mfa.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const authHeader = req.headers.get("Authorization");
    const body = await req.json().catch(() => ({}));
    const action = body.action || "mark_expired";

    if (action === "mark_expired") {
      // Called by trial user on page unload - mark their tenant as expired
      if (!authHeader) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const anonClient = createClient(supabaseUrl, Deno.env.get("SUPABASE_ANON_KEY")!, {
        auth: { autoRefreshToken: false, persistSession: false },
      });
      const token = authHeader.replace("Bearer ", "");
      const { data: { user } } = await anonClient.auth.getUser(token);

      if (!user) {
        return new Response(JSON.stringify({ error: "Invalid token" }), {
          status: 401,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const second = await secondStep(authHeader);
      if (second) {
        return new Response(JSON.stringify({ error: second.error, code: second.code }), {
          status: second.status,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const { data: profile } = await admin
        .from("profiles")
        .select("tenant_id")
        .eq("id", user.id)
        .single();

      if (profile?.tenant_id) {
        // Check if tenant is actually a trial tenant
        const { data: tenant } = await admin
          .from("tenants")
          .select("is_trial")
          .eq("id", profile.tenant_id)
          .single();

        if (tenant?.is_trial) {
          await admin
            .from("tenants")
            .update({ status: "expired" })
            .eq("id", profile.tenant_id);
        }
      }

      return new Response(JSON.stringify({ ok: true }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (action === "purge_expired") {
      // Called by cron (with the service key) or a super admin - delete trial
      // data older than 30 days. Nobody else: it deletes whole companies.
      const token = (authHeader ?? "").replace(/^Bearer\s+/i, "");
      let allowed = token !== "" && (await timingSafeEqual(token, serviceRoleKey));
      if (!allowed && token) {
        const { data: { user } } = await admin.auth.getUser(token);
        if (user && !(await secondStep(authHeader))) {
          const { data: p } = await admin.from("profiles").select("is_platform_admin").eq("id", user.id).maybeSingle();
          allowed = p?.is_platform_admin === true;
        }
      }
      if (!allowed) {
        return new Response(JSON.stringify({ error: "Forbidden" }), {
          status: 403,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

      const { data: expiredTenants } = await admin
        .from("tenants")
        .select("id")
        .eq("is_trial", true)
        .lt("trial_expires_at", cutoff);

      if (!expiredTenants?.length) {
        return new Response(JSON.stringify({ purged: 0 }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // A company under a legal hold is left whole.
      const { data: holds } = await admin.from("legal_holds").select("tenant_id")
        .in("tenant_id", expiredTenants.map((t: { id: string }) => t.id)).is("released_at", null);
      const held = new Set((holds ?? []).map((h: { tenant_id: string }) => h.tenant_id));
      const tenantIds = expiredTenants.map((t: { id: string }) => t.id).filter((id: string) => !held.has(id));

      for (const tid of tenantIds) {
        // Delete in order: embeddings, images, persons, cameras, events, verification_logs
        await admin.from("face_embeddings").delete().eq("tenant_id", tid);   // and the faces they learned (cascade)
        await admin.from("recognition_settings").delete().eq("tenant_id", tid);
        await admin.from("enrollment_images").delete().eq("tenant_id", tid);
        await admin.from("verification_logs").delete().eq("tenant_id", tid);
        await admin.from("event_logs").delete().eq("tenant_id", tid);
        await admin.from("cameras").delete().eq("tenant_id", tid);
        await admin.from("persons").delete().eq("tenant_id", tid);

        // Delete profiles and user accounts
        const { data: profiles } = await admin
          .from("profiles")
          .select("id")
          .eq("tenant_id", tid);

        if (profiles) {
          for (const p of profiles) {
            await admin.from("user_roles").delete().eq("user_id", p.id);
            await admin.from("profiles").delete().eq("id", p.id);
            await admin.auth.admin.deleteUser(p.id);
          }
        }

        await admin.from("tenants").delete().eq("id", tid);
      }

      return new Response(JSON.stringify({ purged: tenantIds.length }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    return new Response(JSON.stringify({ error: "Unknown action" }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err: any) {
    console.error("trial-cleanup error:", err);
    return new Response(
      JSON.stringify({ error: err.message || "Internal error" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
