
-- Create verification_logs table for logging all verification/identification results
CREATE TABLE public.verification_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id text NOT NULL,
  camera_id uuid REFERENCES public.cameras(id) ON DELETE SET NULL,
  person_id uuid REFERENCES public.persons(id) ON DELETE SET NULL,
  mode text NOT NULL DEFAULT 'identify' CHECK (mode IN ('verify', 'identify')),
  confidence real NOT NULL DEFAULT 0,
  matched boolean NOT NULL DEFAULT false,
  embedding real[] NULL,
  thumbnail_url text NULL,
  metadata jsonb NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.verification_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "verification_logs_select" ON public.verification_logs FOR SELECT USING (true);
CREATE POLICY "verification_logs_insert" ON public.verification_logs FOR INSERT WITH CHECK (true);

CREATE INDEX idx_verification_logs_tenant ON public.verification_logs(tenant_id);
CREATE INDEX idx_verification_logs_person ON public.verification_logs(person_id);
CREATE INDEX idx_verification_logs_camera ON public.verification_logs(camera_id);
CREATE INDEX idx_verification_logs_created ON public.verification_logs(created_at DESC);

-- Add a cosine similarity function for face embedding comparison
CREATE OR REPLACE FUNCTION public.cosine_similarity(a real[], b real[])
RETURNS real
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
DECLARE
  dot real := 0;
  norm_a real := 0;
  norm_b real := 0;
  i int;
BEGIN
  IF array_length(a, 1) IS NULL OR array_length(b, 1) IS NULL OR array_length(a, 1) != array_length(b, 1) THEN
    RETURN 0;
  END IF;
  FOR i IN 1..array_length(a, 1) LOOP
    dot := dot + a[i] * b[i];
    norm_a := norm_a + a[i] * a[i];
    norm_b := norm_b + b[i] * b[i];
  END LOOP;
  IF norm_a = 0 OR norm_b = 0 THEN RETURN 0; END IF;
  RETURN dot / (sqrt(norm_a) * sqrt(norm_b));
END;
$$;

-- Add a function for 1:N identification - find top matches
CREATE OR REPLACE FUNCTION public.identify_face(
  p_tenant_id text,
  p_embedding real[],
  p_threshold real DEFAULT 0.6,
  p_limit int DEFAULT 5
)
RETURNS TABLE(person_id uuid, display_name text, tags text[], confidence real)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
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
$$;

-- Add a function for 1:1 verification
CREATE OR REPLACE FUNCTION public.verify_face(
  p_tenant_id text,
  p_person_id uuid,
  p_embedding real[],
  p_threshold real DEFAULT 0.6
)
RETURNS TABLE(matched boolean, confidence real, display_name text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  best_score real := 0;
  p_name text;
BEGIN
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
$$;
