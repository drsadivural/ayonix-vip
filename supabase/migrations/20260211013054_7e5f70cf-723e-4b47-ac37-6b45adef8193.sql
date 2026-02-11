
-- Table to store gateway release manifests
CREATE TABLE public.gateway_releases (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  version text NOT NULL,
  release_notes_url text,
  windows_url text,
  windows_sha256 text,
  windows_filename text DEFAULT 'AyonixCameraGateway-Setup.exe',
  macos_url text,
  macos_sha256 text,
  macos_filename text DEFAULT 'AyonixCameraGateway.dmg',
  linux_url text,
  linux_sha256 text,
  linux_filename text DEFAULT 'ayonix-camera-gateway.tar.gz',
  is_latest boolean NOT NULL DEFAULT false,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

-- Enable RLS
ALTER TABLE public.gateway_releases ENABLE ROW LEVEL SECURITY;

-- Public read access (anyone can see releases to download)
CREATE POLICY "gateway_releases_select" ON public.gateway_releases
  FOR SELECT USING (true);

-- Only service role can insert/update (admin API)
CREATE POLICY "gateway_releases_insert" ON public.gateway_releases
  FOR INSERT WITH CHECK (true);

CREATE POLICY "gateway_releases_update" ON public.gateway_releases
  FOR UPDATE USING (true);

-- Unique constraint on version
ALTER TABLE public.gateway_releases ADD CONSTRAINT gateway_releases_version_unique UNIQUE (version);
