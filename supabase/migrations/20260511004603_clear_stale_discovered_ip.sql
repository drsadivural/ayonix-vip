-- Clear stale `discovered_ip` flags caused by ambiguous name-based matching
-- in the gateway camera upsert path. The fix in the edge function now
-- matches by mac/serial/xaddr first, so these false IP-change banners
-- should not reappear.
UPDATE public.cameras
SET discovered_ip = NULL, discovered_ip_at = NULL
WHERE discovered_ip IS NOT NULL;
