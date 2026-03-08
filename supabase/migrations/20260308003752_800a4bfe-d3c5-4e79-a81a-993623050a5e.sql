
-- ============================================
-- Multi-tenant Architecture Migration
-- ============================================

-- 1. Create tenants table
CREATE TABLE IF NOT EXISTS public.tenants (
  id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  company_name text NOT NULL,
  normalized_company_name text NOT NULL,
  plan text NOT NULL DEFAULT 'starter',
  region text NOT NULL DEFAULT '',
  industry text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'active',
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.tenants ADD CONSTRAINT tenants_normalized_name_unique UNIQUE (normalized_company_name);
ALTER TABLE public.tenants ENABLE ROW LEVEL SECURITY;

-- 2. Add tenant_id and is_platform_admin to profiles
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS tenant_id text REFERENCES public.tenants(id) ON DELETE SET NULL;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS is_platform_admin boolean NOT NULL DEFAULT false;

-- 3. Security definer functions
CREATE OR REPLACE FUNCTION public.get_user_tenant_id(_user_id uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT tenant_id FROM public.profiles WHERE id = _user_id LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.is_platform_admin(_user_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT COALESCE((SELECT is_platform_admin FROM public.profiles WHERE id = _user_id), false);
$$;

CREATE OR REPLACE FUNCTION public.check_tenant_name_available(p_company_name text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM public.tenants
    WHERE normalized_company_name = lower(regexp_replace(trim(p_company_name), '\s+', ' ', 'g'))
  );
$$;

GRANT EXECUTE ON FUNCTION public.check_tenant_name_available(text) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_tenant_user_ids(_tenant_id text)
RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT id FROM public.profiles WHERE tenant_id = _tenant_id;
$$;

-- 4. Update handle_new_user trigger function
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  _company_name text;
  _normalized text;
  _tenant_id text;
  _existing_tenant_id text;
  _assigned_tenant_id text;
BEGIN
  _company_name := COALESCE(NEW.raw_user_meta_data->>'company_name', '');
  _assigned_tenant_id := COALESCE(NEW.raw_user_meta_data->>'tenant_id', '');

  INSERT INTO public.profiles (id, full_name, email)
  VALUES (
    NEW.id,
    COALESCE(NEW.raw_user_meta_data->>'full_name', ''),
    COALESCE(NEW.email, '')
  );

  IF _assigned_tenant_id != '' THEN
    UPDATE public.profiles SET tenant_id = _assigned_tenant_id WHERE id = NEW.id;
    INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, 'viewer');
  ELSIF _company_name != '' THEN
    _normalized := lower(regexp_replace(trim(_company_name), '\s+', ' ', 'g'));
    SELECT id INTO _existing_tenant_id FROM public.tenants WHERE normalized_company_name = _normalized;
    IF _existing_tenant_id IS NOT NULL THEN
      UPDATE public.profiles SET tenant_id = _existing_tenant_id WHERE id = NEW.id;
      INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, 'viewer');
    ELSE
      _tenant_id := gen_random_uuid()::text;
      INSERT INTO public.tenants (id, company_name, normalized_company_name, created_by)
      VALUES (_tenant_id, trim(_company_name), _normalized, NEW.id);
      UPDATE public.profiles SET tenant_id = _tenant_id WHERE id = NEW.id;
      INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, 'admin');
    END IF;
  ELSE
    INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, 'viewer');
  END IF;

  RETURN NEW;
END;
$$;

-- 5. Updated_at trigger for tenants
CREATE TRIGGER update_tenants_updated_at
  BEFORE UPDATE ON public.tenants
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- 6. Seed default tenant and migrate existing data
INSERT INTO public.tenants (id, company_name, normalized_company_name, status)
VALUES ('default', 'Default Organization', 'default organization', 'active')
ON CONFLICT (normalized_company_name) DO NOTHING;

UPDATE public.profiles SET tenant_id = 'default' WHERE tenant_id IS NULL;
UPDATE public.profiles SET is_platform_admin = true
WHERE id IN (SELECT user_id FROM public.user_roles WHERE role = 'admin')
  AND is_platform_admin = false;

