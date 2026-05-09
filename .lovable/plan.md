# Cloudflare-Native VMS Cloud Relay — STATUS

## Shipped (this session)
- **DB**: `relay_bandwidth_usage`, `relay_audit_logs`; gateways +`cf_tunnel_id`/`tunnel_hostname`/`tunnel_status`; camera_stream_sessions +`do_id`/`transport`.
- **Worker**: `cloudflare/relay-edge/` — Worker + `CameraRelay` Durable Object, binary JPEG fan-out, viewer/start mints HMAC stream token, gateway/control + gateway/ingest WSS, R2 binding for snapshots, CORS allowlist.
- **Gateway**: `gateway/service/relay/control_ws.py` (persistent control WSS + heartbeat + STREAM_START/STOP dispatcher), `gateway/service/relay/ingest_ws.py` (per-camera binary frame pusher), wired into lifespan + pair flow.
- **Browser**: `src/lib/relayClient.ts` (CF Worker REST + binary WSS), `src/components/cameras/RelayPlayer.tsx` (canvas render via createImageBitmap, full diagnostics drawer, reconnect button, FPS/latency/drops/reconnects).
- **Removed**: `gateway/service/relay/manager.py`, `supabase/functions/relay-publish`, `supabase/functions/relay-control`. Supabase Realtime path is fully gone.

## You must do (one-time deploy)
1. `cd cloudflare/relay-edge && npm install`
2. `npx wrangler login`
3. `npx wrangler r2 bucket create ayonix-relay-snapshots`
4. `npx wrangler secret put SUPABASE_URL` (https://uixndefeaygcalhomppw.supabase.co)
5. `npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY`
6. `npx wrangler secret put SUPABASE_ANON_KEY`
7. `npx wrangler secret put RELAY_JWT_SECRET` (use the value already set in Lovable secrets)
8. Edit `wrangler.toml` → uncomment `routes` → set `relay.<your-zone>` from `CLOUDFLARE_RELAY_ZONE`
9. `npx wrangler deploy`
10. In the browser app: open DevTools → `localStorage.setItem('ayonix.relayWorkerUrl','https://relay.<your-zone>')` (or set `VITE_RELAY_WORKER_URL` build secret).
11. Restart paired gateway → it auto-connects to the Worker.

## Phase 7 (later)
- Bundle `cloudflared` + LAN-mode probe via Cloudflare Tunnel hostname.
- WebRTC transport via Cloudflare Calls (replaces MJPEG-over-WSS for low-latency live).
- HLS for recording playback.
- Tier-based bandwidth caps enforced inside the Worker (table is in place; enforcement TBD).

## Acceptance (run after deploy)
- [ ] `curl https://<worker>/health` → `{ ok: true }`
- [ ] Paired gateway shows `gateways.public_status='online'` within 5 s of start.
- [ ] Live View on remote browser renders first frame within 3 s; no false "live".
- [ ] Two browser tabs on same camera = one FFmpeg worker on gateway (`/v1/stream/stats`).
- [ ] Closing both tabs → STREAM_STOP arrives at gateway within 5 s.
- [ ] Killing gateway → diagnostics drawer flips to `Gateway: —` within 15 s.
- [ ] Network tab shows zero `realtime/v1/...` traffic for `cam:*` channels.
- [ ] Browser network calls never include RTSP URLs/credentials.
