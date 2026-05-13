# Ayonix FRS — Offline Model Files

Place the following ONNX model files in this directory:

```
models/arcface/
├── det_10g.onnx         # SCRFD face detector (RetinaFace-10GF)
├── 2d106det.onnx        # 106-point facial landmark detector
└── w600k_r50.onnx       # ArcFace recognition (ResNet50, 512-d)
```

## Automatic download (recommended)

`docker/install-offline.sh` will auto-download missing models from the
official Ayonix Yandex Disk mirror on first run (requires internet on the
install machine):

- `det_10g.onnx`     — https://disk.yandex.com/d/2TZZOB5P7UGuEA
- `2d106det.onnx`    — https://disk.yandex.com/d/_8ss7GStU-KXbQ
- `w600k_r50.onnx`   — https://disk.yandex.com/d/_8ss7GStU-KXbQ

For fully air-gapped installs, download these on a connected machine and
copy the three `.onnx` files into this folder before running the installer.

## Download (while you have internet)

These models are part of the InsightFace `buffalo_l` model pack:

```bash
# Option 1: Download from InsightFace model zoo
pip install insightface
python -c "
from insightface.app import FaceAnalysis
app = FaceAnalysis(name='buffalo_l')
app.prepare(ctx_id=-1)
print('Models downloaded to ~/.insightface/models/buffalo_l/')
"

# Then copy the specific files:
cp ~/.insightface/models/buffalo_l/det_10g.onnx ./
cp ~/.insightface/models/buffalo_l/2d106det.onnx ./
cp ~/.insightface/models/buffalo_l/w600k_r50.onnx ./
```

```bash
# Option 2: Direct download from HuggingFace (one-time)
wget https://huggingface.co/deepinsight/insightface/resolve/main/models/buffalo_l/det_10g.onnx
wget https://huggingface.co/deepinsight/insightface/resolve/main/models/buffalo_l/2d106det.onnx  
wget https://huggingface.co/deepinsight/insightface/resolve/main/models/buffalo_l/w600k_r50.onnx
```

## Verification

Total size should be approximately:
- `det_10g.onnx` — ~16 MB
- `2d106det.onnx` — ~5 MB  
- `w600k_r50.onnx` — ~167 MB

Once these files are in place, the offline Docker stack will load them from the mounted volume without any network access.