UPDATE public.persons SET tenant_id = 'default' WHERE NOT EXISTS (SELECT 1 FROM public.tenants WHERE id = persons.tenant_id);
UPDATE public.cameras SET tenant_id = 'default' WHERE NOT EXISTS (SELECT 1 FROM public.tenants WHERE id = cameras.tenant_id);
UPDATE public.face_embeddings SET tenant_id = 'default' WHERE NOT EXISTS (SELECT 1 FROM public.tenants WHERE id = face_embeddings.tenant_id);
UPDATE public.enrollment_images SET tenant_id = 'default' WHERE NOT EXISTS (SELECT 1 FROM public.tenants WHERE id = enrollment_images.tenant_id);
UPDATE public.verification_logs SET tenant_id = 'default' WHERE NOT EXISTS (SELECT 1 FROM public.tenants WHERE id = verification_logs.tenant_id);
UPDATE public.event_logs SET tenant_id = 'default' WHERE NOT EXISTS (SELECT 1 FROM public.tenants WHERE id = event_logs.tenant_id);
UPDATE public.gateways SET tenant_id = 'default' WHERE NOT EXISTS (SELECT 1 FROM public.tenants WHERE id = gateways.tenant_id);
UPDATE public.gateway_commands SET tenant_id = 'default' WHERE NOT EXISTS (SELECT 1 FROM public.tenants WHERE id = gateway_commands.tenant_id);
UPDATE public.pairing_codes SET tenant_id = 'default' WHERE NOT EXISTS (SELECT 1 FROM public.tenants WHERE id = pairing_codes.tenant_id);

-- 7. RLS Policies for tenants table
CREATE POLICY "platform_admin_full_access" ON public.tenants FOR ALL
  USING (public.is_platform_admin(auth.uid()));
CREATE POLICY "tenant_member_view_own" ON public.tenants FOR SELECT
  USING (id = public.get_user_tenant_id(auth.uid()));
CREATE POLICY "tenant_admin_update_own" ON public.tenants FOR UPDATE
  USING (id = public.get_user_tenant_id(auth.uid()) AND public.has_role(auth.uid(), 'admin'));

-- 8. Tenant-scoped RLS for domain tables

-- PERSONS
DROP POLICY IF EXISTS "persons_select" ON public.persons;
DROP POLICY IF EXISTS "persons_insert" ON public.persons;
DROP POLICY IF EXISTS "persons_update" ON public.persons;
DROP POLICY IF EXISTS "persons_delete" ON public.persons;
CREATE POLICY "persons_tenant_select" ON public.persons FOR SELECT USING (tenant_id = public.get_user_tenant_id(auth.uid()) OR public.is_platform_admin(auth.uid()));
CREATE POLICY "persons_tenant_insert" ON public.persons FOR INSERT WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()) OR public.is_platform_admin(auth.uid()));
CREATE POLICY "persons_tenant_update" ON public.persons FOR UPDATE USING (tenant_id = public.get_user_tenant_id(auth.uid()) OR public.is_platform_admin(auth.uid()));
CREATE POLICY "persons_tenant_delete" ON public.persons FOR DELETE USING (tenant_id = public.get_user_tenant_id(auth.uid()) OR public.is_platform_admin(auth.uid()));

-- CAMERAS
DROP POLICY IF EXISTS "cameras_select" ON public.cameras;
DROP POLICY IF EXISTS "cameras_insert" ON public.cameras;
DROP POLICY IF EXISTS "cameras_update" ON public.cameras;
DROP POLICY IF EXISTS "cameras_delete" ON public.cameras;
CREATE POLICY "cameras_tenant_select" ON public.cameras FOR SELECT USING (tenant_id = public.get_user_tenant_id(auth.uid()) OR public.is_platform_admin(auth.uid()));
CREATE POLICY "cameras_tenant_insert" ON public.cameras FOR INSERT WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()) OR public.is_platform_admin(auth.uid()));
CREATE POLICY "cameras_tenant_update" ON public.cameras FOR UPDATE USING (tenant_id = public.get_user_tenant_id(auth.uid()) OR public.is_platform_admin(auth.uid()));
CREATE POLICY "cameras_tenant_delete" ON public.cameras FOR DELETE USING (tenant_id = public.get_user_tenant_id(auth.uid()) OR public.is_platform_admin(auth.uid()));

