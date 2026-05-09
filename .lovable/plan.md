## Cloud Relay Streaming Architecture — Phased Build

This is a multi-day, multi-component effort. Below is the build plan in shippable phases. Each phase is independently testable and leaves the system in a working state. **I'll wait for your approval before starting Phase 1.**

```text
RTSP Cameras / NVR
        │
        ▼
┌──────────────────────┐
│  Local Gateway       │  (already exists — Python/FastAPI + ffmpeg fan-out)
│  Edge Media Server   │
└──────┬───────────────┘
       │ outbound WSS only (no port-forward, no public IP)
       ▼
┌──────────────────────┐
│  Cloud Relay Broker  │  (NEW — Supabase Edge Function + Postgres session store)
│  Auth + fan-out      │
└──────┬───────────────┘
       │ WSS (JWT-auth'd)
       ▼
┌──────────────────────┐
│  Browser Client      │  (existing React app — new RelayPlayer component)
│  MJPEG → <canvas>    │
└──────────────────────┘
```

### Phase 0 — Database & contracts (≈1 hr)
New tables, RLS, and TypeScript types shared across gateway, relay, and browser.

- `gateways` — extend existing table with `capabilities jsonb`, `branch_id`, `public_status`
- `gateway_heartbeats` — rolling 24h, last_seen + metrics
- `camera_stream_sessions` — one row per active source stream (gateway side)
- `relay_viewer_sessions` — one row per browser viewer
- `stream_health_logs` — fps/bitrate/latency timeseries (sampled 1/10s)
- `stream_errors` — last N errors per camera with severity
- `camera_ip_change_events` — discovery-detected IP changes awaiting operator decision

RLS: all scoped by `tenant_id`; relay-broker uses service role only.

### Phase 1 — Cloud Relay Broker (≈1 day)
New Edge Function `relay-broker` (WebSocket upgrade) with two endpoints:
- `/gateway` — gateway opens persistent WSS, authenticates via gateway token, sends heartbeats, receives stream-start/stop commands, pushes binary JPEG frames tagged `{session_id, seq, ts, frame}`.
- `/viewer` — browser opens WSS with user JWT, requests `{camera_id, quality}`. Broker resolves camera→gateway, checks permission, asks gateway to start stream if not running, fans frames out to viewer.

Reference-counted sessions: stream stops when last viewer disconnects + 10s grace. Per-tenant bandwidth metering writes to `stream_health_logs`.

Tech notes: Supabase Edge Functions support Deno WebSocket upgrade. Frames travel as binary WS messages (≤256 KB each — sub-stream JPEGs are 30–80 KB, well under limit).

### Phase 2 — Gateway relay client (≈1 day)
New module `gateway/service/relay/`:
- `client.py` — outbound WSS to broker with exponential reconnect, heartbeat every 10s.
- `session_manager.py` — handles `stream.start`/`stream.stop` commands, spins up `FFmpegWorker` (already exists), validates first decoded frame before reporting `RTSP_CONNECTED`, then reports `FRAMES_DECODED` once jpegs are flowing.
- Pushes frames to broker as binary WS messages with session header.
- FFmpeg flags upgraded to your spec (`-analyzeduration`, `-probesize`, `-max_delay`).
- **Failover chain per camera**: main → sub → H.264-forced → MJPEG. Each attempt logged to `stream_errors`. No silent black screens.

### Phase 3 — Browser RelayPlayer + Auto Mode (≈½ day)
New `src/components/cameras/RelayPlayer.tsx`:
- `mode = "auto" | "lan" | "relay"` per camera.
- Auto: tries `https://<gateway-lan-url>/v1/stream/...` with 1.5s timeout; on fail, opens WSS to relay broker.
- Decodes binary JPEG frames onto `<canvas>` (no `<img>` MJPEG dependency for relay path).
- Real status panel separating: `Gateway Online`, `Relay Connected`, `RTSP Connected`, `Frames Decoded (fps)`, `Browser FPS`, `Latency`, `Mode`, `Reconnects`, `Last Error`.
- Buttons: Test Local, Test Relay, Restart Stream, View Diagnostics.

### Phase 4 — Camera safety rules (≈2 hrs)
- Discovery results no longer auto-promote into `cameras` table — they live in a transient `discovery_results` view only.
- Saved camera `ip` field never overwritten by background discovery.
- When discovery sees a known serial/MAC at a different IP → insert `camera_ip_change_events` row → banner in Cameras page with **Keep Existing / Update IP / Test Stream** buttons (banner component already partially exists in `IpChangeBanner.tsx`, will be wired up).

### Phase 5 — Hardening & acceptance (≈½ day)
- Multi-viewer test (2 browsers, same camera, single ffmpeg)
- Reconnect storm test
- Codec coverage: H.264, H.265, MJPEG; Dahua, Hikvision, ONVIF
- Bandwidth cap enforcement per tenant subscription tier
- Acceptance checklist from your spec, ticked one by one

---

### Out of scope for v1 (called out so we don't surprise you later)
- **WebRTC**: kept as a Phase 6 follow-up. MJPEG-over-WSS gives us reliable delivery on day one with zero NAT/STUN/TURN infra. WebRTC adds ~1 week of work (signaling, ICE, TURN server, codec negotiation) and is best added after the broker is proven.
- **HLS recording/playback**: separate feature, not blocking live view.
- **Adaptive bitrate**: hooks left in the session record (`bitrate` field), but actual rate-switching needs WebRTC or HLS.

### Cost & infra notes
- Supabase Edge Function bandwidth is **billed**. At 5 fps × 50 KB × one continuously-watched camera ≈ 650 GB/month per camera per viewer. We'll add a hard per-tenant daily-egress cap in `relay-broker` and surface remaining quota in the UI so nobody gets a surprise bill.
- Edge Function execution time: WS connections are long-lived; Supabase supports this but each function instance has a connection cap. For >100 concurrent viewers we'd need to shard by tenant or move the broker to a dedicated container — flagged as Phase 7 if you scale past that.

### What I need from you to start
1. **Approve this plan** (or tell me what to cut).
2. Confirm scope: should Phase 1's broker enforce a **per-tenant daily egress cap** (recommended) or run uncapped for now?
3. Confirm Phase 4 is wanted in this same delivery, or split into a follow-up.

On approval I'll start with **Phase 0 (database migration)** — it's the foundation everything else depends on, and you'll be asked to approve the SQL before it runs.
