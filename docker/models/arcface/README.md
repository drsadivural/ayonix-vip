# Ayonix FRS — Offline Model Files

Place the following ONNX model files in this directory:

```
models/arcface/
├── det_10g.onnx         # SCRFD face detector (RetinaFace-10GF)
├── 2d106det.onnx        # 106-point facial landmark detector
└── w600k_r50.onnx       # ArcFace recognition (ResNet50, 512-d)
```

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
