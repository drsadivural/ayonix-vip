## Goal

Get the Azure-hosted ONNX inference server (`http://51.112.230.150:8088`) running reliably and wire it into the app so face enrollment and webcam recognition use Azure instead of Hugging Face.

## Step 1 — Diagnose the systemd failure (requires logs from you)

The `ayonix-inference.service` is exiting with status 1 immediately. I need the journalctl output to know the root cause. Once you paste:

```
sudo journalctl -u ayonix-inference.service -n 80 --no-pager
```

I will patch one (or more) of the following in `/mnt/documents/azure-inference/`:

- **`server.py`** — fix model loading, input shape, or ArcFace pre-processing if the traceback points there. Most likely culprits: ONNX Runtime input name mismatch, NumPy 2.x incompatibility, or a missing `cv2` import path.
- **`install.sh`** — add missing apt packages (`libgl1`, `libglib2.0-0`, `libsm6`, `libxext6`, `libxrender1`) required by `opencv-python`, and pin `numpy<2`, `onnxruntime==1.17.3`, `opencv-python-headless==4.9.0.80` for known-good combos on Ubuntu 24.04 + Python 3.12.
- **`ayonix-inference.service`** — make sure `WorkingDirectory`, `Environment=MODELS_DIR=/home/ubuntu/FRMODELS`, and `User=ubuntu` are correct, and add `Restart=on-failure` with a backoff so it stops thrashing.

I will hand you a single re-run command (something like `sudo bash /home/ubuntu/ayonix-inference/install.sh --reinstall`) that wipes the venv and reinstalls cleanly.

## Step 2 — Verify the server is healthy

You will run:

```bash
curl -s http://127.0.0.1:8088/health
curl -s -X POST http://127.0.0.1:8088/extract-embedding \
  -H "Authorization: Bearer Y0qd9mwkqI38o_YTQSOaY2GrlAV5Lw1jm2S5t8CUDRI" \
  -F "image=@/some/test.jpg"
```

Both must return 200 with valid JSON (a 512-length float array for the embedding) before continuing.

## Step 3 — Open Azure NSG port 8088

You open inbound TCP 8088 from `0.0.0.0/0` (or restrict to Supabase egress IPs) in the Network Security Group attached to the VM. Then verify from outside:

```bash
curl -s http://51.112.230.150:8088/health
```

## Step 4 — Add the two backend secrets

Once the server is reachable from the public internet, I will request these via the secrets tool:

- `AZURE_INFERENCE_URL` = `http://51.112.230.150:8088`
- `AZURE_INFERENCE_TOKEN` = `Y0qd9mwkqI38o_YTQSOaY2GrlAV5Lw1jm2S5t8CUDRI`

The Azure provider routing already exists in `supabase/functions/verification-api/index.ts` from the previous step, so as soon as the secrets land the Edge Function will start using Azure automatically.

## Step 5 — End-to-end validation

I will check:

- `GET /provider-status` on `verification-api` returns `{ provider: "azure" }`.
- Enrolling a new person via `CreatePersonDialog` succeeds (no 401, no "Embedding extraction issue").
- Adding a face to an existing person succeeds.
- Webcam recognition on `Verification` page produces matches.
- Edge Function logs show `azure` calls with 200s, no fallback to Hugging Face.

## What I need from you right now

1. Paste the output of:

   ```bash
   sudo journalctl -u ayonix-inference.service -n 80 --no-pager
   ```

2. And, if that is not enough, paste the output of running uvicorn directly:

   ```bash
   sudo -u ubuntu /home/ubuntu/ayonix-inference/.venv/bin/uvicorn \
     --app-dir /home/ubuntu/ayonix-inference server:app \
     --host 0.0.0.0 --port 8088
   ```

Without the traceback I would only be guessing at the fix. Once I see it, Steps 1–5 above will execute quickly.

## Technical notes

- The two models actually used are `scrfd_10g_bnkps.onnx` (detector, outputs bbox + 5 landmarks) and `adaface_ir101_webface12m.onnx` (embedder, outputs 512-d vector). The other ONNX files in `/home/ubuntu/FRMODELS` are not needed by this server.
- AdaFace and ArcFace embeddings are both 512-d and L2-normalized, so existing enrolled vectors in `face_embeddings` remain comparable via the existing `cosine_similarity` SQL function. No DB migration needed.
- Plain HTTP on port 8088 is acceptable here because the connection is server-to-server (Supabase Edge Function → Azure VM). The shared-secret token in the `Authorization` header is what authenticates the call; TLS is not strictly required for this hop, though enabling Caddy + Let's Encrypt on a domain pointing at the VM would be a good follow-up.
