
-- Gateways table
CREATE TABLE public.gateways (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT 'Unnamed Gateway',
  os TEXT,
  version TEXT,
  status TEXT NOT NULL DEFAULT 'OFFLINE',
  last_seen_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.gateways ENABLE ROW LEVEL SECURITY;
CREATE POLICY "gateways_select" ON public.gateways FOR SELECT USING (true);
CREATE POLICY "gateways_insert" ON public.gateways FOR INSERT WITH CHECK (true);
CREATE POLICY "gateways_update" ON public.gateways FOR UPDATE USING (true);
CREATE POLICY "gateways_delete" ON public.gateways FOR DELETE USING (true);

-- Gateway tokens table
CREATE TABLE public.gateway_tokens (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  gateway_id UUID NOT NULL REFERENCES public.gateways(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.gateway_tokens ENABLE ROW LEVEL SECURITY;
CREATE POLICY "gateway_tokens_select" ON public.gateway_tokens FOR SELECT USING (true);
CREATE POLICY "gateway_tokens_insert" ON public.gateway_tokens FOR INSERT WITH CHECK (true);
CREATE POLICY "gateway_tokens_update" ON public.gateway_tokens FOR UPDATE USING (true);

-- Pairing codes table
CREATE TABLE public.pairing_codes (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  code TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  claimed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.pairing_codes ENABLE ROW LEVEL SECURITY;
CREATE POLICY "pairing_codes_select" ON public.pairing_codes FOR SELECT USING (true);
CREATE POLICY "pairing_codes_insert" ON public.pairing_codes FOR INSERT WITH CHECK (true);
CREATE POLICY "pairing_codes_update" ON public.pairing_codes FOR UPDATE USING (true);

-- Gateway commands table (polling-based command queue)
CREATE TABLE public.gateway_commands (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  gateway_id UUID NOT NULL REFERENCES public.gateways(id) ON DELETE CASCADE,
  command_type TEXT NOT NULL,
  params JSONB NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'PENDING',
  result JSONB,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.gateway_commands ENABLE ROW LEVEL SECURITY;
CREATE POLICY "gateway_commands_select" ON public.gateway_commands FOR SELECT USING (true);
CREATE POLICY "gateway_commands_insert" ON public.gateway_commands FOR INSERT WITH CHECK (true);
CREATE POLICY "gateway_commands_update" ON public.gateway_commands FOR UPDATE USING (true);

-- Add gateway_id to cameras table
ALTER TABLE public.cameras ADD COLUMN IF NOT EXISTS gateway_id UUID REFERENCES public.gateways(id);

-- Triggers for updated_at
CREATE TRIGGER update_gateways_updated_at BEFORE UPDATE ON public.gateways FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE TRIGGER update_gateway_commands_updated_at BEFORE UPDATE ON public.gateway_commands FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
