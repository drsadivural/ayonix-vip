# Ayonix FRS — Offline / Local Deployment Guide

## Overview

Run the entire Ayonix Face Recognition System on a local PC with **zero internet access** (air-gapped). All face detection, landmark alignment, and ArcFace recognition run locally using ONNX Runtime.

## Architecture

```
┌─────────────────────────────────────────────┐
│  Local PC (Ubuntu 24.04 / Docker)           │
│                                             │
│  ┌─────────────────────────────────────┐    │
│  │  ayonix-server (port 8100)          │    │
│  │  ┌──────────┐ ┌──────────────────┐  │    │
│  │  │ Inference │ │ RTSP Capture     │  │    │
│  │  │ Pipeline  │ │ ONVIF Discovery  │  │    │
│  │  └──────────┘ └──────────────────┘  │    │
│  │  ┌──────────┐ ┌──────────────────┐  │    │
│  │  │ SQLite   │ │ WebSocket Push   │  │    │
│  │  │ Gallery  │ │ MJPEG Proxy      │  │    │
│  │  └──────────┘ └──────────────────┘  │    │
│  └─────────────────────────────────────┘    │
│                                             │
│  ┌─────────────────────────────────────┐    │
│  │  ayonix-ui (port 8080)              │    │
│  │  Static React App served by nginx   │    │
│  └─────────────────────────────────────┘    │
│                                             │
│  ┌──────────────┐                           │
│  │ /models/     │ det_10g.onnx              │
│  │  arcface/    │ 2d106det.onnx             │
│  │              │ w600k_r50.onnx            │
│  └──────────────┘                           │
│                                             │
│  ┌──────────────┐                           │
│  │ /data/       │ ayonix.db (SQLite)        │
│  │              │ persons, embeddings,      │
│  │              │ events, cameras           │
│  └──────────────┘                           │
└─────────────────────────────────────────────┘
         │
    LAN  │  RTSP / ONVIF
         │
    ┌────┴────┐  ┌─────────┐  ┌─────────┐
    │ Camera  │  │ Camera  │  │ Camera  │
    │   1     │  │   2     │  │   3     │
    └─────────┘  └─────────┘  └─────────┘
```

## Prerequisites

1. **Ubuntu 24.04** (or any Linux with Docker)
2. **Docker** and **Docker Compose** installed
3. **ONNX Model files** (download once while online):
   - `det_10g.onnx` — SCRFD face detector (~16 MB)
   - `2d106det.onnx` — 106-point landmark detector (~5 MB)
   - `w600k_r50.onnx` — ArcFace recognition model (~167 MB)

### Optional
- **NVIDIA GPU** + CUDA drivers for GPU acceleration
- **ffmpeg** (bundled in Docker image)

## Quick Start

### 1. Download Models (on a connected machine)

```bash
cd docker/models/arcface/

# Option A: Via InsightFace
pip install insightface
python -c "
from insightface.app import FaceAnalysis
app = FaceAnalysis(name='buffalo_l')
app.prepare(ctx_id=-1)
"
cp ~/.insightface/models/buffalo_l/det_10g.onnx ./
cp ~/.insightface/models/buffalo_l/2d106det.onnx ./
cp ~/.insightface/models/buffalo_l/w600k_r50.onnx ./

# Option B: Direct download, from the InsightFace project's release (~290 MB).
# (The Hugging Face links this guide used to give no longer work.)
wget https://github.com/deepinsight/insightface/releases/download/v0.7/buffalo_l.zip
unzip -j buffalo_l.zip det_10g.onnx 2d106det.onnx w600k_r50.onnx
```

The SHA-256 of each of the three files is pinned in `deploy/tencent/server.sh`
(`arcface_sha256`), which downloads and checks them for the server deploy.

### 2. Install & Start

```bash
cd docker/
sudo bash install-offline.sh
```

Or manually:

```bash
cd docker/
cp .env.offline .env

# Required: the API key shared by the server and the UI proxy.
echo "AYONIX_API_KEY=$(openssl rand -base64 32)" >> .env

docker compose -f docker-compose.offline.yml build
docker compose -f docker-compose.offline.yml up -d
```

Compose refuses to start if `AYONIX_API_KEY` is unset, rather than bringing the
stack up in a state where every request returns 401.

### 3. Access

- **Frontend**: https://localhost:8443
- **API**: http://localhost:8100 (requires the API key — see below)
- **Health check**: http://localhost:8100/health (no key needed)

## Authentication

The inference server holds the biometric gallery, so **every route requires the
API key** except the health probes. Camera management, person and face CRUD,
MJPEG streams, the debug endpoints and the realtime recognition WebSocket are
all covered.

You do not configure anything in the browser. nginx presents the key on the
proxy hop for `/api/` and `/ws/`, so the UI stays credential-free and the
server can still refuse anything that did not arrive through the proxy — which
is what stops another host on the network, or a website the operator happens to
visit, from reading the gallery off port 8100.

Calling the API directly, present the key in any of:

