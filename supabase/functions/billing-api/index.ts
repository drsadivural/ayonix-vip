import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;

    const authHeader = req.headers.get("Authorization") || "";
    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const adminClient = createClient(supabaseUrl, serviceKey);

    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const { action, ...params } = await req.json();

    // Helper to get user profile
    async function getProfile() {
      const { data } = await adminClient.from("profiles").select("*").eq("id", user!.id).single();
      return data;
    }

    async function getTenantId() {
      const p = await getProfile();
      return p?.tenant_id;
    }

    async function isAdmin() {
      const p = await getProfile();
      if (p?.is_platform_admin) return true;
      const { data: role } = await adminClient.from("user_roles").select("role").eq("user_id", user!.id).single();
      return role?.role === "admin";
    }

    // ========== ACTIONS ==========

    if (action === "list_plans") {
      const { data } = await adminClient.from("billing_plans").select("*").eq("active", true).order("display_order");
      return new Response(JSON.stringify({ plans: data || [] }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    if (action === "get_subscription") {
      const tenantId = params.tenant_id || await getTenantId();
      if (!tenantId) return new Response(JSON.stringify({ error: "No tenant" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });

      const { data: sub } = await adminClient
        .from("tenant_subscriptions")
        .select("*, billing_plans(*)")
        .eq("tenant_id", tenantId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      return new Response(JSON.stringify({ subscription: sub }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    if (action === "get_usage") {
      const tenantId = params.tenant_id || await getTenantId();
      if (!tenantId) return new Response(JSON.stringify({ error: "No tenant" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });

      // Camera count
      const { count: cameraCount } = await adminClient.from("cameras").select("*", { count: "exact", head: true }).eq("tenant_id", tenantId);

      // Identity count
      const { count: identityCount } = await adminClient.from("persons").select("*", { count: "exact", head: true }).eq("tenant_id", tenantId);

      // Daily events
      const todayStart = new Date();
      todayStart.setUTCHours(0, 0, 0, 0);
      const { count: dailyEvents } = await adminClient
        .from("event_logs")
        .select("*", { count: "exact", head: true })
        .eq("tenant_id", tenantId)
        .gte("created_at", todayStart.toISOString());

      // Tools enabled
      const { count: toolsEnabled } = await adminClient
        .from("tool_configurations")
        .select("*", { count: "exact", head: true })
        .eq("tenant_id", tenantId)
        .eq("enabled", true);

      // Storage - approximate from enrollment images count * avg size
      const { count: imageCount } = await adminClient
        .from("enrollment_images")
        .select("*", { count: "exact", head: true })
        .eq("tenant_id", tenantId);
      const storageMb = Math.round((imageCount || 0) * 0.2); // ~200KB per image

      return new Response(JSON.stringify({
        usage: {
          cameras: cameraCount || 0,
          identities: identityCount || 0,
          daily_events: dailyEvents || 0,
          storage_mb: storageMb,
          tools_enabled: toolsEnabled || 0,
        }
      }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    if (action === "start_trial") {
      const admin = await isAdmin();
      if (!admin) return new Response(JSON.stringify({ error: "forbidden" }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });

      const tenantId = await getTenantId();
      if (!tenantId) return new Response(JSON.stringify({ error: "No tenant" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });

      // Check no existing sub
      const { data: existing } = await adminClient
        .from("tenant_subscriptions")
        .select("id, status")
        .eq("tenant_id", tenantId)
        .in("status", ["active", "trialing"])
        .limit(1);

      if (existing && existing.length > 0) {
        return new Response(JSON.stringify({ error: "Active subscription already exists" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }

      // Get trial plan
      const { data: trialPlan } = await adminClient.from("billing_plans").select("*").eq("code", "trial").single();
      if (!trialPlan) return new Response(JSON.stringify({ error: "Trial plan not found" }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });

      const now = new Date();
      const trialEnd = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000);

      const { data: sub, error } = await adminClient.from("tenant_subscriptions").insert({
        tenant_id: tenantId,
        billing_plan_id: trialPlan.id,
        status: "trialing",
        trial_start_at: now.toISOString(),
        trial_end_at: trialEnd.toISOString(),
        current_period_start: now.toISOString(),
        current_period_end: trialEnd.toISOString(),
        created_by: user!.id,
        updated_by: user!.id,
      }).select("*").single();

      if (error) return new Response(JSON.stringify({ error: error.message }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });

      // Log event
      await adminClient.from("billing_event_logs").insert({
        tenant_id: tenantId,
        subscription_id: sub.id,
        event_type: "trial_started",
        new_plan_code: "trial",
        new_status: "trialing",
        created_by: user!.id,
      });

      // Update tenant plan
      await adminClient.from("tenants").update({ plan: "trial" }).eq("id", tenantId);

      return new Response(JSON.stringify({ subscription: sub }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    if (action === "change_plan") {
      const admin = await isAdmin();
      if (!admin) return new Response(JSON.stringify({ error: "forbidden" }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });

      const tenantId = await getTenantId();
      if (!tenantId) return new Response(JSON.stringify({ error: "No tenant" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });

      const newPlanCode = params.plan_code;
      if (!newPlanCode) return new Response(JSON.stringify({ error: "plan_code required" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });

      const { data: newPlan } = await adminClient.from("billing_plans").select("*").eq("code", newPlanCode).single();
      if (!newPlan) return new Response(JSON.stringify({ error: "Plan not found" }), { status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" } });

      // Get current sub
      const { data: currentSub } = await adminClient
        .from("tenant_subscriptions")
        .select("*, billing_plans(code)")
        .eq("tenant_id", tenantId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      const oldPlanCode = (currentSub?.billing_plans as any)?.code || null;

      // Check usage limits for downgrade
      const { data: usageResp } = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/billing-api`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: authHeader, apikey: anonKey },
        body: JSON.stringify({ action: "get_usage", tenant_id: tenantId }),
      }).then(r => r.json()).catch(() => ({ data: null })) as any;

      // Basic downgrade check
      if (newPlan.camera_limit !== null && usageResp?.usage?.cameras > newPlan.camera_limit) {
        return new Response(JSON.stringify({ error: "downgrade_blocked", message: "Current camera usage exceeds new plan limit. Remove cameras first." }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }
      if (newPlan.identity_limit !== null && usageResp?.usage?.identities > newPlan.identity_limit) {
        return new Response(JSON.stringify({ error: "downgrade_blocked", message: "Current identity count exceeds new plan limit." }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }

      const now = new Date();
      const periodEnd = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

      if (currentSub) {
        // Update existing
        await adminClient.from("tenant_subscriptions").update({
          billing_plan_id: newPlan.id,
          status: "active",
          current_period_start: now.toISOString(),
          current_period_end: periodEnd.toISOString(),
          trial_end_at: null,
          cancelled_at: null,
          cancel_at_period_end: false,
          updated_by: user!.id,
        }).eq("id", currentSub.id);

        await adminClient.from("billing_event_logs").insert({
          tenant_id: tenantId,
          subscription_id: currentSub.id,
          event_type: "plan_changed",
          old_plan_code: oldPlanCode,
          new_plan_code: newPlanCode,
          old_status: currentSub.status,
          new_status: "active",
          created_by: user!.id,
        });
      } else {
        // Create new
        const { data: sub } = await adminClient.from("tenant_subscriptions").insert({
          tenant_id: tenantId,
          billing_plan_id: newPlan.id,
          status: "active",
          current_period_start: now.toISOString(),
          current_period_end: periodEnd.toISOString(),
          created_by: user!.id,
          updated_by: user!.id,
        }).select("*").single();

        if (sub) {
          await adminClient.from("billing_event_logs").insert({
            tenant_id: tenantId,
            subscription_id: sub.id,
            event_type: "plan_changed",
            new_plan_code: newPlanCode,
            new_status: "active",
            created_by: user!.id,
          });
        }
      }

      // Update tenant plan field
      await adminClient.from("tenants").update({ plan: newPlanCode }).eq("id", tenantId);

      return new Response(JSON.stringify({ success: true }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    if (action === "cancel_subscription") {
      const admin = await isAdmin();
      if (!admin) return new Response(JSON.stringify({ error: "forbidden" }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });

      const tenantId = await getTenantId();
      if (!tenantId) return new Response(JSON.stringify({ error: "No tenant" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });

      const { data: currentSub } = await adminClient
        .from("tenant_subscriptions")
        .select("*, billing_plans(code)")
        .eq("tenant_id", tenantId)
        .in("status", ["active", "trialing"])
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (!currentSub) {
        return new Response(JSON.stringify({ error: "No active subscription" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }

      await adminClient.from("tenant_subscriptions").update({
        status: "cancelled",
        cancelled_at: new Date().toISOString(),
        updated_by: user!.id,
      }).eq("id", currentSub.id);

      await adminClient.from("billing_event_logs").insert({
        tenant_id: tenantId,
        subscription_id: currentSub.id,
        event_type: "subscription_cancelled",
        old_plan_code: (currentSub.billing_plans as any)?.code,
        old_status: currentSub.status,
        new_status: "cancelled",
        created_by: user!.id,
      });

      return new Response(JSON.stringify({ success: true }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    if (action === "check_entitlement") {
      const tenantId = params.tenant_id || await getTenantId();
      if (!tenantId) return new Response(JSON.stringify({ error: "No tenant" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });

      // Get current sub with plan
      const { data: sub } = await adminClient
        .from("tenant_subscriptions")
        .select("*, billing_plans(*)")
        .eq("tenant_id", tenantId)
        .in("status", ["active", "trialing"])
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (!sub) {
        return new Response(JSON.stringify({ entitled: false, reason: "no_subscription" }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }

      const plan = sub.billing_plans as any;

      // Check trial expiry
      if (sub.status === "trialing" && sub.trial_end_at) {
        if (new Date(sub.trial_end_at) < new Date()) {
          // Auto-expire trial
          await adminClient.from("tenant_subscriptions").update({ status: "expired" }).eq("id", sub.id);
          return new Response(JSON.stringify({ entitled: false, reason: "trial_expired" }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
      }

      const feature = params.feature;
      if (feature && plan.features) {
        const allowed = plan.features[feature] === true;
        return new Response(JSON.stringify({ entitled: allowed, plan_code: plan.code, feature }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }

      const resource = params.resource;
      const currentCount = params.current_count || 0;
      if (resource) {
        const limitMap: Record<string, string> = {
          cameras: "camera_limit",
          identities: "identity_limit",
          daily_events: "daily_event_limit",
          storage_mb: "storage_limit_mb",
          tools: "tools_limit",
        };
        const limitCol = limitMap[resource];
        if (limitCol) {
          const limit = plan[limitCol];
          if (limit === null) {
            // unlimited
            return new Response(JSON.stringify({ entitled: true, unlimited: true, plan_code: plan.code }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
          }
          return new Response(JSON.stringify({ entitled: currentCount < limit, limit, current: currentCount, plan_code: plan.code }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
      }

      return new Response(JSON.stringify({ entitled: true, plan_code: plan.code, plan }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    return new Response(JSON.stringify({ error: "Unknown action" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
});
