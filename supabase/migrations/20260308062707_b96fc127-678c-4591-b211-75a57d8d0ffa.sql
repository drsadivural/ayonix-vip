-- Add provider columns to tenant_subscriptions
ALTER TABLE public.tenant_subscriptions
  ADD COLUMN IF NOT EXISTS payment_provider text DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS provider_customer_id text DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS provider_subscription_id text DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS provider_price_id text DEFAULT NULL;

-- Create payment_transactions table
CREATE TABLE IF NOT EXISTS public.payment_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id text NOT NULL,
  subscription_id uuid REFERENCES public.tenant_subscriptions(id) ON DELETE SET NULL,
  provider text NOT NULL,
  provider_transaction_id text,
  provider_invoice_id text,
  amount integer NOT NULL DEFAULT 0,
  currency text NOT NULL DEFAULT 'usd',
  status text NOT NULL DEFAULT 'pending',
  payment_type text NOT NULL DEFAULT 'subscription',
  failure_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.payment_transactions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "platform_admin_manage_payments" ON public.payment_transactions FOR ALL USING (is_platform_admin(auth.uid()));
CREATE POLICY "tenant_admin_view_own_payments" ON public.payment_transactions FOR SELECT USING (
  (tenant_id = get_user_tenant_id(auth.uid())) OR is_platform_admin(auth.uid())
);

CREATE TRIGGER update_payment_transactions_updated_at BEFORE UPDATE ON public.payment_transactions
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- Create billing_webhook_events table
CREATE TABLE IF NOT EXISTS public.billing_webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL,
  event_id text NOT NULL,
  event_type text NOT NULL,
  payload_hash text,
  processed boolean NOT NULL DEFAULT false,
  processed_at timestamptz,
  tenant_id text,
  subscription_id uuid REFERENCES public.tenant_subscriptions(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(provider, event_id)
);

ALTER TABLE public.billing_webhook_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY "platform_admin_manage_webhook_events" ON public.billing_webhook_events FOR ALL USING (is_platform_admin(auth.uid()));

-- Create billing_provider_plan_map table
CREATE TABLE IF NOT EXISTS public.billing_provider_plan_map (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL,
  internal_plan_code text NOT NULL,
  provider_product_id text,
  provider_price_id text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(provider, internal_plan_code)
);

ALTER TABLE public.billing_provider_plan_map ENABLE ROW LEVEL SECURITY;

CREATE POLICY "anyone_read_provider_map" ON public.billing_provider_plan_map FOR SELECT USING (true);
CREATE POLICY "platform_admin_manage_provider_map" ON public.billing_provider_plan_map FOR ALL USING (is_platform_admin(auth.uid()));

CREATE TRIGGER update_billing_provider_plan_map_updated_at BEFORE UPDATE ON public.billing_provider_plan_map
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();