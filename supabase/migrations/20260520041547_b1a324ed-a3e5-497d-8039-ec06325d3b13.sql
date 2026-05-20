
-- watchlist_items
CREATE TABLE public.watchlist_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id text NOT NULL,
  person_id uuid NOT NULL,
  enrollment_id uuid,
  created_by uuid,
  status text NOT NULL DEFAULT 'active',
  cooldown_seconds integer NOT NULL DEFAULT 300,
  last_alert_sent_at timestamptz,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, person_id, enrollment_id)
);
CREATE INDEX idx_watchlist_items_tenant_person ON public.watchlist_items(tenant_id, person_id);

ALTER TABLE public.watchlist_items ENABLE ROW LEVEL SECURITY;

CREATE POLICY watchlist_items_tenant_select ON public.watchlist_items
  FOR SELECT USING (tenant_id = get_user_tenant_id(auth.uid()) OR is_platform_admin(auth.uid()));
CREATE POLICY watchlist_items_tenant_insert ON public.watchlist_items
  FOR INSERT WITH CHECK (tenant_id = get_user_tenant_id(auth.uid()) OR is_platform_admin(auth.uid()));
CREATE POLICY watchlist_items_tenant_update ON public.watchlist_items
  FOR UPDATE USING (tenant_id = get_user_tenant_id(auth.uid()) OR is_platform_admin(auth.uid()));
CREATE POLICY watchlist_items_tenant_delete ON public.watchlist_items
  FOR DELETE USING (tenant_id = get_user_tenant_id(auth.uid()) OR is_platform_admin(auth.uid()));

CREATE TRIGGER trg_watchlist_items_updated
  BEFORE UPDATE ON public.watchlist_items
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- watchlist_alert_channels
CREATE TABLE public.watchlist_alert_channels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  watchlist_item_id uuid NOT NULL REFERENCES public.watchlist_items(id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN ('email','http','whatsapp')),
  enabled boolean NOT NULL DEFAULT true,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_watchlist_channels_item ON public.watchlist_alert_channels(watchlist_item_id);

ALTER TABLE public.watchlist_alert_channels ENABLE ROW LEVEL SECURITY;

CREATE POLICY watchlist_channels_tenant_all ON public.watchlist_alert_channels
  FOR ALL USING (
    watchlist_item_id IN (SELECT id FROM public.watchlist_items WHERE tenant_id = get_user_tenant_id(auth.uid()))
    OR is_platform_admin(auth.uid())
  ) WITH CHECK (
    watchlist_item_id IN (SELECT id FROM public.watchlist_items WHERE tenant_id = get_user_tenant_id(auth.uid()))
    OR is_platform_admin(auth.uid())
  );

CREATE TRIGGER trg_watchlist_channels_updated
  BEFORE UPDATE ON public.watchlist_alert_channels
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- watchlist_alert_logs
CREATE TABLE public.watchlist_alert_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  watchlist_item_id uuid NOT NULL REFERENCES public.watchlist_items(id) ON DELETE CASCADE,
  channel_type text NOT NULL,
  status text NOT NULL CHECK (status IN ('success','failed')),
  request_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  response_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_watchlist_logs_item_time ON public.watchlist_alert_logs(watchlist_item_id, created_at DESC);

ALTER TABLE public.watchlist_alert_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY watchlist_logs_tenant_select ON public.watchlist_alert_logs
  FOR SELECT USING (
    watchlist_item_id IN (SELECT id FROM public.watchlist_items WHERE tenant_id = get_user_tenant_id(auth.uid()))
    OR is_platform_admin(auth.uid())
  );
CREATE POLICY watchlist_logs_tenant_insert ON public.watchlist_alert_logs
  FOR INSERT WITH CHECK (
    watchlist_item_id IN (SELECT id FROM public.watchlist_items WHERE tenant_id = get_user_tenant_id(auth.uid()))
    OR is_platform_admin(auth.uid())
  );
