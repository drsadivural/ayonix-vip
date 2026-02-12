
-- Add new person profile fields
ALTER TABLE public.persons
  ADD COLUMN IF NOT EXISTS surname text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS email text DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS phone text DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS notes text DEFAULT NULL;
