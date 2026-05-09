# Cloudflare-Native VMS Cloud Relay

Replace the current Supabase Realtime + Edge Function video relay with a Cloudflare-native data plane modeled on Nx Witness / Milestone / Genetec. Supabase remains only for auth + Postgres metadata (gateways, cameras, sessions, audit). It is **never** in the video path.

## Target topology

```text
RTSP/ONVIF cams ─► Local Gateway (Edge Media Server)
                        │  outbound HTTPS/WSS only
                        ▼
              Cloudflare Tunnel ─► Cloudflare Worker (control plane)
                                            │
                                            ▼
                          Durable Object  (1 per camera_id)
                                  │  fan-out
                                  ▼
                          Browser viewers (WSS MJPEG → WebRTC later)
                                  │
                          R2 (snapshots, clips, diag frames)
```

Supabase Postgres still holds: `gateways`, `cameras`, `camera_stream_sessions`, `relay_viewer_sessions`, `stream_health_logs`, `stream_errors`, `camera_ip_change_events`, `relay_bandwidth_usage`, `relay_audit_logs`. Workers reach Postgres via PostgREST using a short-lived service token bound to a `relay_service` Postgres role.

## Components to build

### 1. Cloudflare Worker `relay-edge` (new, separate repo `cloudflare/relay-edge/`)
- Routes:
  - `POST /v1/gateway/register` — gateway exchanges paired token for short-lived gateway JWT (HS256, 1 h).
  - `WSS /v1/gateway/control` — persistent gateway control channel: heartbeats, command receipt (`STREAM_START`, `STREAM_STOP`), error reports.
  - `WSS /v1/gateway/ingest/:camera_id` — gateway pushes binary JPEG frames (length-prefixed) per camera; one socket per active camera.
  - `POST /v1/viewer/start` — browser asks for a stream; Worker validates Supabase JWT → tenant/branch/role/permission → mints **stream token** (JWT, 60 s, single-use refresh) and returns `{ ws_url, stream_token, do_id }`.
  - `WSS /v1/viewer/stream/:camera_id?token=…` — browser receives MJPEG frames.
  - `POST /v1/viewer/stop`, `GET /v1/viewer/status`.
  - `POST /v1/snapshot/:camera_id` — proxy to gateway via control channel; result stored in R2.
- All routes require WSS/HTTPS. CORS locked to known origins.

### 2. Durable Object `CameraRelay` (1 per `camera_id`)
State:
```
{ camera_id, gateway_id, tenant_id,
  ingest_socket, viewers:Map<id,WebSocket>,
  source_fps, relay_fps, last_frame_at, last_error,
  stream_status: idle|starting|rtsp_connected|frames_decoded|failed|stopping,
  failover_stage: main|sub|h264|mjpeg|snapshot,
  bytes_egress, frames_egress }
```
Behavior:
- First viewer → asks Worker to send `STREAM_START` to gateway over control WS, awaits `frames_decoded` before flipping status.
- Last viewer leaves → `STREAM_STOP`.
- Frame fan-out: on each ingest binary message, `for (v of viewers) v.send(frame)`. Drop frames per-viewer if `bufferedAmount > 1MB`.
- Health pulse every 5 s → write summary back to Postgres via Worker `flushHealth()`.
- Reject duplicate ingest sockets (one ingest per camera). Reject viewer if token tenant ≠ camera tenant.

### 3. Cloudflare Tunnel + Access
- Gateway runs `cloudflared` as a child process (managed by `gateway/service/tunnel.py`) exposing only `https://localhost:<gateway_port>` to a per-tenant hostname `gw-<gateway_id>.relay.ayonix.com` behind Cloudflare Access (service token).
- Used for LAN-mode bypass + secure control fetches; **not** for video fan-out.

### 4. Gateway changes (`gateway/service/relay/`)
- Remove `manager.py` HTTP POST to `relay-publish`.
- Add `tunnel.py` (cloudflared lifecycle), `control_ws.py` (persistent WSS to `/v1/gateway/control`, auto-reconnect with jitter), `ingest_ws.py` (per-camera WSS to `/v1/gateway/ingest/:id`, sends binary JPEG length-prefixed: `[u32 ts_ms][u32 seq][jpeg]`).
- `session_manager.py`: starts shared `FFmpegWorker` (already ref-counted), reports lifecycle (`rtsp_connected` once first packet arrives, `frames_decoded` once first JPEG produced, `failed` with code/message). Failover chain main→sub→h264→mjpeg→snapshot. Never silent.
- All RTSP URLs resolved from local SQLite registry. Cloud may only send `camera_id`.

