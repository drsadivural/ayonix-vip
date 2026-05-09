# ayonix-relay-edge — Cloudflare Worker (VMS cloud relay)

Production-grade Cloudflare-native cloud relay for the Ayonix gateway. Replaces
the previous Supabase Realtime / Edge Function video path. Fan-out is done by
a `CameraRelay` Durable Object — one per `camera_id` — over native WebSockets.

## What it provides

| Path | Who calls it | Purpose |
|---|---|---|
| `POST /v1/gateway/register` | Gateway | Verify gateway token, mark online |
| `WSS /v1/gateway/control` | Gateway | Persistent control + heartbeat channel |
| `WSS /v1/gateway/ingest` | Gateway | Per-camera binary frame ingest → DO |
| `POST /v1/viewer/start` | Browser (Supabase JWT) | Mints 60 s stream token + WS path |
| `WSS /v1/viewer/stream` | Browser (stream token) | Receive binary frames from DO |
| `POST /v1/viewer/stop` | Browser | End viewer; trigger STREAM_STOP if last |
| `GET /v1/viewer/status` | Browser | DO snapshot (status, fps, viewers, last error) |

RTSP credentials never leave the gateway. The Worker only ever sees `camera_id`.

## One-time setup

```bash
cd cloudflare/relay-edge
npm install                                       # or pnpm/bun
npx wrangler login
npx wrangler r2 bucket create ayonix-relay-snapshots

# Secrets
npx wrangler secret put SUPABASE_URL              # https://uixndefeaygcalhomppw.supabase.co
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY # service role from Supabase
npx wrangler secret put SUPABASE_ANON_KEY         # anon/publishable key
npx wrangler secret put RELAY_JWT_SECRET          # 32+ random bytes

# Custom hostname (recommended) — uncomment routes block in wrangler.toml first
npx wrangler deploy
```

Pin a custom hostname like `relay.ayonix.com` so the gateway and browser
talk to a stable URL. Until then the workers.dev subdomain works.

## Frame wire format (binary WS message)

```
 [u32 ts_ms LE]
 [u32 seq    LE]
 [u16 fps    LE]
 [u16 codec_len LE][codec utf8]    // e.g. "mjpeg" / "h264"
 [JPEG bytes...]
```

Both the gateway publisher (`gateway/service/relay/ingest_ws.py`) and the
browser viewer (`src/components/cameras/RelayPlayer.tsx`) use this exact
layout. Backpressure is enforced inside the DO: if a viewer's
`bufferedAmount > 1 MB`, that frame is dropped for that viewer only.

## Cost model

- Workers Paid plan: $5/mo flat.
- Durable Objects: $0.20 per million requests + $0.20 per GB-hour DO storage
  (we don't use DO storage — state lives in memory + Postgres).
- Egress: free on Cloudflare.
- Expect ~$5–15/mo for small deployments; scales linearly with viewer-hours.

## Acceptance smoke tests

1. `curl https://<worker>/health` → `{ ok: true }`
2. Start gateway → `gateways.public_status = 'online'`
3. Open Live View on browser → first frame within 3 s, no false "live"
4. Open second tab → still one FFmpeg worker on gateway
5. Close all tabs → `STREAM_STOP` arrives at gateway within 5 s