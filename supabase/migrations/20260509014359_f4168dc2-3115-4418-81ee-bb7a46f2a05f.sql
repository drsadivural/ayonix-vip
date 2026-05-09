ALTER TABLE public.cameras
  ADD COLUMN IF NOT EXISTS discovered_ip text,
  ADD COLUMN IF NOT EXISTS discovered_ip_at timestamp with time zone;