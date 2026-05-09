CREATE TABLE IF NOT EXISTS public.camera_change_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id text NOT NULL,
  camera_id uuid NOT NULL,
  action text NOT NULL,
  field_name text,
  old_value text,
  new_value text,
  source text NOT NULL DEFAULT 'user',
  actor_id uuid,
  actor_email text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS camera_change_audit_camera_idx
  ON public.camera_change_audit (camera_id, created_at DESC);
CREATE INDEX IF NOT EXISTS camera_change_audit_tenant_idx
  ON public.camera_change_audit (tenant_id, created_at DESC);

ALTER TABLE public.camera_change_audit ENABLE ROW LEVEL SECURITY;

CREATE POLICY "platform_admin_manage_camera_audit"
  ON public.camera_change_audit
  FOR ALL
  TO authenticated
  USING (public.is_platform_admin(auth.uid()))
  WITH CHECK (public.is_platform_admin(auth.uid()));

CREATE POLICY "tenant_admin_view_camera_audit"
  ON public.camera_change_audit
  FOR SELECT
  TO authenticated
  USING (
    public.has_role(auth.uid(), 'admin'::app_role)
    AND tenant_id = public.get_user_tenant_id(auth.uid())
  );

CREATE POLICY "tenant_admin_insert_camera_audit"
  ON public.camera_change_audit
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.has_role(auth.uid(), 'admin'::app_role)
    AND tenant_id = public.get_user_tenant_id(auth.uid())
  );