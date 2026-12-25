"""
/extract with several views of one face (a camera track's best few): the
views that agree are fused into one template, published with the fused
template's own calibration, the network weights and the SDK's template-
updating rule; a stray view is left out; views seen before are not embedded
again. One image is read exactly as before.
"""
from __future__ import annotations

import base64
import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

cv2 = pytest.importorskip("cv2")

from fastapi.testclient import TestClient  # noqa: E402

from app import ayonix_engine, fusion, main  # noqa: E402

KEY = "test-key"
D = 1536
SW = np.sqrt([0.5, 0.25, 0.25])


def unit(v):
    v = np.asarray(v, dtype=np.float64)
    return v / np.linalg.norm(v)


def template(seed, near=None, noise=0.6):
    """An engine-like template: three unit parts at their network weights."""
    rng = np.random.default_rng(seed)
    parts = []
    for k in range(3):
        base = rng.normal(size=512) if near is None else near[512 * k:512 * (k + 1)] / SW[k] + noise * unit(rng.normal(size=512))
        parts.append(SW[k] * unit(base))
    return np.concatenate(parts).astype(np.float32)


class StubEngine:
    """What /extract asks of the Ayonix engine: calibration, networks, gates."""

    def __init__(self):
        self.calibrated = []

    def calibration(self, emb):
        self.calibrated.append(list(emb))
        return {"mu": 0.01, "sd": 0.05, "A": 4.2184, "B": 6.1676, "gate": 0.3391,
                "gates": {"1e-3": 0.2424, "1e-5": 0.3391, "1e-6": 0.3764},
                "update": {"K": 3, "shift": 0.0524}}

    def segments(self):
        return [(512, float(w)) for w in SW]

    def same_person_cosine(self):
        return 0.2424

    def occlusion(self, emb):
        return None                                   # a profile without the occluded-face rule


def image(colour):
    ok, buf = cv2.imencode(".png", np.full((16, 16, 3), colour, np.uint8))
    return "data:image/png;base64," + base64.b64encode(buf.tobytes()).decode("ascii")


@pytest.fixture
def client(monkeypatch, tmp_path):
    monkeypatch.setenv("AYONIX_API_KEY", KEY)
    monkeypatch.setattr(main.settings, "offline_mode", True)
    monkeypatch.setattr(main.settings, "db_path", str(tmp_path / "g.db"))
    monkeypatch.setattr(main, "_offline_db", None)
    ayonix_engine._reset_for_tests()
    stub = StubEngine()
    monkeypatch.setattr(ayonix_engine, "_selected", "ayonix")
    monkeypatch.setattr(ayonix_engine, "active", lambda wait=120.0: stub)
    main._view_faces.clear()

    person = template(1)
    faces = {
        (200, 10, 10): template(2, near=person),
        (190, 20, 10): template(3, near=person),
        (210, 5, 15): template(4, near=person),
        (10, 10, 200): template(99),                 # somebody else
    }
    seen = []

    async def detect(img, closeup_retry=False):
        colour = tuple(int(c) for c in img[0, 0])
        seen.append(colour)
        emb = faces.get(colour)
        return [] if emb is None else [{"embedding": emb.tolist(), "confidence": 0.8, "bbox": [1, 1, 10, 10]}]

    monkeypatch.setattr(main, "_detect_one_async", detect)
    c = TestClient(main.app, headers={"X-Ayonix-Token": KEY})
    c.person, c.faces, c.seen, c.stub = person, faces, seen, stub
    yield c
    ayonix_engine._reset_for_tests()


def test_the_views_that_agree_are_fused_and_the_fused_template_is_calibrated(client):
    views = [image((200, 10, 10)), image((190, 20, 10)), image((210, 5, 15)), image((10, 10, 200)), image((0, 0, 0))]
    r = client.post("/extract", json={"image": views[0], "images": views, "weights": [0.9, 0.7, 0.6, 0.8, 0.5]})
    assert r.status_code == 200
    body = r.json()
    assert body["fused"] == {"views": 5, "faces": 4, "used": 3}
    assert [v["used"] for v in body["views"]] == [True, True, True, False, False]
    assert body["views"][4] == {"face": False, "used": False}
    fused = np.asarray(body["embedding"])
    assert abs(np.linalg.norm(fused) - 1.0) < 1e-5 and len(fused) == D
    expected = fusion.fuse([client.faces[c] for c in [(200, 10, 10), (190, 20, 10), (210, 5, 15)]],
                           [0.5 + 0.5 * q for q in (0.9, 0.7, 0.6)], [(512, float(w)) for w in SW])
    assert np.allclose(fused, expected, atol=1e-6)
    # Nearer the person than any one view.
    assert float(fused @ client.person) > max(float(client.faces[c] @ client.person)
                                              for c in [(200, 10, 10), (190, 20, 10), (210, 5, 15)])
    # Calibrated as the fused template, with what learning needs.
    assert np.allclose(client.stub.calibrated[-1], body["embedding"])
    assert body["calibration"]["update"] == {"K": 3, "shift": 0.0524}
    assert body["calibration"]["gates"]["1e-6"] == 0.3764
    assert body["segments"] == [[512, pytest.approx(float(w))] for w in SW]
    assert body["model_version"] == ayonix_engine.ENGINE_ID


def test_views_seen_before_are_not_embedded_again(client):
    views = [image((200, 10, 10)), image((190, 20, 10))]
    client.post("/extract", json={"image": views[0], "images": views})
    n = len(client.seen)
    client.post("/extract", json={"image": views[0], "images": views + [image((210, 5, 15))]})
    assert len(client.seen) == n + 1                  # only the new view


def test_no_face_in_any_view_is_no_face(client):
    r = client.post("/extract", json={"image": image((0, 0, 0)), "images": [image((0, 0, 0)), image((1, 1, 1))]})
    assert r.status_code == 200 and r.json()["no_face"] and r.json()["fused"]["faces"] == 0


def test_one_image_is_read_as_before(client):
    r = client.post("/extract", json={"image": image((200, 10, 10))})
    body = r.json()
    assert r.status_code == 200 and "fused" not in body and "views" not in body
    assert np.allclose(body["embedding"], client.faces[(200, 10, 10)], atol=1e-6)
    # images with a single entry: the same.
    r = client.post("/extract", json={"image": image((200, 10, 10)), "images": [image((200, 10, 10))]})
    assert "fused" not in r.json()


def test_an_unreadable_view_among_others_is_no_face_not_an_error(client):
    r = client.post("/extract", json={"image": image((200, 10, 10)),
                                      "images": [image((200, 10, 10)), "data:image/png;base64,bm9wZQ=="]})
    assert r.status_code == 200 and r.json()["fused"] == {"views": 2, "faces": 1, "used": 1}