```bash
KEY=$(grep AYONIX_API_KEY docker/.env | cut -d= -f2-)

curl -H "X-Ayonix-Token: $KEY"      http://localhost:8100/api/persons
curl -H "Authorization: Bearer $KEY" http://localhost:8100/api/persons
curl "http://localhost:8100/api/persons?token=$KEY"      # for <img>/WebSocket
```

If `AYONIX_API_KEY` is not set, the server generates one on first boot and
writes it next to the database (`/data/api_key`, owner-readable only), logging
the location at startup. It never runs unauthenticated — but in that state the
UI proxy has a different key, so set the variable.

Cross-origin access is off by default, since the UI is served same-origin
through nginx. Set `AYONIX_ALLOWED_ORIGINS` (comma separated) only if a
genuinely separate origin has to reach the server.

### 4. GPU Support

```bash
docker compose -f docker-compose.offline.yml \
  -f docker-compose.offline-gpu.yml up -d
```

## Ayonix FRS engine

The server recognises faces with the **Ayonix FRS 1:N engine** (`ayonix_frs_1n`,
engine 003) when its package is present, and with the ArcFace models otherwise.

Engine 003 embeds each face with three networks — KP-RPE ViT-B, TopoFR-R100 and
LVFace-B — after its own detection and DFA landmark refinement, and reports a
**calibrated confidence**: a true match reads **≥ 0.9** and the runner-up **≤ 0.5**,
whatever the size of the gallery.

### Install it

The package is not in this repository — it is ~1.9 GB, and see *Licensing* below.
Unpack it next to the ArcFace models:

```bash
cd docker/models
tar -xzf /path/to/ayonix_frs_1n-1.9.0.tar.gz        # creates ./ayonix_frs_1n/
(cd ayonix_frs_1n && sha256sum -c SHA256SUMS)        # every line must say OK
cd .. && docker compose -f docker-compose.offline.yml up -d --build
```

`--build` matters the first time: the image moved from Debian 12 to **Ubuntu 24.04**,
because the engine needs glibc 2.38 and the OpenCV 4.6 runtime its `embed_server`
links against.

Check it came up — `"engine": "ayonix"` and `"state": "ready"`:

```bash
curl -s -H "X-Ayonix-Token: $AYONIX_API_KEY" http://localhost:8100/health | jq .recognition
```

Startup takes 5–15 s while the three networks load. Requests that arrive meanwhile
wait for it rather than failing. If it cannot start, `/health` says `"state": "failed"`
with the reason, and recognition requests answer **503** with the same reason — the
server never falls back to ArcFace behind your back, because the two engines'
templates cannot be compared.

### Existing enrolments

The two engines' templates live in different spaces (1536 vs 512 values), so after
switching, everyone has to be embedded again. **This happens automatically:** at
startup the server re-embeds every enrolment photo stored under `/data/enrollment`
that has no Ayonix template yet, in the background (~1 s per photo on CPU). Progress
is under `reembed` in `/health`. Old ArcFace templates are kept, so switching back
is a configuration change.

People enrolled **without a stored photo** cannot be re-embedded and must be
enrolled again; `/health` counts them as `reembed.no_photo`.

### Speed

| | per face |
|---|---|
| CPU (4 cores) | ~1.1 s |
| NVIDIA GPU (CUDA, RTX 2070, vendor figure) | ~0.08 s |

For live cameras and instant matching in Verification, **use the GPU stack**
(`docker-compose.offline-gpu.yml`); with `AYONIX_DEVICE=auto` the engine picks the
GPU when it is available. `/health` → `recognition.provider` shows what it really
runs on, e.g. `CUDA (GPU 0)`. On the target machine, confirm the GPU once with the
package's own check:

```bash
docker compose exec ayonix-server python /opt/ayonix_frs_1n/python/selftest.py \
  /data/enrollment/<any>.jpg /data/enrollment/<another>.jpg
```

### Profiles

| `AYONIX_PROFILE` | Use for |
|---|---|
| `general` (default) | Matching live faces against enrolment / ID photos — the FRS use case |
| `video` | Re-identifying the same person across CCTV cameras within a day |
| `port` | Japan Port gate cameras (card photo vs cab CCTV) |

Galleries store raw engine vectors, so changing profile needs no re-enrolment.
Only `general` gives identical scores in the hosted console's matcher.

### Threshold

With this engine, `RECOGNITION_THRESHOLD` and the console's match threshold compare
against the **calibrated confidence**, not a cosine. The default 0.48 sits at the
"review" line; 0.9 is the vendor's recommended auto-accept. On the vendor's
100,000-face validation a true match read ≥ 0.9 in 19 of 20 surveillance probes,
with every runner-up ≤ 0.5.

### Licensing

