"""
The devices' engine's templates (app/device_templates.py): every enrolment
photo gets one, made here from the stored photo, stored linked to it; a photo
with no readable face is noted instead of holding up the rest.

The last test makes real templates when AYONIX_TEST_ARCFACE_MODELS names the
folder holding det_10g.onnx and w600k_r50.onnx.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app import device_templates  # noqa: E402

MODELS = os.environ.get("AYONIX_TEST_ARCFACE_MODELS", "")
HAVE_MODELS = bool(MODELS) and all(os.path.isfile(os.path.join(MODELS, f)) for f in ("det_10g.onnx", "w600k_r50.onnx"))


def test_a_photo_is_found_by_its_path_or_its_old_public_link():
    sp = device_templates.storage_path
    assert sp("t1/p1/a.jpg") == "t1/p1/a.jpg"
    assert sp("https://x.supabase.co/storage/v1/object/public/enrollment-images/t1/p1/a.jpg") == "t1/p1/a.jpg"
    assert sp("https://elsewhere.example/a.jpg") is None and sp("") is None


class FakeApi:
    def __init__(self, rows, photos):
        self.rows, self.photos, self.calls = rows, photos, []

    def rpc(self, name, args):
        self.calls.append((name, args))
        if name == "device_templates_missing":
            assert args == {"p_model_version": "arcface-v1.0", "p_limit": 25}
            return self.rows
        return True

    def photo(self, path):
        return self.photos.get(path)


def test_each_missing_photo_gets_its_template_and_an_unreadable_one_is_noted():
    rows = [{"photo_id": "ph-1", "image_url": "t/a.jpg"}, {"photo_id": "ph-2", "image_url": "t/b.jpg"},
            {"photo_id": "ph-3", "image_url": "t/gone.jpg"}, {"photo_id": "ph-4", "image_url": "t/bad.jpg"}]
    api = FakeApi(rows, {"t/a.jpg": b"face", "t/b.jpg": b"wall", "t/bad.jpg": b"broken"})

    def embed(data):
        if data == b"broken":
            raise ValueError("not an image")
        return [0.5] * 512 if data == b"face" else None

    keeper = device_templates.Keeper(api, embed)
    assert keeper.run_once() == 4
    added = [a for n, a in api.calls if n == "add_device_template"]
    assert len(added) == 1 and added[0]["p_photo_id"] == "ph-1" and len(added[0]["p_embedding"]) == 512
    gaps = {a["p_photo_id"]: a["p_reason"] for n, a in api.calls if n == "note_device_template_gap"}
    assert gaps == {"ph-2": "no face found in the photo", "ph-3": "the photo is not in storage",
                    "ph-4": "the photo could not be read: not an image"}
    assert (keeper.made, keeper.gaps) == (1, 3)


def test_nothing_missing_means_nothing_done():
    api = FakeApi([], {})
    assert device_templates.Keeper(api, lambda d: None).run_once() == 0
    assert [n for n, _ in api.calls] == ["device_templates_missing"]


@pytest.mark.skipif(not HAVE_MODELS, reason="set AYONIX_TEST_ARCFACE_MODELS to the buffalo_l models")
def test_the_template_is_the_one_extract_makes_from_the_same_photo(monkeypatch):
    cv2 = pytest.importorskip("cv2")
    skimage = pytest.importorskip("skimage.data")
    from app import face_engine
    import app.ayonix_engine as ayonix_engine

    monkeypatch.setattr(ayonix_engine, "active", lambda *a, **k: None)   # this service runs ArcFace
    photo = cv2.imencode(".jpg", cv2.cvtColor(skimage.astronaut(), cv2.COLOR_RGB2BGR))[1].tobytes()
    emb = np.asarray(device_templates.arcface_embedder(MODELS)(photo), np.float32)
    assert emb.shape == (512,) and abs(float(np.linalg.norm(emb)) - 1.0) < 1e-4
    img = face_engine.image_from_bytes(photo)
    same = np.asarray(face_engine.detect_faces_offline(img, MODELS, False, 1, 0.5)[0]["embedding"], np.float32)
    assert float(emb @ same) > 0.99999
    assert device_templates.arcface_embedder(MODELS)(cv2.imencode(".jpg", np.full((120, 120, 3), 200, np.uint8))[1].tobytes()) is None
