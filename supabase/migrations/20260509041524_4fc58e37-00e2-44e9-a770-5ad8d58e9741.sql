
-- Phase 0: Cloudflare relay tables and column extensions

ALTER TABLE public.gateways
  ADD COLUMN IF NOT EXISTS cf_tunnel_id text,
  ADD COLUMN IF NOT EXISTS tunnel_hostname text,
  ADD COLUMN IF NOT EXISTS tunnel_status text DEFAULT 'unknown';

ALTER TABLE public.camera_stream_sessions
  ADD COLUMN IF NOT EXISTS do_id text,
  ADD COLUMN IF NOT EXISTS transport text DEFAULT 'mjpeg-ws';

CREATE TABLE IF NOT EXISTS public.relay_bandwidth_usage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id text NOT NULL,
  day date NOT NULL DEFAULT (now() AT TIME ZONE 'utc')::date,
  bytes_egress bigint NOT NULL DEFAULT 0,
  frames_egress bigint NOT NULL DEFAULT 0,
  viewer_seconds bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, day)
);
CREATE INDEX IF NOT EXISTS idx_relay_bw_tenant_day ON public.relay_bandwidth_usage(tenant_id, day DESC);
ALTER TABLE public.relay_bandwidth_usage ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant read bw" ON public.relay_bandwidth_usage FOR SELECT
  USING (tenant_id = public.get_user_tenant_id(auth.uid()) OR public.is_platform_admin(auth.uid()));

CREATE TABLE IF NOT EXISTS public.relay_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id text,
  gateway_id uuid,
  camera_id uuid,
  user_id uuid,
  action text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok',
  ip inet,
  user_agent text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_relay_audit_tenant_time ON public.relay_audit_logs(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_relay_audit_camera ON public.relay_audit_logs(camera_id, created_at DESC);
ALTER TABLE public.relay_audit_logs ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant read audit" ON public.relay_audit_logs FOR SELECT
  USING (tenant_id = public.get_user_tenant_id(auth.uid()) OR public.is_platform_admin(auth.uid()));
