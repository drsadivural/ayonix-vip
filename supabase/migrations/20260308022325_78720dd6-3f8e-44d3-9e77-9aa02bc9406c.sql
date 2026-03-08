
-- Add new columns to model_registry for unified face+LLM support
ALTER TABLE public.model_registry
  ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'face',
  ADD COLUMN IF NOT EXISTS provider_type text,
  ADD COLUMN IF NOT EXISTS model_work_type text,
  ADD COLUMN IF NOT EXISTS source_mode text NOT NULL DEFAULT 'offline',
  ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS artifact_url text,
  ADD COLUMN IF NOT EXISTS artifact_filename text,
  ADD COLUMN IF NOT EXISTS config_json jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS validation_status text NOT NULL DEFAULT 'validated',
  ADD COLUMN IF NOT EXISTS created_by uuid,
  ADD COLUMN IF NOT EXISTS updated_by uuid,
  ADD COLUMN IF NOT EXISTS tenant_id text;

-- Add unique constraint for model_assignments upsert
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'model_assignments_scope_task_unique'
  ) THEN
    ALTER TABLE public.model_assignments
    ADD CONSTRAINT model_assignments_scope_task_unique
    UNIQUE (scope_type, scope_id, task_type);
  END IF;
END $$;

-- Create model_secrets table for LLM API keys
CREATE TABLE IF NOT EXISTS public.model_secrets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  model_id uuid NOT NULL REFERENCES public.model_registry(id) ON DELETE CASCADE,
  secret_name text NOT NULL,
  encrypted_value text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(model_id, secret_name)
);

ALTER TABLE public.model_secrets ENABLE ROW LEVEL SECURITY;

CREATE POLICY "platform_admin_manage_secrets" ON public.model_secrets
FOR ALL TO authenticated
USING (is_platform_admin(auth.uid()));

CREATE POLICY "tenant_admin_read_own_model_secrets" ON public.model_secrets
FOR SELECT TO authenticated
USING (
  has_role(auth.uid(), 'admin'::app_role) AND
  model_id IN (
    SELECT id FROM public.model_registry
    WHERE tenant_id = get_user_tenant_id(auth.uid()) OR tenant_id IS NULL
  )
);

-- Storage bucket for model artifacts (offline ONNX uploads)
INSERT INTO storage.buckets (id, name, public)
VALUES ('model-artifacts', 'model-artifacts', false)
ON CONFLICT (id) DO NOTHING;

-- Storage policies for model-artifacts bucket
CREATE POLICY "admin_upload_model_artifacts" ON storage.objects
FOR INSERT TO authenticated
WITH CHECK (
  bucket_id = 'model-artifacts' AND
  (is_platform_admin(auth.uid()) OR has_role(auth.uid(), 'admin'::app_role))
);

CREATE POLICY "authenticated_read_model_artifacts" ON storage.objects
FOR SELECT TO authenticated
USING (bucket_id = 'model-artifacts');

CREATE POLICY "admin_delete_model_artifacts" ON storage.objects
FOR DELETE TO authenticated
USING (
  bucket_id = 'model-artifacts' AND
  (is_platform_admin(auth.uid()) OR has_role(auth.uid(), 'admin'::app_role))
);
