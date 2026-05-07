
ALTER TABLE public.cameras
  ADD COLUMN IF NOT EXISTS parent_camera_id uuid NULL,
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'CAMERA',
  ADD COLUMN IF NOT EXISTS vendor text,
  ADD COLUMN IF NOT EXISTS model text,
  ADD COLUMN IF NOT EXISTS mac text,
  ADD COLUMN IF NOT EXISTS serial text,
  ADD COLUMN IF NOT EXISTS firmware text,
  ADD COLUMN IF NOT EXISTS channel_number integer,
  ADD COLUMN IF NOT EXISTS substream_url text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'cameras_kind_check'
  ) THEN
    ALTER TABLE public.cameras
      ADD CONSTRAINT cameras_kind_check
      CHECK (kind IN ('NVR','CAMERA','WEBCAM'));
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'cameras_parent_fk'
  ) THEN
    ALTER TABLE public.cameras
      ADD CONSTRAINT cameras_parent_fk
      FOREIGN KEY (parent_camera_id) REFERENCES public.cameras(id) ON DELETE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS cameras_tenant_parent_idx
  ON public.cameras (tenant_id, parent_camera_id);

CREATE INDEX IF NOT EXISTS cameras_tenant_kind_idx
  ON public.cameras (tenant_id, kind);
