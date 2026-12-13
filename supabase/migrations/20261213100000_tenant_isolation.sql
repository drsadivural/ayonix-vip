-- Tenant isolation.
--
-- One company's people, face photos and settings must stay out of reach of every
-- other company's users, of users with no company, and of anonymous visitors.
-- Five holes let them in; each was reproduced against a running stack before
-- this was written (deploy/tencent/test-isolation.py repeats it):
--
--   1. Sign-up could join an existing company. handle_new_user() read the
--      company name and a tenant id from raw_user_meta_data, which is whatever
--      the person signing up sends, and put them in that company. The sign-up
--      form checks the name first, but the check only runs in the browser.
--   2. "Users can update own profile" has no column restriction, so anyone
--      signed in could PATCH their own profile to is_platform_admin = true (all
--      companies, all data) or to another company's tenant_id. A company's
--      admin could do the same to anyone in their company.
--   3. The enrollment-images storage policies applied to every role,
--      anonymous included, and checked nothing but the bucket: anyone holding
--      the public anon key could list, download, replace and delete every
--      company's face photos.
--   4. identify_face() and verify_face() are SECURITY DEFINER, callable by
--      anyone, and searched whatever tenant id they were given.
--   5. (create-user, in supabase/functions) put a new user in the caller's
--      company through user_metadata.tenant_id, which is what 1 stops
--      honouring. It now assigns the company itself, with the service role.
--
-- Not changed here, but worth a decision: tenant admins can upload to and
-- delete from the shared model-artifacts bucket (admin_upload_model_artifacts,
-- admin_delete_model_artifacts); tenant admins can edit their own tenant's
-- trial and status fields (tenant_admin_update_own); and a user can set their
-- own profiles.status.
--
-- To see who has platform-wide access on a server that ran the old schema:
--   select email, tenant_id from public.profiles where is_platform_admin;


-- ── 1. Sign-up creates a company; it never joins one ─────────
-- A public sign-up may name a company to create. A name that is taken is
-- refused (the sign-up fails and no user is created), and a tenant id in the
-- metadata is ignored. A user with no company name is a viewer with no
-- tenant, who sees nothing until an administrator puts them in one:
-- create-user does that, with the service role, after creating the user.
-- (GoTrue applies app_metadata after the insert, so the trigger cannot be
-- told "this one is trusted"; the assignment has to be a separate step.)
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  _company_name text;
  _normalized text;
  _tenant_id text;
BEGIN
  _company_name := trim(COALESCE(NEW.raw_user_meta_data->>'company_name', ''));
  _normalized := lower(regexp_replace(_company_name, '\s+', ' ', 'g'));

  INSERT INTO public.profiles (id, full_name, email)
  VALUES (
    NEW.id,
    COALESCE(NEW.raw_user_meta_data->>'full_name', ''),
    COALESCE(NEW.email, '')
  );

  IF _normalized = '' THEN
    INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, 'viewer');
  ELSE
    IF EXISTS (SELECT 1 FROM public.tenants WHERE normalized_company_name = _normalized) THEN
      RAISE EXCEPTION 'The company "%" is already registered. Ask its administrator to add you.', _company_name
        USING ERRCODE = 'unique_violation';
    END IF;
    _tenant_id := gen_random_uuid()::text;
    INSERT INTO public.tenants (id, company_name, normalized_company_name, created_by)
    VALUES (_tenant_id, _company_name, _normalized, NEW.id);
    UPDATE public.profiles SET tenant_id = _tenant_id WHERE id = NEW.id;
    INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, 'admin');
  END IF;

  RETURN NEW;
END;
$$;


-- ── 2. Nobody edits their own tenant or platform-admin flag ──
-- Requests that arrive through the database API run as anon or authenticated
-- (PostgREST switches to that role). They may not set tenant_id or
-- is_platform_admin on a profile: not on their own, not on a teammate's, not
-- a platform admin on anyone's. Everything that legitimately changes them
-- (sign-up, create-user, admin-actions) runs as the service role or inside the
-- SECURITY DEFINER sign-up trigger, and administrators connected to the
-- database run as themselves; none of those is anon or authenticated.
CREATE OR REPLACE FUNCTION public.guard_profile_privileges()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF current_user NOT IN ('anon', 'authenticated') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.tenant_id IS NOT NULL OR COALESCE(NEW.is_platform_admin, false) THEN
      RAISE EXCEPTION 'tenant_id and is_platform_admin cannot be set through the API'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.is_platform_admin IS DISTINCT FROM OLD.is_platform_admin THEN
    RAISE EXCEPTION 'tenant_id and is_platform_admin cannot be changed through the API'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS guard_profile_privileges ON public.profiles;
