# Ayonix Camera Gateway — Reference Implementation

A lightweight service you install on a machine with network access to your IP cameras.
It handles ONVIF discovery, RTSP connectivity testing, and snapshot capture.

## Architecture

```
┌──────────────┐  HTTPS (polling)   ┌──────────────────────┐
│  Ayonix SaaS │ ◄──────────────────► │  Camera Gateway      │
│  (Lovable)   │                     │  (your network)       │
└──────────────┘                     │                       │
                                     │  ┌─ ONVIF Discovery   │
                                     │  ├─ RTSP Test         │
                                     │  ├─ Snapshot Capture  │
                                     │  └─ Profile Fetch     │
                                     └───────────────────────┘
```

## Quick Start

```bash
cd camera-gateway
npm install
# Set environment variables:
export GATEWAY_TOKEN="<token-from-pairing>"
export CLOUD_API_BASE="https://<project>.supabase.co/functions/v1/gateway-api"
export GATEWAY_ID="<id-from-pairing>"
npm start
```

## Pairing Flow

1. Admin generates a pairing code in Settings → Gateways
2. Install this gateway on a machine with camera network access
3. Run with the pairing code:
   ```bash
   node pair.js --code ABCD1234
   ```
4. The script exchanges the code for a persistent token and prints config

## Environment Variables

| Variable | Description |
|----------|-------------|
| `GATEWAY_ID` | Assigned during pairing |
| `GATEWAY_TOKEN` | Bearer token for API auth |
| `CLOUD_API_BASE` | SaaS API endpoint |
| `POLL_INTERVAL_MS` | Command poll interval (default: 2000) |

## Docker

```bash
docker build -t ayonix-camera-gateway .
docker run -d \
  --network host \
  -e GATEWAY_ID=xxx \
  -e GATEWAY_TOKEN=xxx \
  -e CLOUD_API_BASE=https://xxx.supabase.co/functions/v1/gateway-api \
  ayonix-camera-gateway
```

## Command Types

The gateway polls for commands and executes them locally:

| Command | Description | Params |
|---------|-------------|--------|
| `ONVIF_DISCOVER` | UDP multicast discovery | `{cidrs, timeoutSec}` |
| `ONVIF_PROFILES` | Get device profiles | `{xaddr, username, password}` |
| `ONVIF_STREAM_URI` | Get RTSP URL from profile | `{xaddr, username, password, profileToken}` |
| `RTSP_TEST` | Test RTSP connectivity | `{rtspUrl, timeoutSec}` |
| `SNAPSHOT` | Capture single frame | `{rtspUrl, width}` |

## CIDR Scan Settings

Common examples:
- Home network: `192.168.1.0/24`
- Office: `10.0.0.0/16` (large, will take longer)
- Specific subnet: `192.168.100.0/24`
