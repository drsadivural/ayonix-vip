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

## Install and pair

An admin generates a pairing code in frs.ayonix.com → Settings → Gateways (it
works once and expires after 10 minutes), then installs the gateway on a
machine that can reach the cameras:

| | Interactive | Unattended |
|---|---|---|
| **Windows** | Run `AyonixCameraGateway-Setup-<v>.exe`; after installing it asks for the code on **Connect to Ayonix FRS** (a rejected code can be retyped in place) | `Setup.exe /VERYSILENT /SUPPRESSMSGBOXES /CODE=ABCD2345 [/NAME="Front office"] [/API=<url>]` |
| **Linux** | `tar xzf ayonix-camera-gateway-<v>-linux-x86_64.tar.gz && cd ayonix-camera-gateway-<v>-linux-x86_64 && sudo ./install.sh --code ABCD2345 --name "Front office"` | the same command |

Running either installer again updates the gateway and keeps its pairing.
Pairing later, or on a machine already installed:

```bash
sudo ayonix-gateway pair --code ABCD2345 --name "Front office"   # Linux
sudo ayonix-gateway status                                        # pairing, service, cloud link, cameras
sudo ayonix-gateway unpair
```

On Windows the same commands are `AyonixGatewayService.exe pair|status|unpair`
(run as Administrator), and the tray's local console still pairs too.

`pair` redeems the code with the cloud API (`POST /gateways/pair`) and writes
the credentials to the service's state; the running service notices within
seconds and connects — no restart. Then add cameras in frs.ayonix.com →
Cameras → Auto Scan; live view streams through the gateway over the relay.

Exit codes (`pair`, `install.sh`): 0 done · 2 code rejected · 3 cloud
unreachable · 4 already paired · 64 usage. A silent Windows setup whose
pairing fails exits 10 + that code (12, 13, 11).

### Linux layout

| Path | What |
|---|---|
| `/opt/ayonix-gateway/` | program (a self-contained binary from the release tarball, or a venv when installed from a checkout with `gateway/installer/install.sh`) |
| `/var/lib/ayonix-gateway/` | token, API key, camera database — `0700`, owned by the `ayonix-gateway` account |
| `/etc/systemd/system/ayonix-gateway.service` | hardened unit (`ProtectSystem=strict`, writes only the state directory) |
| `/usr/local/bin/ayonix-gateway` | the command line, run as the service account |

`sudo /opt/ayonix-gateway/uninstall.sh [--purge]` removes it; `--purge` also
deletes the state. Build the package with
`packaging/linux/build_tarball.sh <version>` (release.yml does, on Ubuntu 22.04,
and installs and pairs it on the runner before publishing).

## Environment / Config

Configuration is stored in `config.json` in the service's state directory —
`~/.ayonix-gateway` of the service account (on Windows, LocalSystem's
`%SystemRoot%\System32\config\systemprofile\.ayonix-gateway`), or
`AYONIX_GATEWAY_HOME` when set (Linux installs: `/var/lib/ayonix-gateway`):

```json
{
  "gateway_id": "uuid",
  "gateway_token": "hex-token",
  "cloud_api_base": "https://...",
  "tenant_name": "Acme Corp"
}
```

## System Requirements

- **OS**: Windows 10+, macOS 12+, Linux x86_64 with systemd (Ubuntu 22.04+, Debian 12)
- **CPU**: Any x86_64 (no GPU required)
- **RAM**: 256 MB
- **Network**: Outbound HTTPS to Ayonix SaaS, LAN access to IP cameras
- **Dependencies**: FFmpeg (bundled with installer)
