
-- Admin Audit Logs table
CREATE TABLE IF NOT EXISTS public.admin_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid NOT NULL,
  actor_email text NOT NULL DEFAULT '',
  actor_role text NOT NULL DEFAULT '',
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text NOT NULL DEFAULT '',
  old_value jsonb DEFAULT '{}'::jsonb,
  new_value jsonb DEFAULT '{}'::jsonb,
  tenant_context text DEFAULT '',
  ip_address text DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.admin_audit_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "platform_admin_full_access_audit" ON public.admin_audit_logs
  FOR ALL TO authenticated
  USING (public.is_platform_admin(auth.uid()));

CREATE POLICY "tenant_admin_view_own_audit" ON public.admin_audit_logs
  FOR SELECT TO authenticated
  USING (
    public.has_role(auth.uid(), 'admin'::app_role) 
    AND tenant_context = public.get_user_tenant_id(auth.uid())
  );

-- Menu Visibility Configuration table
CREATE TABLE IF NOT EXISTS public.menu_visibility (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  menu_item text NOT NULL,
  visibility_scope text NOT NULL DEFAULT 'global',
  scope_id text NOT NULL DEFAULT '',
  visible boolean NOT NULL DEFAULT true,
  display_order integer NOT NULL DEFAULT 0,
  created_by uuid,
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(menu_item, visibility_scope, scope_id)
);

ALTER TABLE public.menu_visibility ENABLE ROW LEVEL SECURITY;

CREATE POLICY "platform_admin_full_access_menu" ON public.menu_visibility
  FOR ALL TO authenticated
  USING (public.is_platform_admin(auth.uid()));

CREATE POLICY "tenant_admin_manage_own_menu" ON public.menu_visibility
  FOR ALL TO authenticated
  USING (
    public.has_role(auth.uid(), 'admin'::app_role)
    AND visibility_scope = 'tenant'
    AND scope_id = public.get_user_tenant_id(auth.uid())
  );

CREATE POLICY "authenticated_read_menu" ON public.menu_visibility
  FOR SELECT TO authenticated
  USING (
    visibility_scope = 'global'
    OR (visibility_scope = 'tenant' AND scope_id = public.get_user_tenant_id(auth.uid()))
    OR (visibility_scope = 'role')
  );

-- Model Registry table
CREATE TABLE IF NOT EXISTS public.model_registry (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  model_name text NOT NULL,
  version text NOT NULL DEFAULT '1.0.0',
  task_type text NOT NULL DEFAULT 'embedding',
  architecture text NOT NULL DEFAULT '',
  embedding_dim integer NOT NULL DEFAULT 512,
  training_dataset text NOT NULL DEFAULT '',
  artifact_path text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'available',
  metrics jsonb DEFAULT '{}'::jsonb,
  metadata jsonb DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(model_name, version)
);

ALTER TABLE public.model_registry ENABLE ROW LEVEL SECURITY;

CREATE POLICY "platform_admin_manage_models" ON public.model_registry
  FOR ALL TO authenticated
  USING (public.is_platform_admin(auth.uid()));

CREATE POLICY "authenticated_read_models" ON public.model_registry
  FOR SELECT TO authenticated
  USING (true);

-- Model Assignment table
CREATE TABLE IF NOT EXISTS public.model_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope_type text NOT NULL DEFAULT 'global',
  scope_id text NOT NULL DEFAULT '',
  task_type text NOT NULL DEFAULT 'embedding',
  model_id uuid NOT NULL REFERENCES public.model_registry(id) ON DELETE CASCADE,
  active boolean NOT NULL DEFAULT true,
  assigned_by uuid,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(scope_type, scope_id, task_type)
);

ALTER TABLE public.model_assignments ENABLE ROW LEVEL SECURITY;

CREATE POLICY "platform_admin_manage_assignments" ON public.model_assignments
  FOR ALL TO authenticated
  USING (public.is_platform_admin(auth.uid()));

CREATE POLICY "tenant_admin_manage_own_assignment" ON public.model_assignments
  FOR ALL TO authenticated
  USING (
    public.has_role(auth.uid(), 'admin'::app_role)
    AND scope_type = 'tenant'
    AND scope_id = public.get_user_tenant_id(auth.uid())
  );

CREATE POLICY "authenticated_read_assignments" ON public.model_assignments
  FOR SELECT TO authenticated
  USING (
    scope_type = 'global'
    OR (scope_type = 'tenant' AND scope_id = public.get_user_tenant_id(auth.uid()))
  );

-- Seed default models from existing mock data
INSERT INTO public.model_registry (id, model_name, version, task_type, architecture, embedding_dim, training_dataset, status, metrics) VALUES
  ('00000000-0000-0000-0000-000000000001', 'AF-R100', '3.2.1', 'embedding', 'ResNet-100', 512, 'MS1MV3 (5.8M)', 'active', '{"lfw": 99.83, "cfpFp": 98.14, "ageDb": 98.02, "hash": "a7b3c9d2e1f0"}'::jsonb),
  ('00000000-0000-0000-0000-000000000002', 'AF-R50', '3.1.0', 'embedding', 'ResNet-50', 512, 'MS1MV2 (5.1M)', 'available', '{"lfw": 99.71, "cfpFp": 97.68, "ageDb": 97.45, "hash": "f4e5d6c7b8a9"}'::jsonb),
  ('00000000-0000-0000-0000-000000000003', 'CosFace-R34', '2.0.0', 'embedding', 'ResNet-34', 256, 'CASIA-WebFace', 'deprecated', '{"lfw": 99.28, "cfpFp": 96.32, "ageDb": 95.88, "hash": "c1d2e3f4a5b6"}'::jsonb)
ON CONFLICT (model_name, version) DO NOTHING;

-- Seed default global model assignment
INSERT INTO public.model_assignments (scope_type, scope_id, task_type, model_id, active) VALUES
  ('global', '', 'embedding', '00000000-0000-0000-0000-000000000001', true)
ON CONFLICT (scope_type, scope_id, task_type) DO NOTHING;

-- Update trigger for menu_visibility
CREATE TRIGGER update_menu_visibility_updated_at BEFORE UPDATE ON public.menu_visibility
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Update trigger for model_registry
CREATE TRIGGER update_model_registry_updated_at BEFORE UPDATE ON public.model_registry
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Create index for audit log queries
CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_created ON public.admin_audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_actor ON public.admin_audit_logs(actor_id);
CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_tenant ON public.admin_audit_logs(tenant_context);
