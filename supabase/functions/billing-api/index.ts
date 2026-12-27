import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { secondStep } from "../_shared/mfa.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function jsonResp(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}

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
    if (!user) return jsonResp({ error: "Unauthorized" }, 401);
    const second = await secondStep(authHeader);
    if (second) return jsonResp({ error: second.error, code: second.code }, second.status);

    const { action, ...params } = await req.json();

    // Helpers
    async function getProfile() {
      const { data } = await adminClient.from("profiles").select("*").eq("id", user!.id).single();
      return data;
    }

    async function getTenantId() {
      return (await getProfile())?.tenant_id;
    }

    async function isAdmin() {
      const p = await getProfile();
      if (p?.is_platform_admin) return true;
      const { data: role } = await adminClient.from("user_roles").select("role").eq("user_id", user!.id).single();
      return role?.role === "admin";
    }

    async function writeAuditLog(eventType: string, details: Record<string, unknown>) {
      const p = await getProfile();
      await adminClient.from("admin_audit_logs").insert({
        actor_id: user!.id,
        actor_email: p?.email || user!.email || "",
        actor_role: p?.is_platform_admin ? "super_admin" : "admin",
        action: eventType,
        entity_type: "billing",
        entity_id: details.subscription_id as string || "",
        tenant_context: details.tenant_id as string || "",
        new_value: details,
      });
    }

    // ========== ACTIONS ==========

    if (action === "list_plans") {
      const { data } = await adminClient.from("billing_plans").select("*").eq("active", true).order("display_order");
      return jsonResp({ plans: data || [] });
    }

    if (action === "get_subscription") {
      const callerTenantId = await getTenantId();
      const tenantId = params.tenant_id || callerTenantId;
      if (!tenantId) return jsonResp({ error: "No tenant" }, 400);
      if (tenantId !== callerTenantId && !(await getProfile())?.is_platform_admin) {
        return jsonResp({ error: "Forbidden: cannot access other tenant's data" }, 403);
      }

      const { data: sub } = await adminClient
        .from("tenant_subscriptions")
        .select("*, billing_plans(*)")
        .eq("tenant_id", tenantId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      return jsonResp({ subscription: sub });
    }

    if (action === "get_usage") {
      const callerTenantId = await getTenantId();
      const tenantId = params.tenant_id || callerTenantId;
      if (!tenantId) return jsonResp({ error: "No tenant" }, 400);
      if (tenantId !== callerTenantId && !(await getProfile())?.is_platform_admin) {
        return jsonResp({ error: "Forbidden: cannot access other tenant's data" }, 403);
      }

      const { count: cameraCount } = await adminClient.from("cameras").select("*", { count: "exact", head: true }).eq("tenant_id", tenantId);
      const { count: identityCount } = await adminClient.from("persons").select("*", { count: "exact", head: true }).eq("tenant_id", tenantId);

      const todayStart = new Date();
      todayStart.setUTCHours(0, 0, 0, 0);
      const { count: dailyEvents } = await adminClient
        .from("event_logs")
        .select("*", { count: "exact", head: true })
        .eq("tenant_id", tenantId)
        .gte("created_at", todayStart.toISOString());

      const { count: toolsEnabled } = await adminClient
        .from("tool_configurations")
        .select("*", { count: "exact", head: true })
        .eq("tenant_id", tenantId)
        .eq("enabled", true);

      const { count: imageCount } = await adminClient
        .from("enrollment_images")
        .select("*", { count: "exact", head: true })
        .eq("tenant_id", tenantId);
      const storageMb = Math.round((imageCount || 0) * 0.2);

      return jsonResp({
        usage: {
          cameras: cameraCount || 0,
          identities: identityCount || 0,
          daily_events: dailyEvents || 0,
          storage_mb: storageMb,
          tools_enabled: toolsEnabled || 0,
        }
      });
    }

    if (action === "start_trial") {
      const admin = await isAdmin();
      if (!admin) return jsonResp({ error: "forbidden" }, 403);

      const tenantId = await getTenantId();
      if (!tenantId) return jsonResp({ error: "No tenant" }, 400);

      const { data: existing } = await adminClient
        .from("tenant_subscriptions")
        .select("id, status")
        .eq("tenant_id", tenantId)
        .limit(1);

      if (existing && existing.length > 0) {
        return jsonResp({ error: "A subscription already exists for this tenant. Cannot start a new trial." }, 400);
      }

      const { data: trialPlan } = await adminClient.from("billing_plans").select("*").eq("code", "trial").single();
      if (!trialPlan) return jsonResp({ error: "Trial plan not found" }, 500);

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

      if (error) return jsonResp({ error: error.message }, 500);

      await adminClient.from("billing_event_logs").insert({
        tenant_id: tenantId,
        subscription_id: sub.id,
        event_type: "trial_started",
        new_plan_code: "trial",
        new_status: "trialing",
        created_by: user!.id,
      });

      await adminClient.from("tenants").update({ plan: "trial" }).eq("id", tenantId);

      await writeAuditLog("trial_started", { tenant_id: tenantId, subscription_id: sub.id, plan: "trial" });

      return jsonResp({ subscription: sub });
    }

    if (action === "change_plan") {
      const admin = await isAdmin();
      if (!admin) return jsonResp({ error: "forbidden" }, 403);

      const tenantId = await getTenantId();
      if (!tenantId) return jsonResp({ error: "No tenant" }, 400);

      const newPlanCode = params.plan_code;
      if (!newPlanCode) return jsonResp({ error: "plan_code required" }, 400);

      const { data: newPlan } = await adminClient.from("billing_plans").select("*").eq("code", newPlanCode).single();
      if (!newPlan) return jsonResp({ error: "Plan not found" }, 404);

      // Get current sub
      const { data: currentSub } = await adminClient
        .from("tenant_subscriptions")
        .select("*, billing_plans(code)")
        .eq("tenant_id", tenantId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      const oldPlanCode = (currentSub?.billing_plans as any)?.code || null;

      // Only block downgrades (new limit < current limit) when usage exceeds new limit
      const currentPlanData = currentSub?.billing_plans as any;
      const isDowngrade = (field: string) => {
        const currentLimit = currentPlanData?.[field];
        const newLimit = newPlan[field];
        if (newLimit === null) return false; // new plan unlimited
        if (currentLimit === null) return true; // going from unlimited to limited
        return newLimit < currentLimit;
      };

      if (isDowngrade("camera_limit")) {
        const { count: cameraCount } = await adminClient.from("cameras").select("*", { count: "exact", head: true }).eq("tenant_id", tenantId);
        if (newPlan.camera_limit !== null && (cameraCount || 0) > newPlan.camera_limit) {
          return jsonResp({ error: "downgrade_blocked", message: `Current camera count (${cameraCount}) exceeds new plan limit (${newPlan.camera_limit}). Remove cameras first.` }, 400);
        }
      }
      if (isDowngrade("identity_limit")) {
        const { count: identityCount } = await adminClient.from("persons").select("*", { count: "exact", head: true }).eq("tenant_id", tenantId);
        if (newPlan.identity_limit !== null && (identityCount || 0) > newPlan.identity_limit) {
          return jsonResp({ error: "downgrade_blocked", message: `Current identity count (${identityCount}) exceeds new plan limit (${newPlan.identity_limit}). Remove identities first.` }, 400);
        }
      }
      if (isDowngrade("tools_limit")) {
        const { count: toolsCount } = await adminClient.from("tool_configurations").select("*", { count: "exact", head: true }).eq("tenant_id", tenantId).eq("enabled", true);
        if (newPlan.tools_limit !== null && (toolsCount || 0) > newPlan.tools_limit) {
          return jsonResp({ error: "downgrade_blocked", message: `Current enabled tools (${toolsCount}) exceeds new plan limit (${newPlan.tools_limit}). Disable tools first.` }, 400);
        }
      }

      const now = new Date();
      const periodEnd = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

      if (currentSub) {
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

        await writeAuditLog("plan_changed", {
          tenant_id: tenantId, subscription_id: currentSub.id,
          old_plan: oldPlanCode, new_plan: newPlanCode,
        });
      } else {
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

          await writeAuditLog("plan_changed", {
            tenant_id: tenantId, subscription_id: sub.id,
            old_plan: null, new_plan: newPlanCode,
          });
        }
      }

      await adminClient.from("tenants").update({ plan: newPlanCode }).eq("id", tenantId);

      return jsonResp({ success: true });
    }

    if (action === "cancel_subscription") {
      const admin = await isAdmin();
      if (!admin) return jsonResp({ error: "forbidden" }, 403);

      const tenantId = await getTenantId();
      if (!tenantId) return jsonResp({ error: "No tenant" }, 400);

      const { data: currentSub } = await adminClient
        .from("tenant_subscriptions")
        .select("*, billing_plans(code)")
        .eq("tenant_id", tenantId)
        .in("status", ["active", "trialing"])
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (!currentSub) return jsonResp({ error: "No active subscription" }, 400);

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

      await writeAuditLog("subscription_cancelled", {
        tenant_id: tenantId, subscription_id: currentSub.id,
        plan: (currentSub.billing_plans as any)?.code,
      });

      return jsonResp({ success: true });
    }

    if (action === "check_entitlement") {
      const callerTenantId = await getTenantId();
      const tenantId = params.tenant_id || callerTenantId;
      if (!tenantId) return jsonResp({ error: "No tenant" }, 400);
      if (tenantId !== callerTenantId && !(await getProfile())?.is_platform_admin) {
        return jsonResp({ error: "Forbidden: cannot access other tenant's data" }, 403);
      }

      const { data: sub } = await adminClient
        .from("tenant_subscriptions")
        .select("*, billing_plans(*)")
        .eq("tenant_id", tenantId)
        .in("status", ["active", "trialing"])
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (!sub) return jsonResp({ entitled: false, reason: "no_subscription" });

      const plan = sub.billing_plans as any;

      // Auto-expire trial
      if (sub.status === "trialing" && sub.trial_end_at) {
        if (new Date(sub.trial_end_at) < new Date()) {
          await adminClient.from("tenant_subscriptions").update({ status: "expired" }).eq("id", sub.id);
          await adminClient.from("billing_event_logs").insert({
            tenant_id: tenantId, subscription_id: sub.id,
            event_type: "trial_expired", old_status: "trialing", new_status: "expired",
          });
          return jsonResp({ entitled: false, reason: "trial_expired" });
        }
      }

      // Feature check
      const feature = params.feature;
      if (feature && plan.features) {
        const allowed = plan.features[feature] === true;
        return jsonResp({ entitled: allowed, plan_code: plan.code, feature });
      }

      // Resource check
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
            return jsonResp({ entitled: true, unlimited: true, plan_code: plan.code });
          }
          return jsonResp({ entitled: currentCount < limit, limit, current: currentCount, plan_code: plan.code });
        }
      }

      return jsonResp({ entitled: true, plan_code: plan.code, plan });
    }

    return jsonResp({ error: "Unknown action" }, 400);
  } catch (err) {
    return jsonResp({ error: err.message }, 500);
  }
});