CREATE TRIGGER guard_profile_privileges
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_profile_privileges();


-- ── 3. Enrollment photos belong to their company ─────────────
-- Objects are named <tenant>/<person>/<file> and match-captures/<tenant>/<file>.
-- The console reads and writes them as the signed-in user; the edge functions
-- use the service role, which these policies do not apply to. A platform admin
-- reaches every company's. Names with a "." or ".." segment are refused, so a
-- path cannot climb out of the user's own folder.
CREATE OR REPLACE FUNCTION public.can_access_enrollment_object(_name text)
RETURNS boolean
LANGUAGE sql STABLE
SET search_path = public
AS $$
  SELECT auth.uid() IS NOT NULL
     AND _name !~ '(^|/)\.{1,2}(/|$)'
     AND (
       public.is_platform_admin(auth.uid())
       OR CASE WHEN split_part(_name, '/', 1) = 'match-captures'
               THEN split_part(_name, '/', 2)
               ELSE split_part(_name, '/', 1)
          END = public.get_user_tenant_id(auth.uid())
     );
$$;

DROP POLICY IF EXISTS enrollment_images_storage_select ON storage.objects;
DROP POLICY IF EXISTS enrollment_images_storage_insert ON storage.objects;
DROP POLICY IF EXISTS enrollment_images_storage_delete ON storage.objects;

CREATE POLICY enrollment_images_storage_select ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'enrollment-images' AND public.can_access_enrollment_object(name));
CREATE POLICY enrollment_images_storage_insert ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'enrollment-images' AND public.can_access_enrollment_object(name));
CREATE POLICY enrollment_images_storage_delete ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'enrollment-images' AND public.can_access_enrollment_object(name));


-- ── 4. Face search only inside the caller's company ──────────
-- identify_face and verify_face run with their owner's rights, so they must
-- check who is asking. Requests through the database API as anon or
-- authenticated may search their own company (a platform admin: any). The
-- service role, which the edge functions use, and administrators connected
-- directly are not API users and are trusted. (current_setting('role') is the
-- role PostgREST switched to; unlike current_user it survives SECURITY DEFINER.)
CREATE OR REPLACE FUNCTION public.caller_can_access_tenant(_tenant_id text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(current_setting('role', true), 'none') NOT IN ('anon', 'authenticated')
      OR (
        auth.uid() IS NOT NULL
        AND (public.is_platform_admin(auth.uid()) OR _tenant_id = public.get_user_tenant_id(auth.uid()))
      );
$$;

CREATE OR REPLACE FUNCTION public.identify_face(p_tenant_id text, p_embedding real[], p_threshold real DEFAULT 0.6, p_limit integer DEFAULT 5)
 RETURNS TABLE(person_id uuid, display_name text, tags text[], confidence real)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT public.caller_can_access_tenant(p_tenant_id) THEN
    RAISE EXCEPTION 'not allowed to search this tenant' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT
    fe.person_id,
    p.display_name,
    p.tags::text[],
    public.cosine_similarity(fe.embedding, p_embedding) AS confidence
  FROM public.face_embeddings fe
  JOIN public.persons p ON p.id = fe.person_id AND p.tenant_id = p_tenant_id
  WHERE fe.tenant_id = p_tenant_id
    AND fe.embedding IS NOT NULL
    AND array_length(fe.embedding, 1) = array_length(p_embedding, 1)
    AND public.cosine_similarity(fe.embedding, p_embedding) >= p_threshold
  ORDER BY confidence DESC
  LIMIT p_limit;
END;
$function$;

CREATE OR REPLACE FUNCTION public.verify_face(p_tenant_id text, p_person_id uuid, p_embedding real[], p_threshold real DEFAULT 0.6)
 RETURNS TABLE(matched boolean, confidence real, display_name text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  best_score real := 0;
  p_name text;
BEGIN
  IF NOT public.caller_can_access_tenant(p_tenant_id) THEN
    RAISE EXCEPTION 'not allowed to search this tenant' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT p.display_name INTO p_name FROM public.persons p WHERE p.id = p_person_id AND p.tenant_id = p_tenant_id;
  IF p_name IS NULL THEN
    RETURN QUERY SELECT false, 0::real, ''::text;
    RETURN;
  END IF;

  SELECT MAX(public.cosine_similarity(fe.embedding, p_embedding))
  INTO best_score
  FROM public.face_embeddings fe
  WHERE fe.person_id = p_person_id
    AND fe.tenant_id = p_tenant_id
    AND fe.embedding IS NOT NULL;

  IF best_score IS NULL THEN best_score := 0; END IF;

  RETURN QUERY SELECT (best_score >= p_threshold), best_score, p_name;
END;
$function$;
