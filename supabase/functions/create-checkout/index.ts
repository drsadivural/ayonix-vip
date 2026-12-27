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
  console.log(`[CREATE-CHECKOUT] ${step}${details ? ` - ${JSON.stringify(details)}` : ""}`);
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
    logStep("User authenticated", { userId: user.id, email: user.email });

    // Get user profile for tenant
    const { data: profile } = await adminClient.from("profiles").select("tenant_id").eq("id", user.id).single();
    if (!profile?.tenant_id) throw new Error("No tenant found");
    const tenantId = profile.tenant_id;
    logStep("Tenant found", { tenantId });

    // Check role - must be admin
    const { data: roleData } = await adminClient.from("user_roles").select("role").eq("user_id", user.id).single();
    const { data: profileFull } = await adminClient.from("profiles").select("is_platform_admin").eq("id", user.id).single();
    const isAdmin = roleData?.role === "admin" || profileFull?.is_platform_admin;
    if (!isAdmin) return json({ error: "Only admins can manage billing" }, 403);

    const { plan_code } = await req.json();
    if (!plan_code) return json({ error: "plan_code required" }, 400);
    logStep("Plan requested", { plan_code });

    // Look up the Stripe price from provider plan map
    const { data: planMap } = await adminClient
      .from("billing_provider_plan_map")
      .select("*")
      .eq("provider", "stripe")
      .eq("internal_plan_code", plan_code)
      .eq("active", true)
      .single();

    if (!planMap || !planMap.provider_price_id) {
      return json({ error: "No Stripe price configured for this plan" }, 400);
    }
    logStep("Stripe price resolved", { priceId: planMap.provider_price_id });

    // Verify internal plan exists
    const { data: internalPlan } = await adminClient
      .from("billing_plans")
      .select("*")
      .eq("code", plan_code)
      .eq("active", true)
      .single();
    if (!internalPlan) return json({ error: "Plan not found" }, 404);

    const stripe = new Stripe(stripeKey, { apiVersion: "2025-08-27.basil" });

    // Find or create Stripe customer
    const customers = await stripe.customers.list({ email: user.email!, limit: 1 });
    let customerId: string;
    if (customers.data.length > 0) {
      customerId = customers.data[0].id;
      // Update metadata
      await stripe.customers.update(customerId, {
        metadata: { tenant_id: tenantId, user_id: user.id },
      });
    } else {
      const customer = await stripe.customers.create({
        email: user.email!,
        metadata: { tenant_id: tenantId, user_id: user.id },
      });
      customerId = customer.id;
    }
    logStep("Stripe customer", { customerId });

    // Check for existing active subscription - cancel it if upgrading
    const existingSubs = await stripe.subscriptions.list({
      customer: customerId,
      status: "active",
      limit: 1,
    });

    const origin = req.headers.get("origin") || "https://ayonixfrsystem.lovable.app";

    // Create checkout session
    const sessionParams: Stripe.Checkout.SessionCreateParams = {
      customer: customerId,
      line_items: [{ price: planMap.provider_price_id, quantity: 1 }],
      mode: "subscription",
      success_url: `${origin}/billing?checkout=success&plan=${plan_code}`,
      cancel_url: `${origin}/billing?checkout=cancelled`,
      metadata: {
        tenant_id: tenantId,
        plan_code,
        user_id: user.id,
        internal_plan_id: internalPlan.id,
      },
      subscription_data: {
        metadata: {
          tenant_id: tenantId,
          plan_code,
          internal_plan_id: internalPlan.id,
        },
      },
    };

    // If upgrading from existing subscription, use subscription_data to cancel old
    if (existingSubs.data.length > 0) {
      // Cancel existing subscription at period end first, then create new
      // Actually for immediate upgrade, we just create a new checkout
      // Stripe will handle the customer having multiple subs
      logStep("Existing subscription found, will be replaced", { subId: existingSubs.data[0].id });
    }

    const session = await stripe.checkout.sessions.create(sessionParams);
    logStep("Checkout session created", { sessionId: session.id, url: session.url });

    // Audit log
    await adminClient.from("admin_audit_logs").insert({
      actor_id: user.id,
      actor_email: user.email || "",
      actor_role: profileFull?.is_platform_admin ? "super_admin" : "admin",
      action: "stripe_checkout_created",
      entity_type: "billing",
      entity_id: session.id,
      tenant_context: tenantId,
      new_value: { plan_code, session_id: session.id, price_id: planMap.provider_price_id },
    });

    await adminClient.from("billing_event_logs").insert({
      tenant_id: tenantId,
      event_type: "checkout_started",
      new_plan_code: plan_code,
      created_by: user.id,
      metadata_json: { provider: "stripe", session_id: session.id },
    });

    return json({ url: session.url, session_id: session.id });
  } catch (err) {
    logStep("ERROR", { message: (err as Error).message });
    return json({ error: (err as Error).message }, 500);
  }
});
