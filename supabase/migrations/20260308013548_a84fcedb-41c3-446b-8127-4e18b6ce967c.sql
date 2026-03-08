
-- External service types registry
CREATE TABLE public.external_service_types (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  category text NOT NULL DEFAULT 'messaging',
  built_in boolean NOT NULL DEFAULT false,
  icon_name text DEFAULT '',
  config_schema jsonb DEFAULT '[]'::jsonb,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- External service configurations per tenant
CREATE TABLE public.external_service_configs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id text,
  service_type_id uuid NOT NULL REFERENCES public.external_service_types(id) ON DELETE CASCADE,
  title text NOT NULL,
  status text NOT NULL DEFAULT 'inactive',
  config_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid,
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Webhook configurations
CREATE TABLE public.webhook_configs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id text,
  title text NOT NULL,
  url text NOT NULL,
  method text NOT NULL DEFAULT 'POST',
  headers_json jsonb DEFAULT '{}'::jsonb,
  secret_token text DEFAULT '',
  event_subscriptions text[] DEFAULT '{}',
  status text NOT NULL DEFAULT 'active',
  retry_policy jsonb DEFAULT '{"max_retries": 3, "backoff_seconds": 5}'::jsonb,
  created_by uuid,
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Tool registry
CREATE TABLE public.tool_registry (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  category text NOT NULL DEFAULT 'general',
  description text DEFAULT '',
  built_in boolean NOT NULL DEFAULT true,
  icon_name text DEFAULT '',
  requires_service text DEFAULT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Tool configurations per tenant
CREATE TABLE public.tool_configurations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id text,
  tool_id uuid NOT NULL REFERENCES public.tool_registry(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  config_json jsonb DEFAULT '{}'::jsonb,
  created_by uuid,
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(tenant_id, tool_id)
);

-- Voice provider configurations
CREATE TABLE public.voice_provider_configs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id text,
  provider_code text NOT NULL DEFAULT 'elevenlabs',
  enabled boolean NOT NULL DEFAULT false,
  config_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  active boolean NOT NULL DEFAULT false,
  created_by uuid,
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Service event subscriptions
CREATE TABLE public.service_event_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  service_config_id uuid NOT NULL REFERENCES public.external_service_configs(id) ON DELETE CASCADE,
  event_code text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(service_config_id, event_code)
);

-- Enable RLS on all tables
ALTER TABLE public.external_service_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.external_service_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.webhook_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tool_registry ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tool_configurations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.voice_provider_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.service_event_subscriptions ENABLE ROW LEVEL SECURITY;

-- RLS: external_service_types (read by all authenticated, manage by platform admin)
CREATE POLICY "authenticated_read_service_types" ON public.external_service_types FOR SELECT TO authenticated USING (true);
CREATE POLICY "platform_admin_manage_service_types" ON public.external_service_types FOR ALL TO authenticated USING (is_platform_admin(auth.uid()));

-- RLS: external_service_configs (tenant-scoped + platform admin)
CREATE POLICY "tenant_read_service_configs" ON public.external_service_configs FOR SELECT TO authenticated
  USING (tenant_id = get_user_tenant_id(auth.uid()) OR tenant_id IS NULL OR is_platform_admin(auth.uid()));
CREATE POLICY "admin_manage_own_service_configs" ON public.external_service_configs FOR ALL TO authenticated
  USING (has_role(auth.uid(), 'admin') AND tenant_id = get_user_tenant_id(auth.uid()));
CREATE POLICY "platform_admin_manage_all_service_configs" ON public.external_service_configs FOR ALL TO authenticated
  USING (is_platform_admin(auth.uid()));

-- RLS: webhook_configs
CREATE POLICY "tenant_read_webhooks" ON public.webhook_configs FOR SELECT TO authenticated
  USING (tenant_id = get_user_tenant_id(auth.uid()) OR tenant_id IS NULL OR is_platform_admin(auth.uid()));
CREATE POLICY "admin_manage_own_webhooks" ON public.webhook_configs FOR ALL TO authenticated
  USING (has_role(auth.uid(), 'admin') AND tenant_id = get_user_tenant_id(auth.uid()));
CREATE POLICY "platform_admin_manage_all_webhooks" ON public.webhook_configs FOR ALL TO authenticated
  USING (is_platform_admin(auth.uid()));

-- RLS: tool_registry (read by all, manage by platform admin)
CREATE POLICY "authenticated_read_tools" ON public.tool_registry FOR SELECT TO authenticated USING (true);
CREATE POLICY "platform_admin_manage_tools" ON public.tool_registry FOR ALL TO authenticated USING (is_platform_admin(auth.uid()));

-- RLS: tool_configurations
CREATE POLICY "tenant_read_tool_configs" ON public.tool_configurations FOR SELECT TO authenticated
  USING (tenant_id = get_user_tenant_id(auth.uid()) OR tenant_id IS NULL OR is_platform_admin(auth.uid()));
CREATE POLICY "admin_manage_own_tool_configs" ON public.tool_configurations FOR ALL TO authenticated
  USING (has_role(auth.uid(), 'admin') AND tenant_id = get_user_tenant_id(auth.uid()));
CREATE POLICY "platform_admin_manage_all_tool_configs" ON public.tool_configurations FOR ALL TO authenticated
  USING (is_platform_admin(auth.uid()));

-- RLS: voice_provider_configs
CREATE POLICY "tenant_read_voice_configs" ON public.voice_provider_configs FOR SELECT TO authenticated
  USING (tenant_id = get_user_tenant_id(auth.uid()) OR tenant_id IS NULL OR is_platform_admin(auth.uid()));
CREATE POLICY "admin_manage_own_voice_configs" ON public.voice_provider_configs FOR ALL TO authenticated
  USING (has_role(auth.uid(), 'admin') AND tenant_id = get_user_tenant_id(auth.uid()));
CREATE POLICY "platform_admin_manage_all_voice_configs" ON public.voice_provider_configs FOR ALL TO authenticated
  USING (is_platform_admin(auth.uid()));

-- RLS: service_event_subscriptions
CREATE POLICY "read_own_event_subs" ON public.service_event_subscriptions FOR SELECT TO authenticated
  USING (service_config_id IN (SELECT id FROM public.external_service_configs WHERE tenant_id = get_user_tenant_id(auth.uid()) OR tenant_id IS NULL OR is_platform_admin(auth.uid())));
CREATE POLICY "platform_admin_manage_event_subs" ON public.service_event_subscriptions FOR ALL TO authenticated
  USING (is_platform_admin(auth.uid()));

-- Seed built-in service types
INSERT INTO public.external_service_types (code, name, category, built_in, icon_name, config_schema) VALUES
  ('slack', 'Slack', 'messaging', true, 'Slack', '[{"key":"webhook_url","label":"Webhook URL","type":"url","required":true},{"key":"channel","label":"Default Channel","type":"text","required":false},{"key":"bot_token","label":"Bot Token","type":"secret","required":false}]'::jsonb),
  ('whatsapp', 'WhatsApp', 'messaging', true, 'MessageSquare', '[{"key":"provider","label":"Provider","type":"text","required":true},{"key":"phone_number_id","label":"Phone Number ID","type":"text","required":true},{"key":"access_token","label":"Access Token","type":"secret","required":true},{"key":"verify_token","label":"Webhook Verify Token","type":"secret","required":false}]'::jsonb),
  ('email', 'Email Alerts', 'email', true, 'Mail', '[{"key":"host","label":"SMTP Host","type":"text","required":true},{"key":"port","label":"Port","type":"number","required":true},{"key":"username","label":"Username","type":"text","required":true},{"key":"password","label":"Password","type":"secret","required":true},{"key":"sender_email","label":"Sender Email","type":"email","required":true},{"key":"sender_name","label":"Sender Name","type":"text","required":false},{"key":"encryption","label":"Encryption","type":"select","options":["none","tls","starttls"],"required":true}]'::jsonb),
  ('teams', 'Microsoft Teams', 'messaging', true, 'MessageSquare', '[{"key":"webhook_url","label":"Webhook URL","type":"url","required":true},{"key":"channel_label","label":"Channel Label","type":"text","required":false}]'::jsonb);

-- Seed built-in tools
INSERT INTO public.tool_registry (code, name, category, description, built_in, requires_service) VALUES
  ('web_search', 'Web Search', 'search', 'Search the web and browse pages', true, NULL),
  ('email_send', 'Email Interaction', 'communication', 'Send and manage email notifications', true, 'email'),
  ('calendar', 'Calendar', 'productivity', 'Calendar event management', true, NULL),
  ('contacts', 'Contacts Lookup', 'data', 'Look up contact information', true, NULL),
  ('document_search', 'Document Search', 'search', 'Search across documents and files', true, NULL),
  ('data_analysis', 'Data Analysis', 'analytics', 'Spreadsheet and data analysis tools', true, NULL),
  ('webhook_trigger', 'Webhook Trigger', 'automation', 'Trigger configured webhooks', true, NULL),
  ('http_request', 'HTTP Request', 'automation', 'Make HTTP/API requests', true, NULL),
  ('knowledge_base', 'Knowledge Base', 'search', 'Notes and knowledge retrieval', true, NULL),
  ('task_automation', 'Task Automation', 'automation', 'Task, reminder, and automation triggers', true, NULL),
  ('slack_interact', 'Slack Interaction', 'communication', 'Send messages and interact with Slack', true, 'slack'),
  ('teams_interact', 'Teams Interaction', 'communication', 'Send messages and interact with Microsoft Teams', true, 'teams'),
  ('whatsapp_send', 'WhatsApp Messaging', 'communication', 'Send WhatsApp messages', true, 'whatsapp'),
  ('voice_engine', 'Voice Engine', 'ai', 'Voice interaction and TTS pipeline', true, NULL),
  ('face_recognition', 'Face Recognition', 'ai', 'Face detection and recognition actions', true, NULL);

-- Add unique constraint for model_assignments upsert
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'model_assignments_scope_unique') THEN
    ALTER TABLE public.model_assignments ADD CONSTRAINT model_assignments_scope_unique UNIQUE (scope_type, scope_id, task_type);
  END IF;
END $$;

-- Add unique constraint for menu_visibility upsert
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'menu_visibility_unique') THEN
    ALTER TABLE public.menu_visibility ADD CONSTRAINT menu_visibility_unique UNIQUE (menu_item, visibility_scope, scope_id);
  END IF;
END $$;
