# Ayonix Camera Gateway

A lightweight edge service installed on customer premises to bridge IP cameras with the Ayonix SaaS platform.

## Architecture

```
┌──────────────────┐   HTTPS (outbound only)   ┌─────────────────────┐
│  Ayonix SaaS     │ ◄─────────────────────────► │  Camera Gateway     │
│  (Cloud)         │                             │  (Customer LAN)     │
└──────────────────┘                             │                     │
                                                 │  ┌─ ONVIF Discovery │
                                                 │  ├─ RTSP Test       │
                                                 │  ├─ Snapshot Capture│
                                                 │  └─ Profile Fetch   │
                                                 └─────────────────────┘
```

## Components

| Component | Description |
|-----------|-------------|
| `service/` | FastAPI local service on `127.0.0.1:17610` |
| `tray/` | Windows system tray + macOS menu bar UI |
| `packaging/` | PyInstaller specs, Inno Setup, macOS DMG scripts |
| `.github/workflows/` | CI/CD for building installers |

## Local API access

The service binds `127.0.0.1` and **every route requires an API key**, because it
exposes camera credentials, live video, camera CRUD and pairing control.

* The key is generated on first run and stored in `~/.ayonix-gateway/api_key`
  (owner-readable only). `AYONIX_GATEWAY_API_KEY` overrides it.
* Present it as `X-Ayonix-Token: <key>`, `Authorization: Bearer <key>`, or a
  `?token=<key>` query parameter for URLs given to `<img>`/`<video>`.
* `GET /health` is the only route that needs no key, so liveness probes work.
* The bundled console at `http://127.0.0.1:17610` receives the key inline from
  the page the service serves — nothing to configure on the gateway machine.
  Opened from another computer, paste the key once under **Settings → Gateway
  API Key**; it is kept in that browser.

```bash
curl -H "X-Ayonix-Token: $(cat ~/.ayonix-gateway/api_key)" \
     http://127.0.0.1:17610/v1/cameras
```

Camera payloads returned by the API never include `onvif_password`, and
credentials embedded in `rtsp_url` are masked. Stream setup reads the
unredacted rows in-process.

To manage the gateway from elsewhere on the LAN, set
`AYONIX_GATEWAY_HOST=0.0.0.0`. The key is still required, and the key is not
injected into pages served to non-loopback clients. Cloud streaming does **not**
need this — the gateway dials out to the Cloudflare relay.

## Quick Start (Development)

```bash
cd gateway
python -m venv .venv
source .venv/bin/activate   # or .venv\Scripts\activate on Windows
pip install -r requirements.txt

# Start the service
python -m service.main

# In another terminal, start the tray app
python -m tray.main
```

## Pairing

1. Admin generates a pairing code in Ayonix SaaS → Settings → Gateways
2. Install the gateway on a machine with camera network access
3. Open the system tray / menu bar app
4. Enter the pairing code
5. The gateway connects to the SaaS and begins polling for commands

## Environment / Config

Configuration is stored in `~/.ayonix-gateway/config.json` after pairing:

```json
{
  "gateway_id": "uuid",
  "gateway_token": "hex-token",
  "cloud_api_base": "https://...",
  "tenant_name": "Acme Corp"
}
```

## System Requirements

- **OS**: Windows 10+, macOS 12+, Linux (Ubuntu 20.04+)
- **CPU**: Any x86_64 (no GPU required)
- **RAM**: 256 MB
- **Network**: Outbound HTTPS to Ayonix SaaS, LAN access to IP cameras
- **Dependencies**: FFmpeg (bundled with installer)
