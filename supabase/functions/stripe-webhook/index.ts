import Stripe from "https://esm.sh/stripe@18.5.0";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";

const logStep = (step: string, details?: unknown) => {
  console.log(`[STRIPE-WEBHOOK] ${step}${details ? ` - ${JSON.stringify(details)}` : ""}`);
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200 });
  }

  try {
    const stripeKey = Deno.env.get("STRIPE_SECRET_KEY")!;
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const webhookSecret = Deno.env.get("STRIPE_WEBHOOK_SECRET");

    const stripe = new Stripe(stripeKey, { apiVersion: "2025-08-27.basil" });
    const adminClient = createClient(supabaseUrl, serviceKey);

    const body = await req.text();
    let event: Stripe.Event;

    // Require webhook signature verification — reject all events if secret is not configured
    if (!webhookSecret) {
      logStep("ERROR: STRIPE_WEBHOOK_SECRET is not configured — rejecting event");
      return new Response("Server misconfigured: webhook secret not set", { status: 500 });
    }

    const sig = req.headers.get("stripe-signature");
    if (!sig) {
      logStep("Missing stripe-signature header");
      return new Response("Missing signature", { status: 400 });
    }
    try {
      event = await stripe.webhooks.constructEventAsync(body, sig, webhookSecret);
    } catch (err) {
      logStep("Signature verification failed", { error: (err as Error).message });
      return new Response("Invalid signature", { status: 400 });
    }

    logStep("Event received", { type: event.type, id: event.id });

    // Deduplicate
    const { data: existing } = await adminClient
      .from("billing_webhook_events")
      .select("id")
      .eq("provider", "stripe")
      .eq("event_id", event.id)
      .maybeSingle();

    if (existing) {
      logStep("Duplicate event, skipping", { eventId: event.id });
      return new Response(JSON.stringify({ received: true, duplicate: true }), { status: 200 });
    }

    // Store webhook event. Uses upsert against the UNIQUE(provider, event_id)
    // constraint so a Stripe redelivery of an event we already recorded is a
    // no-op rather than a duplicate-key error.
    const insertEvent = async (tenantId?: string, subscriptionId?: string) => {
      const { error } = await adminClient.from("billing_webhook_events").upsert({
        provider: "stripe",
        event_id: event.id,
        event_type: event.type,
        processed: true,
        processed_at: new Date().toISOString(),
        tenant_id: tenantId || null,
        subscription_id: subscriptionId || null,
      }, { onConflict: "provider,event_id", ignoreDuplicates: true });

      // Never let bookkeeping fail the webhook: the business effect above has
      // already been applied, so a 500 here would make Stripe redeliver and
      // re-apply it. Log and acknowledge instead.
      if (error) logStep("WARN: failed to record webhook event", { error: error.message });
    };

    // Helper to resolve tenant from Stripe subscription metadata
    const resolveTenant = (metadata: Record<string, string> | null) => {
      return metadata?.tenant_id || null;
    };

    const resolvePlanCode = (metadata: Record<string, string> | null) => {
      return metadata?.plan_code || null;
    };

    // Process events
    switch (event.type) {
      case "checkout.session.completed": {
        const session = event.data.object as Stripe.Checkout.Session;
        const tenantId = resolveTenant(session.metadata as Record<string, string>);
        const planCode = resolvePlanCode(session.metadata as Record<string, string>);
        const internalPlanId = (session.metadata as Record<string, string>)?.internal_plan_id;

        logStep("Checkout completed", { tenantId, planCode, customerId: session.customer });

        if (tenantId && planCode && session.subscription) {
          // Get the subscription details from Stripe
          const sub = await stripe.subscriptions.retrieve(session.subscription as string);

          // Find or create tenant subscription
          const { data: existingSub } = await adminClient
            .from("tenant_subscriptions")
            .select("id")
            .eq("tenant_id", tenantId)
            .order("created_at", { ascending: false })
            .limit(1)
            .maybeSingle();

          const subData = {
            tenant_id: tenantId,
            billing_plan_id: internalPlanId,
            payment_provider: "stripe",
            provider_customer_id: session.customer as string,
            provider_subscription_id: sub.id,
            provider_price_id: sub.items.data[0]?.price?.id || null,
            status: "active",
            current_period_start: new Date(sub.current_period_start * 1000).toISOString(),
            current_period_end: new Date(sub.current_period_end * 1000).toISOString(),
            trial_end_at: null,
            cancelled_at: null,
            cancel_at_period_end: false,
            updated_by: (session.metadata as Record<string, string>)?.user_id || null,
          };

          let dbSubId: string;
          if (existingSub) {
            await adminClient.from("tenant_subscriptions").update(subData).eq("id", existingSub.id);
            dbSubId = existingSub.id;
          } else {
            const { data: newSub } = await adminClient
              .from("tenant_subscriptions")
              .insert({ ...subData, created_by: (session.metadata as Record<string, string>)?.user_id || null })
              .select("id")
              .single();
            dbSubId = newSub!.id;
          }

          // Update tenant plan
          await adminClient.from("tenants").update({ plan: planCode }).eq("id", tenantId);

          // Record payment transaction
          if (session.amount_total) {
            await adminClient.from("payment_transactions").insert({
              tenant_id: tenantId,
              subscription_id: dbSubId,
              provider: "stripe",
              provider_transaction_id: session.payment_intent as string || session.id,
              amount: session.amount_total,
              currency: session.currency || "usd",
              status: "succeeded",
              payment_type: "subscription",
            });
          }

          // Billing event log
          await adminClient.from("billing_event_logs").insert({
            tenant_id: tenantId,
            subscription_id: dbSubId,
            event_type: "payment_success",
            new_plan_code: planCode,
            new_status: "active",
            metadata_json: { provider: "stripe", stripe_session_id: session.id, stripe_subscription_id: sub.id },
          });

          await insertEvent(tenantId, dbSubId);
          logStep("Plan activated", { tenantId, planCode, dbSubId });
        } else {
          await insertEvent(tenantId || undefined);
        }
        break;
      }

      case "invoice.payment_succeeded": {
        const invoice = event.data.object as Stripe.Invoice;
        const subId = invoice.subscription as string;
        if (subId) {
          const sub = await stripe.subscriptions.retrieve(subId);
          const tenantId = resolveTenant(sub.metadata as Record<string, string>);

          if (tenantId) {
            // Update period
            const { data: dbSub } = await adminClient
              .from("tenant_subscriptions")
              .select("id")
              .eq("provider_subscription_id", subId)
              .maybeSingle();

            if (dbSub) {
              await adminClient.from("tenant_subscriptions").update({
                status: "active",
                current_period_start: new Date(sub.current_period_start * 1000).toISOString(),
                current_period_end: new Date(sub.current_period_end * 1000).toISOString(),
              }).eq("id", dbSub.id);

              await adminClient.from("payment_transactions").insert({
                tenant_id: tenantId,
                subscription_id: dbSub.id,
                provider: "stripe",
                provider_transaction_id: invoice.payment_intent as string || invoice.id,
                provider_invoice_id: invoice.id,
                amount: invoice.amount_paid || 0,
                currency: invoice.currency || "usd",
                status: "succeeded",
                payment_type: "renewal",
              });

              await adminClient.from("billing_event_logs").insert({
                tenant_id: tenantId,
                subscription_id: dbSub.id,
                event_type: "invoice_paid",
                new_status: "active",
                metadata_json: { invoice_id: invoice.id },
              });
            }
            await insertEvent(tenantId, dbSub?.id);
          }
        }
        break;
      }

      case "invoice.payment_failed": {
        const invoice = event.data.object as Stripe.Invoice;
        const subId = invoice.subscription as string;
        if (subId) {
          const sub = await stripe.subscriptions.retrieve(subId);
          const tenantId = resolveTenant(sub.metadata as Record<string, string>);

          if (tenantId) {
            const { data: dbSub } = await adminClient
              .from("tenant_subscriptions")
              .select("id")
              .eq("provider_subscription_id", subId)
              .maybeSingle();

            if (dbSub) {
              await adminClient.from("tenant_subscriptions").update({
                status: "past_due",
              }).eq("id", dbSub.id);

              await adminClient.from("payment_transactions").insert({
                tenant_id: tenantId,
                subscription_id: dbSub.id,
                provider: "stripe",
                provider_transaction_id: invoice.payment_intent as string || invoice.id,
                provider_invoice_id: invoice.id,
                amount: invoice.amount_due || 0,
                currency: invoice.currency || "usd",
                status: "failed",
                payment_type: "renewal",
                failure_reason: "Payment failed",
              });

              await adminClient.from("billing_event_logs").insert({
                tenant_id: tenantId,
                subscription_id: dbSub.id,
                event_type: "payment_failed",
                old_status: "active",
                new_status: "past_due",
                metadata_json: { invoice_id: invoice.id },
              });
            }
            await insertEvent(tenantId, dbSub?.id);
          }
        }
        break;
      }

      case "customer.subscription.updated": {
        const sub = event.data.object as Stripe.Subscription;
        const tenantId = resolveTenant(sub.metadata as Record<string, string>);

        if (tenantId) {
          const { data: dbSub } = await adminClient
            .from("tenant_subscriptions")
            .select("id, status")
            .eq("provider_subscription_id", sub.id)
            .maybeSingle();

          if (dbSub) {
            const statusMap: Record<string, string> = {
              active: "active",
              past_due: "past_due",
              canceled: "cancelled",
              unpaid: "past_due",
              incomplete: "pending",
              incomplete_expired: "expired",
              trialing: "trialing",
              paused: "paused",
            };

            await adminClient.from("tenant_subscriptions").update({
              status: statusMap[sub.status] || sub.status,
              current_period_start: new Date(sub.current_period_start * 1000).toISOString(),
              current_period_end: new Date(sub.current_period_end * 1000).toISOString(),
              cancel_at_period_end: sub.cancel_at_period_end || false,
              cancelled_at: sub.canceled_at ? new Date(sub.canceled_at * 1000).toISOString() : null,
            }).eq("id", dbSub.id);

            await adminClient.from("billing_event_logs").insert({
              tenant_id: tenantId,
              subscription_id: dbSub.id,
              event_type: "subscription_updated",
              old_status: dbSub.status,
              new_status: statusMap[sub.status] || sub.status,
              metadata_json: { stripe_status: sub.status, cancel_at_period_end: sub.cancel_at_period_end },
            });
          }
          await insertEvent(tenantId, dbSub?.id);
        }
        break;
      }

      case "customer.subscription.deleted": {
        const sub = event.data.object as Stripe.Subscription;
        const tenantId = resolveTenant(sub.metadata as Record<string, string>);

        if (tenantId) {
          const { data: dbSub } = await adminClient
            .from("tenant_subscriptions")
            .select("id")
            .eq("provider_subscription_id", sub.id)
            .maybeSingle();

          if (dbSub) {
            await adminClient.from("tenant_subscriptions").update({
              status: "cancelled",
              cancelled_at: new Date().toISOString(),
            }).eq("id", dbSub.id);

            await adminClient.from("billing_event_logs").insert({
              tenant_id: tenantId,
              subscription_id: dbSub.id,
              event_type: "subscription_cancelled",
              new_status: "cancelled",
              metadata_json: { stripe_subscription_id: sub.id },
            });
          }
          await insertEvent(tenantId, dbSub?.id);
        }
        break;
      }

      default:
        logStep("Unhandled event type", { type: event.type });
        await insertEvent();
        break;
    }

    return new Response(JSON.stringify({ received: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  } catch (err) {
    logStep("ERROR", { message: (err as Error).message });
    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
});
