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
from app.face_boxes import same_face  # noqa: E402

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
        self.qualities = None                         # an engine without the frame-quality model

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

    def quality(self, raws):
        return None if self.qualities is None else np.array([self.qualities(np.asarray(r)) for r in raws])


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

    async def detect(img, closeup_retry=False, prefer_box=None):
        colour = tuple(int(c) for c in img[0, 0])
        seen.append(colour)
        emb = faces.get(colour)
        # Each view's face is at 1,1-10,10; asked about elsewhere, there is none.
        if emb is None or (prefer_box is not None and not same_face(prefer_box, (1, 1, 10, 10))):
            return []
        return [{"embedding": emb.tolist(), "confidence": 0.8, "bbox": [1, 1, 10, 10]}]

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


def test_the_photos_face_is_read_where_the_device_says_it_is(client):
    views = [image((200, 10, 10)), image((190, 20, 10)), image((210, 5, 15))]
    body = client.post("/extract", json={"image": views[0], "images": views, "face_box": [0, 0, 11, 11]}).json()
    assert body["no_face"] is False and body["fused"]["used"] == 3
    assert body["bbox"] == [1, 1, 10, 10]


def test_no_face_where_the_device_says_is_no_face_whatever_the_other_views_hold(client):
    # The device's box is on a pattern beside the face in its photo: the other
    # views, read for their main face, would give that face's template.
    views = [image((200, 10, 10)), image((190, 20, 10)), image((210, 5, 15))]
    body = client.post("/extract", json={"image": views[0], "images": views, "face_box": [11, 11, 16, 16]}).json()
    assert body["no_face"] is True and body["embedding"] is None


def test_without_a_face_in_the_photo_the_box_returned_is_none_not_another_views(client):
    views = [image((0, 0, 0)), image((190, 20, 10)), image((210, 5, 15))]
    body = client.post("/extract", json={"image": views[0], "images": views}).json()
    assert body["no_face"] is False
    assert body["bbox"] is None                       # another view's box is in that view's pixels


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


def test_with_the_quality_model_the_best_three_agreeing_views_are_fused_equally(client):
    """The SDK's track fusion: by the engine's own frame quality, a turned or blurred view is left out."""
    colours = [(200, 10, 10), (190, 20, 10), (210, 5, 15), (205, 15, 12), (10, 10, 200)]
    extra = template(5, near=client.person)
    client.faces[(205, 15, 12)] = extra
    by_bytes = {client.faces[c].tobytes(): v for c, v in zip(colours, [0.55, 0.71, 0.66, 0.62, 0.9])}
    client.stub.qualities = lambda r: by_bytes.get(np.asarray(r, np.float32).tobytes(), 0.5)
    views = [image(c) for c in colours]
    body = client.post("/extract", json={"image": views[0], "images": views[:5], "weights": [1, 0.1, 0.1, 0.1, 1]}).json()
    assert body["fused"]["used"] == 3 and body["fused"]["best_of"] == 3
    # The stranger (best quality, but disagrees) and the worst view stay out.
    assert [v["used"] for v in body["views"]] == [False, True, True, True, False]
    assert body["views"][1]["quality"] == 0.71
    expected = fusion.fuse([client.faces[c] for c in [(190, 20, 10), (210, 5, 15), (205, 15, 12)]], None,
                           [(512, float(w)) for w in SW])
    assert np.allclose(body["embedding"], expected, atol=1e-6)


def test_one_view_reports_its_quality(client):
    client.stub.qualities = lambda r: 0.64
    body = client.post("/extract", json={"image": image((200, 10, 10))}).json()
    assert body["quality"] == 0.64