-- ENROLLMENT_IMAGES
DROP POLICY IF EXISTS "enrollment_images_select" ON public.enrollment_images;
DROP POLICY IF EXISTS "enrollment_images_insert" ON public.enrollment_images;
DROP POLICY IF EXISTS "enrollment_images_delete" ON public.enrollment_images;
CREATE POLICY "enrollment_images_tenant_select" ON public.enrollment_images FOR SELECT USING (tenant_id = public.get_user_tenant_id(auth.uid()) OR public.is_platform_admin(auth.uid()));
CREATE POLICY "enrollment_images_tenant_insert" ON public.enrollment_images FOR INSERT WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()) OR public.is_platform_admin(auth.uid()));
CREATE POLICY "enrollment_images_tenant_delete" ON public.enrollment_images FOR DELETE USING (tenant_id = public.get_user_tenant_id(auth.uid()) OR public.is_platform_admin(auth.uid()));

-- FACE_EMBEDDINGS
DROP POLICY IF EXISTS "face_embeddings_select" ON public.face_embeddings;
DROP POLICY IF EXISTS "face_embeddings_insert" ON public.face_embeddings;
CREATE POLICY "face_embeddings_tenant_select" ON public.face_embeddings FOR SELECT USING (tenant_id = public.get_user_tenant_id(auth.uid()) OR public.is_platform_admin(auth.uid()));
CREATE POLICY "face_embeddings_tenant_insert" ON public.face_embeddings FOR INSERT WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()) OR public.is_platform_admin(auth.uid()));
CREATE POLICY "face_embeddings_tenant_delete" ON public.face_embeddings FOR DELETE USING (tenant_id = public.get_user_tenant_id(auth.uid()) OR public.is_platform_admin(auth.uid()));

-- VERIFICATION_LOGS
DROP POLICY IF EXISTS "verification_logs_select" ON public.verification_logs;
DROP POLICY IF EXISTS "verification_logs_insert" ON public.verification_logs;
CREATE POLICY "verification_logs_tenant_select" ON public.verification_logs FOR SELECT USING (tenant_id = public.get_user_tenant_id(auth.uid()) OR public.is_platform_admin(auth.uid()));
CREATE POLICY "verification_logs_tenant_insert" ON public.verification_logs FOR INSERT WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()) OR public.is_platform_admin(auth.uid()));

-- EVENT_LOGS
DROP POLICY IF EXISTS "event_logs_select" ON public.event_logs;
DROP POLICY IF EXISTS "event_logs_insert" ON public.event_logs;
CREATE POLICY "event_logs_tenant_select" ON public.event_logs FOR SELECT USING (tenant_id = public.get_user_tenant_id(auth.uid()) OR public.is_platform_admin(auth.uid()));
CREATE POLICY "event_logs_tenant_insert" ON public.event_logs FOR INSERT WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()) OR public.is_platform_admin(auth.uid()));

-- GATEWAYS
DROP POLICY IF EXISTS "gateways_select" ON public.gateways;
DROP POLICY IF EXISTS "gateways_insert" ON public.gateways;
DROP POLICY IF EXISTS "gateways_update" ON public.gateways;
DROP POLICY IF EXISTS "gateways_delete" ON public.gateways;
CREATE POLICY "gateways_tenant_select" ON public.gateways FOR SELECT USING (tenant_id = public.get_user_tenant_id(auth.uid()) OR public.is_platform_admin(auth.uid()));
CREATE POLICY "gateways_tenant_insert" ON public.gateways FOR INSERT WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()) OR public.is_platform_admin(auth.uid()));
CREATE POLICY "gateways_tenant_update" ON public.gateways FOR UPDATE USING (tenant_id = public.get_user_tenant_id(auth.uid()) OR public.is_platform_admin(auth.uid()));
CREATE POLICY "gateways_tenant_delete" ON public.gateways FOR DELETE USING (tenant_id = public.get_user_tenant_id(auth.uid()) OR public.is_platform_admin(auth.uid()));

