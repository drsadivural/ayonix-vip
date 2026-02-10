
-- Enums
CREATE TYPE public.camera_type AS ENUM ('ONVIF', 'RTSP');
CREATE TYPE public.camera_status AS ENUM ('ONLINE', 'OFFLINE', 'ERROR', 'UNKNOWN');
CREATE TYPE public.enrollment_source AS ENUM ('UPLOAD', 'CAMERA_CAPTURE');
CREATE TYPE public.person_tag AS ENUM ('Employee', 'VIP', 'Visitor', 'Blacklist');

-- Cameras
CREATE TABLE public.cameras (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  type public.camera_type NOT NULL DEFAULT 'RTSP',
  ip TEXT,
  port INTEGER DEFAULT 80,
  onvif_username TEXT,
  onvif_password TEXT,
  rtsp_url TEXT,
  status public.camera_status NOT NULL DEFAULT 'UNKNOWN',
  resolution TEXT DEFAULT '1080p',
  fps INTEGER DEFAULT 30,
  last_seen_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.cameras ENABLE ROW LEVEL SECURITY;

CREATE POLICY "cameras_select" ON public.cameras FOR SELECT USING (true);
CREATE POLICY "cameras_insert" ON public.cameras FOR INSERT WITH CHECK (true);
CREATE POLICY "cameras_update" ON public.cameras FOR UPDATE USING (true);
CREATE POLICY "cameras_delete" ON public.cameras FOR DELETE USING (true);

-- Persons
CREATE TABLE public.persons (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  external_id TEXT,
  tags public.person_tag[] DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.persons ENABLE ROW LEVEL SECURITY;

CREATE POLICY "persons_select" ON public.persons FOR SELECT USING (true);
CREATE POLICY "persons_insert" ON public.persons FOR INSERT WITH CHECK (true);
CREATE POLICY "persons_update" ON public.persons FOR UPDATE USING (true);
CREATE POLICY "persons_delete" ON public.persons FOR DELETE USING (true);

-- Enrollment Images
CREATE TABLE public.enrollment_images (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL,
  person_id UUID NOT NULL REFERENCES public.persons(id) ON DELETE CASCADE,
  source public.enrollment_source NOT NULL DEFAULT 'UPLOAD',
  camera_id UUID REFERENCES public.cameras(id) ON DELETE SET NULL,
  image_url TEXT NOT NULL,
  quality_score REAL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.enrollment_images ENABLE ROW LEVEL SECURITY;

CREATE POLICY "enrollment_images_select" ON public.enrollment_images FOR SELECT USING (true);
CREATE POLICY "enrollment_images_insert" ON public.enrollment_images FOR INSERT WITH CHECK (true);
CREATE POLICY "enrollment_images_delete" ON public.enrollment_images FOR DELETE USING (true);

-- Face Embeddings (stub)
CREATE TABLE public.face_embeddings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL,
  person_id UUID NOT NULL REFERENCES public.persons(id) ON DELETE CASCADE,
  embedding REAL[] DEFAULT '{}',
  model_version TEXT DEFAULT 'arcface-v1.0',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.face_embeddings ENABLE ROW LEVEL SECURITY;

CREATE POLICY "face_embeddings_select" ON public.face_embeddings FOR SELECT USING (true);
CREATE POLICY "face_embeddings_insert" ON public.face_embeddings FOR INSERT WITH CHECK (true);

-- Event Log (stub)
CREATE TABLE public.event_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  camera_id UUID REFERENCES public.cameras(id) ON DELETE SET NULL,
  person_id UUID REFERENCES public.persons(id) ON DELETE SET NULL,
  details JSONB DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.event_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "event_logs_select" ON public.event_logs FOR SELECT USING (true);
CREATE POLICY "event_logs_insert" ON public.event_logs FOR INSERT WITH CHECK (true);

-- Updated_at triggers
CREATE OR REPLACE FUNCTION public.update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = public;

CREATE TRIGGER update_cameras_updated_at BEFORE UPDATE ON public.cameras FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE TRIGGER update_persons_updated_at BEFORE UPDATE ON public.persons FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Storage bucket for enrollment images
INSERT INTO storage.buckets (id, name, public) VALUES ('enrollment-images', 'enrollment-images', true);

CREATE POLICY "enrollment_images_storage_select" ON storage.objects FOR SELECT USING (bucket_id = 'enrollment-images');
CREATE POLICY "enrollment_images_storage_insert" ON storage.objects FOR INSERT WITH CHECK (bucket_id = 'enrollment-images');
CREATE POLICY "enrollment_images_storage_delete" ON storage.objects FOR DELETE USING (bucket_id = 'enrollment-images');

-- Indexes
CREATE INDEX idx_cameras_tenant ON public.cameras(tenant_id);
CREATE INDEX idx_persons_tenant ON public.persons(tenant_id);
CREATE INDEX idx_enrollment_images_person ON public.enrollment_images(person_id);
CREATE INDEX idx_event_logs_tenant ON public.event_logs(tenant_id);
