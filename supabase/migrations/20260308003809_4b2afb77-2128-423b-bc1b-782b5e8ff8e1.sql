
-- Fix remaining permissive RLS policies on gateway_tokens and gateway_releases

-- GATEWAY_TOKENS (accessed via edge functions, but securing anyway)
DROP POLICY IF EXISTS "gateway_tokens_select" ON public.gateway_tokens;
DROP POLICY IF EXISTS "gateway_tokens_insert" ON public.gateway_tokens;
DROP POLICY IF EXISTS "gateway_tokens_update" ON public.gateway_tokens;
CREATE POLICY "gateway_tokens_tenant_select" ON public.gateway_tokens FOR SELECT
  USING (gateway_id IN (SELECT id FROM public.gateways WHERE tenant_id = public.get_user_tenant_id(auth.uid())) OR public.is_platform_admin(auth.uid()));
CREATE POLICY "gateway_tokens_tenant_insert" ON public.gateway_tokens FOR INSERT
  WITH CHECK (gateway_id IN (SELECT id FROM public.gateways WHERE tenant_id = public.get_user_tenant_id(auth.uid())) OR public.is_platform_admin(auth.uid()));
CREATE POLICY "gateway_tokens_tenant_update" ON public.gateway_tokens FOR UPDATE
  USING (gateway_id IN (SELECT id FROM public.gateways WHERE tenant_id = public.get_user_tenant_id(auth.uid())) OR public.is_platform_admin(auth.uid()));

-- GATEWAY_RELEASES (platform-level, only admins should manage)
DROP POLICY IF EXISTS "gateway_releases_select" ON public.gateway_releases;
DROP POLICY IF EXISTS "gateway_releases_insert" ON public.gateway_releases;
DROP POLICY IF EXISTS "gateway_releases_update" ON public.gateway_releases;
CREATE POLICY "gateway_releases_public_read" ON public.gateway_releases FOR SELECT USING (true);
CREATE POLICY "gateway_releases_admin_insert" ON public.gateway_releases FOR INSERT WITH CHECK (public.is_platform_admin(auth.uid()));
CREATE POLICY "gateway_releases_admin_update" ON public.gateway_releases FOR UPDATE USING (public.is_platform_admin(auth.uid()));
