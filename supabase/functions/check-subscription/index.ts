import Stripe from "https://esm.sh/stripe@18.5.0";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { secondStep } from "../_shared/mfa.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}

const logStep = (step: string, details?: unknown) => {
  console.log(`[CHECK-SUBSCRIPTION] ${step}${details ? ` - ${JSON.stringify(details)}` : ""}`);
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const stripeKey = Deno.env.get("STRIPE_SECRET_KEY");
    if (!stripeKey) throw new Error("STRIPE_SECRET_KEY not set");

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

    const authHeader = req.headers.get("Authorization");
    if (!authHeader) throw new Error("No authorization header");

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const adminClient = createClient(supabaseUrl, serviceKey);

    const token = authHeader.replace("Bearer ", "");
    const { data: userData, error: userError } = await userClient.auth.getUser(token);
    if (userError || !userData.user) throw new Error("Unauthorized");
    const second = await secondStep(authHeader);
    if (second) throw new Error(second.error);
    const user = userData.user;
    logStep("User authenticated", { email: user.email });

    // Get tenant
    const { data: profile } = await adminClient.from("profiles").select("tenant_id").eq("id", user.id).single();
    if (!profile?.tenant_id) return json({ subscribed: false, reason: "no_tenant" });
    const tenantId = profile.tenant_id;

    const stripe = new Stripe(stripeKey, { apiVersion: "2025-08-27.basil" });

    // Find Stripe customer
    const customers = await stripe.customers.list({ email: user.email!, limit: 1 });
    if (customers.data.length === 0) {
      logStep("No Stripe customer found");
      return json({ subscribed: false });
    }

    const customerId = customers.data[0].id;
    logStep("Stripe customer found", { customerId });

    // Check active subscriptions
    const subscriptions = await stripe.subscriptions.list({
      customer: customerId,
      status: "active",
      limit: 1,
    });

    // Also check trialing
    const trialingSubs = await stripe.subscriptions.list({
      customer: customerId,
      status: "trialing",
      limit: 1,
    });

    const allSubs = [...subscriptions.data, ...trialingSubs.data];

    if (allSubs.length === 0) {
      logStep("No active Stripe subscription");
      return json({ subscribed: false });
    }

    const sub = allSubs[0];
    const priceId = sub.items.data[0]?.price?.id;
    const productId = sub.items.data[0]?.price?.product;
    const subscriptionEnd = new Date(sub.current_period_end * 1000).toISOString();

    // Resolve internal plan code from provider map
    let planCode: string | null = null;
    if (priceId) {
      const { data: mapEntry } = await adminClient
        .from("billing_provider_plan_map")
        .select("internal_plan_code")
        .eq("provider", "stripe")
        .eq("provider_price_id", priceId)
        .eq("active", true)
        .single();
      planCode = mapEntry?.internal_plan_code || null;
    }

    logStep("Active subscription found", { subId: sub.id, priceId, planCode, subscriptionEnd });

    // Sync to our DB
    const { data: existingSub } = await adminClient
      .from("tenant_subscriptions")
      .select("id, status, provider_subscription_id")
      .eq("tenant_id", tenantId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (existingSub && planCode) {
      // Resolve internal plan id
      const { data: internalPlan } = await adminClient
        .from("billing_plans")
        .select("id")
        .eq("code", planCode)
        .single();

      if (internalPlan) {
        await adminClient.from("tenant_subscriptions").update({
          payment_provider: "stripe",
          provider_customer_id: customerId,
          provider_subscription_id: sub.id,
          provider_price_id: priceId,
          status: sub.status === "active" ? "active" : sub.status,
          billing_plan_id: internalPlan.id,
          current_period_start: new Date(sub.current_period_start * 1000).toISOString(),
          current_period_end: subscriptionEnd,
          cancel_at_period_end: sub.cancel_at_period_end || false,
        }).eq("id", existingSub.id);

        // Also update tenant plan
        await adminClient.from("tenants").update({ plan: planCode }).eq("id", tenantId);
      }
    }

    return json({
      subscribed: true,
      plan_code: planCode,
      product_id: productId,
      price_id: priceId,
      subscription_end: subscriptionEnd,
      subscription_id: sub.id,
      status: sub.status,
      cancel_at_period_end: sub.cancel_at_period_end,
    });
  } catch (err) {
    logStep("ERROR", { message: (err as Error).message });
    return json({ error: (err as Error).message }, 500);
  }
});
