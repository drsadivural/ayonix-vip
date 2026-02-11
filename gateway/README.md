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