### 5. Browser (`src/`)
- New `src/lib/relayClient.ts` (rewrite): talks to Cloudflare Worker, no Supabase channel.
- New `src/components/cameras/RelayPlayer.tsx` (rewrite): opens WSS to `/v1/viewer/stream/:id`, expects binary frames, renders to `<canvas>` via `createImageBitmap`. LAN-mode probe first (HEAD `https://gw-<id>.relay.ayonix.com/health` with Access service token-less browser flow → falls back to relay).
- `LiveGrid.tsx` toolbar already has Auto/LAN/Relay; extend with quality (sub/main), FPS, latency, gateway/relay/camera pill states, reconnect, diagnostics drawer with all fields listed in spec.
- Diagnostics drawer fields: gateway_id, tunnel status, relay session id, camera_id, codec, source_fps, browser_fps, bitrate, frame size, dropped, last decoded ts, last browser ts, last error.

### 6. Postgres migration
Add `relay_bandwidth_usage`, `relay_audit_logs`. Extend `gateways` with `tunnel_hostname`, `tunnel_status`, `cf_tunnel_id`. Extend `camera_stream_sessions` with `do_id`, `failover_stage` (already), `transport` (mjpeg-ws|webrtc|hls). RLS tenant-scoped. Service role `relay_service` with row-restricted policies for the Worker.

### 7. Decommission
- Delete `supabase/functions/relay-publish` and `supabase/functions/relay-control` after Worker is live.
- Delete Supabase Realtime channel usage in `relayClient.ts` / `RelayPlayer.tsx`.
- Keep DB tables — only the transport changes.

### 8. Camera registry safety (already partially done)
Enforce in code review:
- `cameras` rows mutated **only** by explicit `Add Camera` / `Add from Discovery` user actions.
- Discovery writes to `discovery_results` view only.
- IP-change detector inserts `camera_ip_change_events`; `IpChangeBanner` surfaces Keep / Update / Test.

## Phasing (ship incrementally)

| Phase | Scope | Est |
|---|---|---|
| 0 | DB migration (`relay_bandwidth_usage`, `relay_audit_logs`, gateways/sessions cols) | 0.5 d |
| 1 | Cloudflare Worker + Durable Object skeleton, gateway control WSS, viewer auth, MJPEG WSS fan-out | 2 d |
| 2 | Gateway `control_ws` + `ingest_ws` + cloudflared lifecycle; remove `relay-publish` POST path | 1.5 d |
| 3 | Browser `RelayPlayer` rewrite (binary WSS → canvas), diagnostics drawer | 1 d |
| 4 | LAN-mode probe via Cloudflare Tunnel hostname + Access; Auto-mode selector | 0.5 d |
| 5 | Snapshot endpoint + R2 storage; failover chain hardening; bandwidth metering + tier caps in Worker | 1 d |
| 6 | Delete Supabase Realtime path; acceptance tests (Dahua, Hikvision, ONVIF, NVR; multi-viewer; reconnect storm) | 0.5 d |
| 7 (later) | WebRTC transport via Cloudflare Calls, HLS playback for recordings | separate epic |

## Required from you (cannot proceed without)

1. **Cloudflare account** with Workers Paid plan (Durable Objects + WSS) and a zone (e.g. `relay.ayonix.com`).
2. **Cloudflare API token** with: Workers Scripts Edit, Durable Objects, R2, Tunnel, Access, DNS Edit on the zone. Stored as Lovable Cloud secret `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_ZONE_ID`.
3. **Tunnel strategy**: one shared `cloudflared` token rotated per gateway, **or** per-tenant tunnel? (Recommend per-gateway tunnel created on first heartbeat via API.)
4. Confirm `cloudflared` may be bundled into the gateway PyInstaller build (adds ~25 MB).
5. Confirm transport order: ship MJPEG-over-WSS first, WebRTC (Cloudflare Calls) in Phase 7.

## What does NOT change

- Supabase auth, RLS, tenancy, billing, Stripe, RBAC, license, enrollment, recognition, gateway packaging/installer, ONVIF/Dahua/Hik discovery — all untouched.
- Existing `FFmpegWorker` and `stream_manager.py` (LAN MJPEG endpoint) stay; they become the source for the new ingest WSS.

## Acceptance checklist (must all pass before closing)

- Remote browser on LTE views LAN Hikvision via Cloudflare with no port-forward.
- Two browsers on same camera = one FFmpeg worker (verify in `/v1/stream/stats`).
- Closing both viewers stops the worker within 10 s.
- Killing the gateway shows `Gateway: OFFLINE` in diagnostics within 15 s; no false "live".
- RTSP creds never appear in any browser network request or Worker log.
- `cameras.ip` not mutated by discovery — only via explicit Update IP click.
- H.265 camera triggers transcode failover to H.264/MJPEG; no black screen.
- Supabase Realtime channels show **zero** `cam:*` traffic after cutover.

---

**Reply `approve` to start Phase 0 (DB migration).** Or answer the 5 "Required from you" items inline and I'll proceed top-to-bottom.