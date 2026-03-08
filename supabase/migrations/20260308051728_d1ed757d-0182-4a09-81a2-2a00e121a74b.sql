
-- Billing plans table (source of truth)
CREATE TABLE public.billing_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  price_monthly numeric DEFAULT NULL,
  currency text NOT NULL DEFAULT 'USD',
  billing_type text NOT NULL DEFAULT 'monthly',
  camera_limit integer DEFAULT NULL,
  identity_limit integer DEFAULT NULL,
  daily_event_limit integer DEFAULT NULL,
  storage_limit_mb integer DEFAULT NULL,
  tools_limit integer DEFAULT NULL,
  retention_days integer DEFAULT NULL,
  valid_days_max integer DEFAULT NULL,
  features jsonb NOT NULL DEFAULT '{}',
  display_order integer NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.billing_plans ENABLE ROW LEVEL SECURITY;

CREATE POLICY "anyone_can_read_plans" ON public.billing_plans
  FOR SELECT TO authenticated USING (true);

CREATE POLICY "platform_admin_manage_plans" ON public.billing_plans
  FOR ALL TO authenticated USING (is_platform_admin(auth.uid()));

-- Tenant subscriptions
CREATE TABLE public.tenant_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id text NOT NULL,
  billing_plan_id uuid NOT NULL REFERENCES public.billing_plans(id),
  status text NOT NULL DEFAULT 'active',
  trial_start_at timestamptz DEFAULT NULL,
  trial_end_at timestamptz DEFAULT NULL,
  current_period_start timestamptz DEFAULT NULL,
  current_period_end timestamptz DEFAULT NULL,
  cancelled_at timestamptz DEFAULT NULL,
  cancel_at_period_end boolean NOT NULL DEFAULT false,
  custom_terms_json jsonb DEFAULT NULL,
  created_by uuid DEFAULT NULL,
  updated_by uuid DEFAULT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.tenant_subscriptions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "tenant_member_view_own_sub" ON public.tenant_subscriptions
  FOR SELECT TO authenticated
  USING (tenant_id = get_user_tenant_id(auth.uid()) OR is_platform_admin(auth.uid()));

CREATE POLICY "platform_admin_manage_subs" ON public.tenant_subscriptions
  FOR ALL TO authenticated
  USING (is_platform_admin(auth.uid()));

CREATE POLICY "tenant_admin_manage_own_sub" ON public.tenant_subscriptions
  FOR ALL TO authenticated
  USING (has_role(auth.uid(), 'admin') AND tenant_id = get_user_tenant_id(auth.uid()));

-- Billing event logs
CREATE TABLE public.billing_event_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id text NOT NULL,
  subscription_id uuid REFERENCES public.tenant_subscriptions(id),
  event_type text NOT NULL,
  old_plan_code text DEFAULT NULL,
  new_plan_code text DEFAULT NULL,
  old_status text DEFAULT NULL,
  new_status text DEFAULT NULL,
  metadata_json jsonb DEFAULT '{}',
  created_by uuid DEFAULT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.billing_event_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "tenant_view_own_billing_events" ON public.billing_event_logs
  FOR SELECT TO authenticated
  USING (tenant_id = get_user_tenant_id(auth.uid()) OR is_platform_admin(auth.uid()));

CREATE POLICY "platform_admin_manage_billing_events" ON public.billing_event_logs
  FOR ALL TO authenticated
  USING (is_platform_admin(auth.uid()));

CREATE POLICY "tenant_admin_insert_billing_events" ON public.billing_event_logs
  FOR INSERT TO authenticated
  WITH CHECK (has_role(auth.uid(), 'admin') AND tenant_id = get_user_tenant_id(auth.uid()));

-- Seed billing plans
INSERT INTO public.billing_plans (code, name, price_monthly, billing_type, camera_limit, identity_limit, daily_event_limit, storage_limit_mb, tools_limit, retention_days, valid_days_max, features, display_order) VALUES
('trial', 'Trial', 0, 'free_trial', 1, 10, 100, NULL, 0, NULL, 14,
 '{"basic_detection":true,"basic_matching":true,"email_alerts":false,"webhooks":false,"advanced_matching":false,"priority_support":false,"voice_control":false,"agentic_ai":false,"events_by_llm":false,"onprem_database":false}'::jsonb, 0),
('starter', 'Starter', 299, 'monthly', 4, 100, 1000, NULL, 3, 30, NULL,
 '{"basic_detection":true,"basic_matching":true,"email_alerts":true,"webhooks":false,"advanced_matching":false,"priority_support":false,"voice_control":false,"agentic_ai":false,"events_by_llm":false,"onprem_database":false}'::jsonb, 1),
('pro', 'Pro', 799, 'monthly', 16, 1000, 10000, 1024, 10, 90, NULL,
 '{"basic_detection":true,"basic_matching":true,"email_alerts":true,"webhooks":true,"advanced_matching":true,"priority_support":true,"voice_control":false,"agentic_ai":false,"events_by_llm":false,"onprem_database":false}'::jsonb, 2),
('business', 'Business', 1299, 'monthly', 32, 10000, 100000, 10240, 20, 180, NULL,
 '{"basic_detection":true,"basic_matching":true,"email_alerts":true,"webhooks":true,"advanced_matching":true,"priority_support":true,"voice_control":true,"agentic_ai":true,"events_by_llm":true,"onprem_database":false}'::jsonb, 3),
('enterprise', 'Enterprise', NULL, 'custom', NULL, NULL, NULL, NULL, NULL, NULL, NULL,
 '{"basic_detection":true,"basic_matching":true,"email_alerts":true,"webhooks":true,"advanced_matching":true,"priority_support":true,"voice_control":true,"agentic_ai":true,"events_by_llm":true,"onprem_database":true}'::jsonb, 4);
