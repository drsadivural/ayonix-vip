# Ayonix Inference Server

Production-grade face detection + recognition server using InsightFace (ArcFace).

## Architecture

```
Camera Gateway (RTSP frames) → Inference Server (FastAPI + InsightFace) → Supabase API
                                                                        ↓
Browser (Webcam + MediaPipe) ──────────────────────────────────────→ Supabase API
```

- **Detection**: RetinaFace (via InsightFace) — multi-face, side-face, low-light capable
- **Recognition**: ArcFace (512-d embeddings) via InsightFace
- **Tracking**: IOU-based multi-object tracker for stable track IDs across frames

## Quick Start

```bash
# Create virtual environment
python -m venv venv
source venv/bin/activate  # Windows: venv\Scripts\activate

# Install dependencies
pip install -r requirements.txt

# Run server
uvicorn app.main:app --host 0.0.0.0 --port 8100 --workers 2
```

## Configuration

Set via environment variables:

| Variable | Default | Description |
|----------|---------|-------------|
| `SUPABASE_URL` | required | Supabase project URL |
| `SUPABASE_SERVICE_KEY` | required | Supabase service role key |
| `MODEL_NAME` | `buffalo_l` | InsightFace model pack |
| `DETECTION_THRESHOLD` | `0.5` | Min face detection confidence |
| `RECOGNITION_THRESHOLD` | `0.6` | Min cosine similarity for match |
| `MAX_FACES` | `20` | Max faces per frame |
| `GPU_ENABLED` | `true` | Use CUDA if available |
| `REDIS_URL` | `redis://localhost:6379` | Redis for caching (optional) |

## API Endpoints

### POST /detect
Detect faces in an image. Returns bounding boxes + landmarks.

```json
// Request: multipart/form-data with "image" file
// Response:
{
  "faces": [
    {
      "bbox": [x1, y1, x2, y2],
      "confidence": 0.99,
      "landmarks": [[x,y], [x,y], [x,y], [x,y], [x,y]],
      "embedding": [0.12, -0.34, ...]  // 512-d vector
    }
  ],
  "processing_ms": 42
}
```

### POST /register
Extract embedding and store for a person.

```json
// Request: multipart/form-data
{
  "image": <file>,
  "tenant_id": "t_123",
  "person_id": "uuid"
}
```

### POST /identify
1:N identification against enrolled database.

```json
// Request: multipart/form-data
{
  "image": <file>,
  "tenant_id": "t_123",
  "threshold": 0.6,
  "top_k": 5
}
// Response:
{
  "matches": [
    {"person_id": "uuid", "name": "John", "confidence": 0.92, "tags": ["VIP"]}
  ]
}
```

### POST /verify
1:1 verification against specific person.

```json
{
  "image": <file>,
  "tenant_id": "t_123",
  "person_id": "uuid"
}
// Response:
{
  "matched": true,
  "confidence": 0.94,
  "display_name": "John Smith"
}
```

### POST /process-stream
Process RTSP frame batch (called by Camera Gateway).

```json
{
  "camera_id": "uuid",
  "tenant_id": "t_123",
  "frames": ["base64_image_1", "base64_image_2"]
}
```

### GET /health
Health check + model status.

## Docker

```bash
# CPU build
docker build -t ayonix-inference -f Dockerfile .

# GPU build (requires nvidia-docker)
docker build -t ayonix-inference-gpu -f Dockerfile.gpu .

# Run
docker run -p 8100:8100 \
  -e SUPABASE_URL=https://your-project.supabase.co \
  -e SUPABASE_SERVICE_KEY=your-key \
  ayonix-inference
```

## GPU Support

The server automatically detects CUDA availability. For GPU acceleration:

1. Install NVIDIA drivers + CUDA toolkit
2. Use the GPU Dockerfile or install `onnxruntime-gpu`
3. Set `GPU_ENABLED=true`

CPU fallback is automatic if GPU is unavailable.

## Performance

| Metric | CPU (i7-12th) | GPU (RTX 3060) |
|--------|--------------|----------------|
| Detection | ~80ms/frame | ~15ms/frame |
| Recognition | ~40ms/face | ~8ms/face |
| Full pipeline | ~150ms | ~30ms |
| Throughput | ~7 FPS | ~30 FPS |

Scales horizontally — run multiple workers behind a load balancer.