> **The engine's recognition weights are licensed for research / non-commercial use
> only** — `cvlface_vit_kprpe_fastrpe.onnx`, `topofr_r100.onnx`,
> `lvface_b_glint360k.onnx` (ByteDance, non-commercial), `det_10g.onnx` and
> `dfa_resnet50_160.onnx`. The package's `LICENSE_NOTICE.md` states it cannot be
> deployed in a commercial product until those weights are commercially licensed or
> replaced. The engine code, SDK and calibration are license-clean, and replacement
> weights slot in by file name through `config/config.json`.
>
> (The ArcFace models this replaces — InsightFace `det_10g` and `w600k_r50` — carry
> the same non-commercial restriction.)

## API Endpoints (Offline)

### Camera Management
| Method | Endpoint | Description |
|--------|----------|-------------|
| POST   | `/api/cameras` | Add RTSP camera |
| DELETE | `/api/cameras/{id}` | Remove camera |
| GET    | `/api/cameras/status` | All camera statuses |
| GET    | `/api/cameras/{id}/mjpeg` | MJPEG live preview |
| POST   | `/api/cameras/{id}/start` | Start stream |

### Face Recognition
| Method | Endpoint | Description |
|--------|----------|-------------|
| POST   | `/detect` | Detect faces in image |
| POST   | `/register` | Register face embedding |
| POST   | `/identify` | 1:N identification |
| POST   | `/verify` | 1:1 verification |
| POST   | `/api/identify` | JSON-body identify (offline) |
| POST   | `/api/verify` | JSON-body verify (offline) |

### Person Management
| Method | Endpoint | Description |
|--------|----------|-------------|
| GET    | `/api/persons?tenant_id=default` | List persons |
| POST   | `/api/persons` | Create person |
| DELETE | `/api/persons/{id}` | Delete person |
| GET    | `/api/enrolled-count?tenant_id=default` | Enrolled count |

### Events & Logs
| Method | Endpoint | Description |
|--------|----------|-------------|
| GET    | `/api/events?tenant_id=default` | Event history |
| GET    | `/api/verification-logs?tenant_id=default` | Match logs |

### Data Export/Import
| Method | Endpoint | Description |
|--------|----------|-------------|
| GET    | `/api/export?tenant_id=default` | Export all data |
| POST   | `/api/import` | Import backup data |

### WebSocket (Realtime)
| Endpoint | Description |
|----------|-------------|
| `ws://localhost:8100/ws/recognition/{camera_id}` | Realtime match results |

## WebSocket Message Format

```json
{
  "type": "recognition_results",
  "camera_id": "abc-123",
  "faces": [
    {
      "bbox": [100, 50, 300, 350],
      "confidence": 0.95,
      "landmarks": [[150, 120], [250, 120], [200, 200], [160, 280], [240, 280]],
      "match": {
        "person_id": "pid-456",
        "display_name": "John Doe",
        "tags": ["Employee"],
        "confidence": 0.72
      },
      "camera_id": "abc-123",
      "timestamp": 1708900000.123,
      "inference_ms": 45.2
    }
  ]
}
```

## Offline Constraints Checklist

- [x] No HuggingFace model downloads at runtime
- [x] No CDN fonts/scripts in Docker build
- [x] No external telemetry
- [x] All JS/CSS bundled locally (Vite build)
- [x] SQLite for local data persistence
- [x] ONNX models loaded from local filesystem
- [x] RTSP ingestion via ffmpeg/OpenCV (local)
- [x] ONVIF WS-Discovery on LAN (UDP multicast)
- [x] MJPEG proxy for browser camera preview

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `OFFLINE_MODE` | `true` | Enable offline mode |
| `GPU_ENABLED` | `false` | Use NVIDIA GPU |
| `MODELS_DIR` | `/models/arcface` | ONNX model directory |
| `DB_PATH` | `/data/ayonix.db` | SQLite database path |
| `DETECTION_THRESHOLD` | `0.5` | Face detection confidence |
| `RECOGNITION_THRESHOLD` | `0.48` | Match threshold — calibrated confidence with the Ayonix engine, cosine with ArcFace |
| `MAX_FACES` | `20` | Max faces per frame |
| `FACE_ENGINE` | `auto` | `auto` (Ayonix when its package is mounted), `ayonix` or `arcface` |
| `AYONIX_FRS_HOME` | `/opt/ayonix_frs_1n` | Where the Ayonix FRS package is mounted |
| `AYONIX_PROFILE` | `general` | `general`, `video` or `port` (see *Ayonix FRS engine*) |
| `AYONIX_DEVICE` | `auto` | `auto`, `cpu`, `cuda` or `dml` |
| `AYONIX_REEMBED_ON_START` | `true` | Re-embed stored enrolment photos for the active engine at startup |

## Troubleshooting

### Models not loading
```bash
docker compose -f docker-compose.offline.yml logs ayonix-server
# Check: "Offline ONNX models loaded from /models/arcface"
```

### Camera not connecting
```bash
# Test RTSP URL directly
ffprobe -rtsp_transport tcp rtsp://user:pass@192.168.1.100:554/stream1
```

### No GPU detected
```bash
nvidia-smi  # Should show GPU info
docker run --gpus all nvidia/cuda:12.2.0-base-ubuntu22.04 nvidia-smi
```
