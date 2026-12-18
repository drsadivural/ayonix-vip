"""
The device's built-in face engine (gateway/service/edge/arcface.py).

The pieces run everywhere; the comparison with the server's own pipeline
(inference-server/app/face_engine.py) needs the two model files and
onnxruntime, and runs when AYONIX_TEST_ARCFACE_MODELS names the folder that
holds det_10g.onnx and w600k_r50.onnx (InsightFace's buffalo_l).
"""
from __future__ import annotations

import importlib.util
import os
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[2]
EDGE = ROOT / "gateway" / "service" / "edge"


def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


arcface = _load("edge_arcface_under_test", EDGE / "arcface.py")

MODELS = os.environ.get("AYONIX_TEST_ARCFACE_MODELS", "")
HAVE_MODELS = bool(MODELS) and all(os.path.isfile(os.path.join(MODELS, f)) for f in arcface.MODEL_FILES)


def test_the_template_points_map_onto_themselves():
    m = arcface.similarity_transform(arcface.ARCFACE_TEMPLATE_112, arcface.ARCFACE_TEMPLATE_112)
    assert np.allclose(m, [[1, 0, 0], [0, 1, 0]], atol=1e-4)


def test_a_face_twice_the_size_and_moved_is_scaled_and_moved_back():
    src = arcface.ARCFACE_TEMPLATE_112 * 2 + np.array([30.0, 10.0], np.float32)
    m = arcface.similarity_transform(src, arcface.ARCFACE_TEMPLATE_112)
    back = src @ m[:, :2].T + m[:, 2]
    assert np.allclose(back, arcface.ARCFACE_TEMPLATE_112, atol=1e-3)


def test_the_detector_never_enlarges_a_small_picture():
    assert arcface.detection_size_for(100, 120) == 160
    assert arcface.detection_size_for(300, 200) == 320
    assert min(640, arcface.detection_size_for(1080, 1920)) == 640


def test_detector_outputs_are_put_in_order_whatever_order_they_come_in():
    def outs(n):  # anchors for strides 8, 16, 32 at this size
        return [np.full((n, d), d, np.float32) for d in (1, 4, 10)]
    a, b, c = outs(800), outs(200), outs(50)
    shuffled = [c[2], a[0], b[1], c[0], a[2], b[0], c[1], a[1], b[2]]
    ordered = arcface._scrfd_order(shuffled)
    assert [o.shape for o in ordered] == [(800, 1), (200, 1), (50, 1), (800, 4), (200, 4), (50, 4),
                                          (800, 10), (200, 10), (50, 10)]
    with pytest.raises(ValueError):
        arcface._scrfd_order(shuffled[:8])


def test_one_confident_anchor_becomes_one_face_with_five_points():
    size = 160
    outputs = []
    counts = [(size // s) ** 2 * 2 for s in (8, 16, 32)]          # two anchors a cell
    scores = [np.zeros((n, 1), np.float32) for n in counts]
    boxes = [np.zeros((n, 4), np.float32) for n in counts]
    kps = [np.zeros((n, 10), np.float32) for n in counts]
    # Stride 16, cell (row 4, col 5) -> anchor at x=80, y=64; a 64 x 64 box round it.
    i = (4 * (size // 16) + 5) * 2
    scores[1][i] = 0.9
    boxes[1][i] = [2, 2, 2, 2]
    kps[1][i] = [-1, -1, 1, -1, 0, 0, -1, 1, 1, 1]
    outputs = scores + boxes + kps
    meta = {"shape": [160, 160, 3], "fdInputSize": [160, 160], "scale": 1.0, "padX": 0, "padY": 0}
    b, s, k = arcface.postprocess_fd(outputs, meta, 0.5)
    assert b.tolist() == [[48.0, 32.0, 112.0, 96.0]] and s.tolist() == pytest.approx([0.9])
    assert k.shape == (1, 5, 2) and k[0][0].tolist() == [64.0, 48.0]


def test_overlapping_boxes_keep_the_surest():
    boxes = np.array([[0, 0, 10, 10], [1, 1, 11, 11], [50, 50, 60, 60]], np.float32)
    scores = np.array([0.7, 0.9, 0.8], np.float32)
    assert arcface.nms(boxes, scores, 0.35) == [1, 2]


def test_broken_keypoints_give_way_to_the_box():
    pts = arcface.landmarks_for([[np.nan, 0]] * 5, 0, 0, 100, 100)
    assert pts.shape == (5, 2) and np.all(np.isfinite(pts))
    close_eyes = [[50, 40], [51, 40], [50, 55], [40, 70], [60, 70]]
    assert arcface.landmarks_for(close_eyes, 0, 0, 100, 100)[0].tolist() == pytest.approx([30.0, 35.0])


# ── against the server's own pipeline, with the real models ────────────────

@pytest.fixture(scope="module")
def faces():
    skimage = pytest.importorskip("skimage.data")
    cv2 = pytest.importorskip("cv2")
    astro = cv2.cvtColor(skimage.astronaut(), cv2.COLOR_RGB2BGR)   # NASA, public domain
    return {
        "photo": astro,
        "smaller": cv2.resize(astro, (256, 256)),
        "darker": np.clip(astro.astype(np.float32) * 0.35, 0, 255).astype(np.uint8),
        "crop": astro[0:300, 100:400].copy(),
    }


@pytest.mark.skipif(not HAVE_MODELS, reason="set AYONIX_TEST_ARCFACE_MODELS to the buffalo_l models")
def test_the_device_makes_the_servers_template(faces, monkeypatch):
    pytest.importorskip("onnxruntime")
    sys.path.insert(0, str(ROOT / "inference-server"))
    try:
        from app import face_engine
        import app.ayonix_engine as ayonix_engine
    finally:
        sys.path.remove(str(ROOT / "inference-server"))
    monkeypatch.setattr(ayonix_engine, "active", lambda *a, **k: None)   # the server running ArcFace
    device = arcface.ArcFace(MODELS, backend="onnxruntime")
    for name, img in faces.items():
        server = face_engine.detect_faces_offline(img, MODELS, False, 1, 0.5)
        mine = device.embed(img)
        assert server and mine, name
        cos = float(np.dot(np.asarray(server[0]["embedding"], np.float32), mine["embedding"]))
        assert cos > 0.9999, (name, cos)
        assert mine["bbox"] == server[0]["bbox"]


@pytest.mark.skipif(not HAVE_MODELS, reason="set AYONIX_TEST_ARCFACE_MODELS to the buffalo_l models")
def test_without_onnxruntime_opencv_runs_it_nearly_the_same(faces):
    ort = arcface.ArcFace(MODELS, backend="onnxruntime")
    cv = arcface.ArcFace(MODELS, backend="opencv")
    for name, img in faces.items():
        a, b = ort.embed(img), cv.embed(img)
        assert float(np.dot(a["embedding"], b["embedding"])) > 0.98, name


@pytest.mark.skipif(not HAVE_MODELS, reason="set AYONIX_TEST_ARCFACE_MODELS to the buffalo_l models")
def test_a_picture_with_no_face_gives_none_and_a_tight_close_up_is_found_with_a_margin(faces):
    eng = arcface.ArcFace(MODELS)
    assert eng.embed(np.full((200, 200, 3), 127, np.uint8)) is None
    x1, y1, x2, y2 = (int(v) for v in eng.embed(faces["photo"])["bbox"])
    tight = faces["photo"][y1 + 10:y2 - 5, x1 + 5:x2 - 5].copy()
    found = eng.embed(tight, closeup_retry=True)
    assert found is not None
