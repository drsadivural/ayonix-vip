CREATE UNIQUE INDEX IF NOT EXISTS cameras_gateway_id_name_uniq
  ON public.cameras (gateway_id, name)
  WHERE gateway_id IS NOT NULL;