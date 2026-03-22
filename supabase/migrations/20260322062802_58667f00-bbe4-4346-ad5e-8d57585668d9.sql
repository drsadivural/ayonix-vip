
ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS is_trial boolean NOT NULL DEFAULT false;
ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS trial_expires_at timestamp with time zone;
ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS trial_started_at timestamp with time zone;
