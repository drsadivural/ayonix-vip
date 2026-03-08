import { supabase } from "@/integrations/supabase/client";

async function invokeBilling(action: string, params: Record<string, unknown> = {}) {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) throw new Error("Not authenticated");

  const projectId = import.meta.env.VITE_SUPABASE_PROJECT_ID;
  const resp = await fetch(
    `https://${projectId}.supabase.co/functions/v1/billing-api`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.access_token}`,
        apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
      },
      body: JSON.stringify({ action, ...params }),
    }
  );
  const body = await resp.json();
  if (!resp.ok) throw new Error(body.error || body.message || "Request failed");
  return body;
}

export const listPlans = () => invokeBilling("list_plans");
export const getSubscription = (tenantId?: string) => invokeBilling("get_subscription", tenantId ? { tenant_id: tenantId } : {});
export const getUsage = (tenantId?: string) => invokeBilling("get_usage", tenantId ? { tenant_id: tenantId } : {});
export const startTrial = () => invokeBilling("start_trial");
export const changePlan = (planCode: string) => invokeBilling("change_plan", { plan_code: planCode });
export const cancelSubscription = () => invokeBilling("cancel_subscription");
export const checkEntitlement = (params: Record<string, unknown>) => invokeBilling("check_entitlement", params);