-- GATEWAY_COMMANDS
DROP POLICY IF EXISTS "gateway_commands_select" ON public.gateway_commands;
DROP POLICY IF EXISTS "gateway_commands_insert" ON public.gateway_commands;
DROP POLICY IF EXISTS "gateway_commands_update" ON public.gateway_commands;
CREATE POLICY "gateway_commands_tenant_select" ON public.gateway_commands FOR SELECT USING (tenant_id = public.get_user_tenant_id(auth.uid()) OR public.is_platform_admin(auth.uid()));
CREATE POLICY "gateway_commands_tenant_insert" ON public.gateway_commands FOR INSERT WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()) OR public.is_platform_admin(auth.uid()));
CREATE POLICY "gateway_commands_tenant_update" ON public.gateway_commands FOR UPDATE USING (tenant_id = public.get_user_tenant_id(auth.uid()) OR public.is_platform_admin(auth.uid()));

-- PAIRING_CODES
DROP POLICY IF EXISTS "pairing_codes_select" ON public.pairing_codes;
DROP POLICY IF EXISTS "pairing_codes_insert" ON public.pairing_codes;
DROP POLICY IF EXISTS "pairing_codes_update" ON public.pairing_codes;
CREATE POLICY "pairing_codes_tenant_select" ON public.pairing_codes FOR SELECT USING (tenant_id = public.get_user_tenant_id(auth.uid()) OR public.is_platform_admin(auth.uid()));
CREATE POLICY "pairing_codes_tenant_insert" ON public.pairing_codes FOR INSERT WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()) OR public.is_platform_admin(auth.uid()));
CREATE POLICY "pairing_codes_tenant_update" ON public.pairing_codes FOR UPDATE USING (tenant_id = public.get_user_tenant_id(auth.uid()) OR public.is_platform_admin(auth.uid()));

-- 9. Updated profiles RLS for tenant scoping
DROP POLICY IF EXISTS "Admins can view all profiles" ON public.profiles;
DROP POLICY IF EXISTS "Admins can update all profiles" ON public.profiles;
DROP POLICY IF EXISTS "Admins can insert profiles" ON public.profiles;
DROP POLICY IF EXISTS "Admins can delete profiles" ON public.profiles;
CREATE POLICY "platform_admin_manage_profiles" ON public.profiles FOR ALL USING (public.is_platform_admin(auth.uid()));
CREATE POLICY "tenant_admin_view_tenant_profiles" ON public.profiles FOR SELECT
  USING (public.has_role(auth.uid(), 'admin') AND tenant_id = public.get_user_tenant_id(auth.uid()));
CREATE POLICY "tenant_admin_update_tenant_profiles" ON public.profiles FOR UPDATE
  USING (public.has_role(auth.uid(), 'admin') AND tenant_id = public.get_user_tenant_id(auth.uid()));

-- 10. Updated user_roles RLS
DROP POLICY IF EXISTS "Admins can manage roles" ON public.user_roles;
DROP POLICY IF EXISTS "Admins can view all roles" ON public.user_roles;
CREATE POLICY "platform_admin_manage_all_roles" ON public.user_roles FOR ALL USING (public.is_platform_admin(auth.uid()));
CREATE POLICY "tenant_admin_view_tenant_roles" ON public.user_roles FOR SELECT
  USING (
    public.has_role(auth.uid(), 'admin')
    AND user_id IN (SELECT public.get_tenant_user_ids(public.get_user_tenant_id(auth.uid())))
  );
CREATE POLICY "tenant_admin_update_tenant_roles" ON public.user_roles FOR UPDATE
  USING (
    public.has_role(auth.uid(), 'admin')
    AND user_id IN (SELECT public.get_tenant_user_ids(public.get_user_tenant_id(auth.uid())))
  );
