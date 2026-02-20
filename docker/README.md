# Ayonix FRS — Docker Installation (Ubuntu 24.04)

## Quick Start

```bash
# 1. Clone the repository
git clone https://github.com/drsadivural/Ayonix-FRSHUB.git
cd Ayonix-FRSHUB/docker

# 2. Run the installer (installs Docker if needed)
sudo bash install.sh

# 3. Configure credentials
nano .env

# 4. Pair the gateway (get code from FRS dashboard → Settings → Gateways)
docker compose run --rm camera-gateway node pair.js --code ABC123

# 5. Copy the GATEWAY_ID and GATEWAY_TOKEN output into .env, then start
docker compose up -d
```

## Services

| Service | Port | Description |
|---------|------|-------------|
| `camera-gateway` | host network | ONVIF discovery + RTSP snapshots (LAN access) |
| `inference-server` | 8100 | Face detection & recognition (InsightFace/ONNX) |
| `redis` | 6379 | Embedding cache |

## GPU Support

For NVIDIA GPU acceleration:

```bash
# Install NVIDIA Container Toolkit first
# https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/install-guide.html

docker compose -f docker-compose.yml -f docker-compose.gpu.yml up -d
```

## Management

```bash
# View logs
docker compose logs -f

# Restart a service
docker compose restart camera-gateway

# Stop everything
docker compose down

# Update
git pull
docker compose build
docker compose up -d
```

## Troubleshooting

| Issue | Fix |
|-------|-----|
| ONVIF discovery finds nothing | Gateway uses `network_mode: host` — ensure cameras are on the same LAN subnet |
| Inference OOM | Reduce `MODEL_NAME` to `buffalo_s` in `.env` |
| Permission denied on docker | Re-login after install or run `newgrp docker` |
