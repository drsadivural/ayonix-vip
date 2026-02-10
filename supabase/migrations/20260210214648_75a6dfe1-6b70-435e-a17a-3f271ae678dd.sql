
-- Add xaddr column to cameras for ONVIF device address
ALTER TABLE public.cameras ADD COLUMN IF NOT EXISTS xaddr TEXT;
