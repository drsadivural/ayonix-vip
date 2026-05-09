
-- =========================================================================
-- Phase 0: Cloud Relay Streaming Architecture — Schema
-- =========================================================================

-- ---- Extend existing gateways ------------------------------------------------
ALTER TABLE public.gateways
  ADD COLUMN IF NOT EXISTS branch_id text,
  ADD COLUMN IF NOT EXISTS capabilities jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS public_status text NOT NULL DEFAULT 'unknown',
  ADD COLUMN IF NOT EXISTS relay_connected_at timestamptz;

-- ---- gateway_heartbeats ------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.gateway_heartbeats (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gateway_id uuid NOT NULL,
  tenant_id text NOT NULL,
  cpu_percent real,
  memory_percent real,
  active_streams int NOT NULL DEFAULT 0,
  active_viewers int NOT NULL DEFAULT 0,
  version text,
  metrics jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_gateway_heartbeats_gw_time
  ON public.gateway_heartbeats(gateway_id, created_at DESC);

ALTER TABLE public.gateway_heartbeats ENABLE ROW LEVEL SECURITY;
CREATE POLICY heartbeats_tenant_select ON public.gateway_heartbeats
  FOR SELECT USING (tenant_id = get_user_tenant_id(auth.uid()) OR is_platform_admin(auth.uid()));
CREATE POLICY heartbeats_admin_all ON public.gateway_heartbeats
  FOR ALL USING (is_platform_admin(auth.uid())) WITH CHECK (is_platform_admin(auth.uid()));

-- ---- camera_stream_sessions --------------------------------------------------
CREATE TABLE IF NOT EXISTS public.camera_stream_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id text NOT NULL,
  gateway_id uuid NOT NULL,
  camera_id uuid NOT NULL,
  quality text NOT NULL DEFAULT 'sub',         -- sub | main
  codec text,                                   -- h264 | h265 | mjpeg
  resolution text,
  fps int,
  bitrate_kbps int,
  status text NOT NULL DEFAULT 'starting',      -- starting | rtsp_connected | frames_decoded | failed | stopped
  failover_stage text NOT NULL DEFAULT 'main',  -- main | sub | h264 | mjpeg
  last_frame_at timestamptz,
  started_at timestamptz NOT NULL DEFAULT now(),
  stopped_at timestamptz,
  ref_count int NOT NULL DEFAULT 0,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_css_camera_active
  ON public.camera_stream_sessions(camera_id) WHERE stopped_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_css_tenant ON public.camera_stream_sessions(tenant_id);

ALTER TABLE public.camera_stream_sessions ENABLE ROW LEVEL SECURITY;
CREATE POLICY css_tenant_select ON public.camera_stream_sessions
  FOR SELECT USING (tenant_id = get_user_tenant_id(auth.uid()) OR is_platform_admin(auth.uid()));
CREATE POLICY css_admin_all ON public.camera_stream_sessions
  FOR ALL USING (is_platform_admin(auth.uid())) WITH CHECK (is_platform_admin(auth.uid()));

-- ---- relay_viewer_sessions ---------------------------------------------------
CREATE TABLE IF NOT EXISTS public.relay_viewer_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id text NOT NULL,
  user_id uuid NOT NULL,
  camera_id uuid NOT NULL,
  stream_session_id uuid,
  mode text NOT NULL DEFAULT 'relay',           -- lan | relay | auto
  client_ip text,
  user_agent text,
  bytes_sent bigint NOT NULL DEFAULT 0,
  frames_sent bigint NOT NULL DEFAULT 0,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_rvs_active ON public.relay_viewer_sessions(camera_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_rvs_tenant ON public.relay_viewer_sessions(tenant_id);

ALTER TABLE public.relay_viewer_sessions ENABLE ROW LEVEL SECURITY;
CREATE POLICY rvs_tenant_select ON public.relay_viewer_sessions
  FOR SELECT USING (tenant_id = get_user_tenant_id(auth.uid()) OR is_platform_admin(auth.uid()));
CREATE POLICY rvs_admin_all ON public.relay_viewer_sessions
  FOR ALL USING (is_platform_admin(auth.uid())) WITH CHECK (is_platform_admin(auth.uid()));

-- ---- stream_health_logs ------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.stream_health_logs (
  id bigserial PRIMARY KEY,
  tenant_id text NOT NULL,
  gateway_id uuid NOT NULL,
  camera_id uuid NOT NULL,
  stream_session_id uuid,
  source_fps real,
  decoded_fps real,
  delivered_fps real,
  bitrate_kbps int,
  latency_ms int,
  viewer_count int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_shl_camera_time ON public.stream_health_logs(camera_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shl_tenant_time ON public.stream_health_logs(tenant_id, created_at DESC);

ALTER TABLE public.stream_health_logs ENABLE ROW LEVEL SECURITY;
CREATE POLICY shl_tenant_select ON public.stream_health_logs
  FOR SELECT USING (tenant_id = get_user_tenant_id(auth.uid()) OR is_platform_admin(auth.uid()));
CREATE POLICY shl_admin_all ON public.stream_health_logs
  FOR ALL USING (is_platform_admin(auth.uid())) WITH CHECK (is_platform_admin(auth.uid()));

-- ---- stream_errors -----------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.stream_errors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id text NOT NULL,
  gateway_id uuid,
  camera_id uuid NOT NULL,
  stream_session_id uuid,
  severity text NOT NULL DEFAULT 'error',    -- info | warning | error | fatal
  source text NOT NULL DEFAULT 'gateway',    -- gateway | relay | browser
  code text,
  message text NOT NULL,
  context jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_se_camera_time ON public.stream_errors(camera_id, created_at DESC);

ALTER TABLE public.stream_errors ENABLE ROW LEVEL SECURITY;
CREATE POLICY se_tenant_select ON public.stream_errors
  FOR SELECT USING (tenant_id = get_user_tenant_id(auth.uid()) OR is_platform_admin(auth.uid()));
CREATE POLICY se_admin_all ON public.stream_errors
  FOR ALL USING (is_platform_admin(auth.uid())) WITH CHECK (is_platform_admin(auth.uid()));

-- ---- camera_ip_change_events -------------------------------------------------
CREATE TABLE IF NOT EXISTS public.camera_ip_change_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id text NOT NULL,
  camera_id uuid NOT NULL,
  gateway_id uuid,
  old_ip text NOT NULL,
  new_ip text NOT NULL,
  matched_by text NOT NULL DEFAULT 'serial',   -- serial | mac | xaddr
  detected_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolution text,                              -- keep | update | dismissed
  resolved_by uuid,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_ipchg_open ON public.camera_ip_change_events(camera_id) WHERE resolved_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_ipchg_tenant ON public.camera_ip_change_events(tenant_id);

ALTER TABLE public.camera_ip_change_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY ipchg_tenant_select ON public.camera_ip_change_events
  FOR SELECT USING (tenant_id = get_user_tenant_id(auth.uid()) OR is_platform_admin(auth.uid()));
CREATE POLICY ipchg_admin_resolve ON public.camera_ip_change_events
  FOR UPDATE USING (
    has_role(auth.uid(), 'admin'::app_role) AND tenant_id = get_user_tenant_id(auth.uid())
  );
CREATE POLICY ipchg_platform_admin_all ON public.camera_ip_change_events
  FOR ALL USING (is_platform_admin(auth.uid())) WITH CHECK (is_platform_admin(auth.uid()));
