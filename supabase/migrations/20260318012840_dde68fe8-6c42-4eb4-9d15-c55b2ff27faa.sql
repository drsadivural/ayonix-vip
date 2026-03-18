DROP POLICY IF EXISTS "tenant_admin_read_own_model_secrets" ON public.model_secrets;
CREATE POLICY "tenant_admin_read_own_model_secrets" ON public.model_secrets
FOR SELECT TO authenticated
USING (
  has_role(auth.uid(), 'admin'::app_role) AND
  model_id IN (
    SELECT id FROM public.model_registry
    WHERE tenant_id = get_user_tenant_id(auth.uid())
  )
);