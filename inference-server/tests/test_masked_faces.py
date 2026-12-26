"""
Masked and visor-cut faces: the Ayonix SDK's occlusion variants (README
"First visits: occlusion variants of the card").

An enrolment photo gets two more templates, of a masked and of a visor-cut
version of it (the SDK's occlusion.py, placed by the eye centres the engine
finds). A face to identify carries its occlusion index (how much more it
resembles masked and visor-cut versions of the engine's reference photos than
the photos themselves); past the profile's line it counts as occluded, and is
matched against the versions too, at the stricter occluded-face gates.

These run against a stand-in package with the SDK's interface (the real one is
licensed for non-commercial use and never in the repository), so what is
tested is this server's wiring.
"""
from __future__ import annotations

import base64
import json
import sys
import textwrap
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

cv2 = pytest.importorskip("cv2")

from fastapi.testclient import TestClient  # noqa: E402

from app import ayonix_engine, main  # noqa: E402

D = 1536
KEY = "test-key"

FAKE_SDK = textwrap.dedent('''
    """Stand-in for ayonix_frs.py with the occlusion parts of its interface."""
    import os
    import numpy as np
    import cv2
    D = 1536
    seen = []

    def _vec(img):
        # A template that depends on what the engine is shown.
        v = np.random.default_rng(int(img.astype(np.int64).sum()) % (2 ** 32)).normal(size=D).astype(np.float32)
        return v / np.linalg.norm(v)

    class _Emb:
        def embed(self, path):
            img = cv2.imread(path); seen.append(("embed", img.shape))
            return None if img.mean() < 1 else _vec(img)
        def embed_eyes(self, path):
            img = cv2.imread(path); seen.append(("eyes", img.shape))
            if img.mean() < 1:
                return None, None
            h, w = img.shape[:2]
            return _vec(img), np.array([w * 0.35, h * 0.4, w * 0.65, h * 0.4], np.float32)
        def embed_array(self, bgr):
            return None if bgr.mean() < 1 else _vec(bgr)
        def close(self):
            pass

    class AyonixFRS:
        def __init__(self, profile="general", device="auto"):
            self.profile, self.provider = profile, "CPU"
            self.emb, self._U = _Emb(), None
            c = np.random.default_rng(7).normal(size=(64, D)).astype(np.float32)
            self.cohort = c / np.linalg.norm(c, axis=1, keepdims=True)
            self.A, self.B = 4.2184, 6.1676
            self.thr_1to1 = {"1e-3": 0.2424, "1e-4": 0.2939, "1e-5": 0.3391, "1e-6": 0.3764}
            self.thr_occ = {} if profile == "plain" else {"1e-3": 0.2665, "1e-4": 0.319, "1e-5": 0.365, "1e-6": 0.4008}
            self.occ_tau = None if profile == "plain" else 0.0183
            self.occ_delta = 0.0
            self._ref = None
            if self.thr_occ:
                # Reference photos and their masked / visor-cut versions: each
                # version shares a direction with every other of its kind.
                rng = np.random.default_rng(11)
                card = rng.normal(size=(50, D)); card /= np.linalg.norm(card, axis=1, keepdims=True)
                def kind(seed):
                    d = np.random.default_rng(seed).normal(size=D); d /= np.linalg.norm(d)
                    X = card + 1.2 * d; return (X / np.linalg.norm(X, axis=1, keepdims=True)).astype(np.float32), d
                (mask, self.mask_dir), (visor, _d) = kind(21), kind(22)
                self._ref = (card.astype(np.float32), mask, visor)
        def _adapt(self, X):
            return X
        def occlusion_index(self, probe):              # the SDK's formula
            Rc, Rm, Rv = self._ref
            return float((np.maximum(Rm @ probe, Rv @ probe) - Rc @ probe).mean())
        def close(self):
            pass
''')

FAKE_OCCLUSION = textwrap.dedent('''
    """Stand-in for occlusion.py: a pale mask over the lower face, a dark band over the brow."""
    import numpy as np
    KINDS = ("mask", "visor")
    def variants(img, eyes, kinds=KINDS):
        h = img.shape[0]; ey = int((eyes[1] + eyes[3]) / 2)
        m = img.copy(); m[ey + h // 8:] = (236, 238, 240)
        v = img.copy(); v[: max(0, ey - h // 10)] = (70, 72, 75)
        return {"mask": m, "visor": v}
''')


@pytest.fixture
def fake_home(tmp_path):
    home = tmp_path / "ayonix_frs_1n"
    (home / "python").mkdir(parents=True)
    (home / "config" / "models").mkdir(parents=True)
    (home / "python" / "ayonix_frs.py").write_text(FAKE_SDK)
    (home / "python" / "occlusion.py").write_text(FAKE_OCCLUSION)
    (home / "config" / "config.json").write_text(json.dumps({}))
    (home / "config" / "models" / "det_10g.onnx").write_bytes(b"")
    (home / "VERSION").write_text("ayonix-frs-1n 1.14.0 (engine 003; built 2026-10-26)\n")
    yield str(home)
    for mod in ("ayonix_frs", "occlusion"):
        sys.modules.pop(mod, None)
    sys.path[:] = [p for p in sys.path if not p.startswith(str(tmp_path))]


def engine(home, profile="general"):
    return ayonix_engine.AyonixEngine(home, profile=profile, device="cpu")


def unit(v):
    v = np.asarray(v, dtype=np.float64)
    return v / np.linalg.norm(v)


class TestOcclusionRule:
    def test_the_profile_rule_is_published_with_the_calibration(self, fake_home):
        eng = engine(fake_home)
        rule = eng.occlusion_rule()
        assert rule == {"gates": {"1e-3": 0.2665, "1e-4": 0.319, "1e-5": 0.365, "1e-6": 0.4008}, "tau": 0.0183, "delta": 0.0}
        probe = unit(np.random.default_rng(1).normal(size=D))
        assert eng.calibration(probe)["occ"] == rule

    def test_a_profile_without_it_changes_nothing(self, fake_home):
        eng = engine(fake_home, profile="plain")
        probe = unit(np.random.default_rng(1).normal(size=D))
        assert eng.occlusion_rule() is None
        assert eng.occlusion(probe) is None
        assert "occ" not in eng.calibration(probe)
        assert eng.variants(np.full((64, 64, 3), 128, np.uint8)) == (None, {})


class TestOcclusionIndex:
    def test_a_masked_face_is_occluded_and_a_plain_one_is_not(self, fake_home):
        eng = engine(fake_home)
        rng = np.random.default_rng(5)
        plain = unit(rng.normal(size=D))
        masked = unit(plain + 1.2 * eng.frs.mask_dir)
        a, b = eng.occlusion(plain), eng.occlusion(masked)
        assert a["occluded"] is False and b["occluded"] is True
        assert b["index"] > 0.0183 > a["index"]

    def test_it_is_the_sdks_own_number(self, fake_home):
        eng = engine(fake_home)
        probe = unit(np.random.default_rng(9).normal(size=D) + eng.frs.mask_dir)
        assert eng.occlusion(probe)["index"] == pytest.approx(eng.frs.occlusion_index(probe.astype(np.float32)), abs=1e-6)


class TestVariants:
    def test_a_masked_and_a_visor_cut_version_from_the_faces_own_crop(self, fake_home):
        eng = engine(fake_home)
        photo = np.random.default_rng(3).integers(40, 220, size=(300, 260, 3), dtype=np.uint8)
        crop = eng.face_crop(photo, (80, 70, 180, 190))
        base, versions = eng.variants(crop)
        assert set(versions) == {"mask", "visor"}
        for v in versions.values():
            assert v.shape == (D,) and abs(np.linalg.norm(v) - 1) < 1e-5
        # The crop's own template: what /extract stores for this face.
        assert np.allclose(base, eng.embed_face(photo, (80, 70, 180, 190)), atol=1e-6)
        # Each version is its own template, not the photo's again.
        assert float(base @ versions["mask"]) < 0.99 and float(base @ versions["visor"]) < 0.99

    def test_no_eyes_found_no_versions(self, fake_home):
        eng = engine(fake_home)
        assert eng.variants(np.zeros((64, 64, 3), np.uint8)) == (None, {})


class TestTheFaceReadIsTheFaceDetected:
    """embed_face: the engine finds the face in the crop it is given itself;
    its eyes must be in the box the detector found, or there is no template
    (a box on a pattern with a real face in the margin read that face)."""

    def test_a_face_whose_eyes_are_in_the_box_is_read(self, fake_home):
        eng = engine(fake_home)
        photo = np.random.default_rng(5).integers(40, 220, size=(300, 260, 3), dtype=np.uint8)
        vec = eng.embed_face(photo, (80, 70, 180, 190))
        assert vec is not None and vec.shape == (D,)

    def test_a_face_read_beside_the_box_gives_no_template(self, fake_home, monkeypatch):
        eng = engine(fake_home)
        photo = np.random.default_rng(5).integers(40, 220, size=(300, 260, 3), dtype=np.uint8)
        real = eng.frs.emb.embed_eyes

        def beside(path):
            vec, _eyes = real(path)
            h, w = cv2.imread(path).shape[:2]
            return vec, np.array([w * 0.85, h * 0.9, w * 0.97, h * 0.9], np.float32)   # in the crop's corner

        monkeypatch.setattr(eng.frs.emb, "embed_eyes", beside)
        assert eng.embed_face(photo, (80, 70, 180, 190)) is None

    def test_an_engine_without_eye_centres_reads_as_before(self, fake_home, monkeypatch):
        eng = engine(fake_home)
        photo = np.random.default_rng(5).integers(40, 220, size=(300, 260, 3), dtype=np.uint8)
        monkeypatch.delattr(type(eng.frs.emb), "embed_eyes")
        crop = eng.face_crop(photo, (80, 70, 180, 190))
        assert np.allclose(eng.embed_face(photo, (80, 70, 180, 190)), eng.frs.emb.embed_array(crop))


# ── the routes ─────────────────────────────────────────────────

class StubEngine:
    """The parts of AyonixEngine /variants and /extract use."""

    def __init__(self, supported=True):
        self.supported = supported
        self.crops = []

    def occlusion_rule(self):
        return {"gates": {"1e-5": 0.365}, "tau": 0.0183, "delta": 0.0} if self.supported else None

    def occlusion(self, emb):
        if not self.supported:
            return None
        return {"index": 0.031, "occluded": True}

    def calibration(self, emb):
        out = {"mu": 0.01, "sd": 0.05, "A": 4.2184, "B": 6.1676, "gate": 0.3391}
        if self.supported:
            out["occ"] = self.occlusion_rule()
        return out

    def segments(self):
        return None

    def quality(self, raws):
        return None

    def face_crop(self, image, bbox):
        return image

    def variants(self, crop):
        self.crops.append(crop.shape)
        rng = np.random.default_rng(int(crop.sum()) % 1000)
        mk = lambda: unit(rng.normal(size=D)).astype(np.float32)  # noqa: E731
        return mk(), {"mask": mk(), "visor": mk()}


def image(colour, size=40):
    ok, buf = cv2.imencode(".png", np.full((size, size, 3), colour, np.uint8))
    return "data:image/png;base64," + base64.b64encode(buf.tobytes()).decode("ascii")


@pytest.fixture
def client(monkeypatch, tmp_path):
    monkeypatch.setenv("AYONIX_API_KEY", KEY)
    monkeypatch.setattr(main.settings, "offline_mode", True)
    monkeypatch.setattr(main.settings, "db_path", str(tmp_path / "g.db"))
    monkeypatch.setattr(main, "_offline_db", None)
    ayonix_engine._reset_for_tests()
    state = SimpleNamespace(engine=StubEngine(), shapes=[])
    monkeypatch.setattr(ayonix_engine, "_selected", "ayonix")
    monkeypatch.setattr(ayonix_engine, "active", lambda wait=120.0: state.engine)

    async def detect(img, max_faces=20, threshold=None):
        state.shapes.append(img.shape)
        if int(img[img.shape[0] // 2, img.shape[1] // 2, 0]) == 0:
            return []                                   # nobody here
        if img.shape[0] == 40 and int(img[0, 0, 1]) == 99:
            return []                                   # a close-up the detector misses as sent
        return [{"embedding": unit(np.ones(D)).tolist(), "confidence": 0.9, "bbox": [2.0, 2.0, 30.0, 30.0]}]

    async def detect_one(img, closeup_retry=False):
        return await detect(img)

    monkeypatch.setattr(main, "_detect_async", detect)
    monkeypatch.setattr(main, "_detect_one_async", detect_one)
    c = TestClient(main.app, headers={"X-Ayonix-Token": KEY})
    c.state = state
    yield c
    ayonix_engine._reset_for_tests()


def test_variants_of_an_enrolment_photo(client):
    r = client.post("/variants", json={"image": image((120, 130, 140))})
    assert r.status_code == 200
    body = r.json()
    assert body["supported"] is True and body["no_face"] is False
    assert [v["kind"] for v in body["variants"]] == ["mask", "visor"]
    assert all(len(v["embedding"]) == D for v in body["variants"])
    assert len(body["template"]) == D
    assert body["model_version"] == ayonix_engine.ENGINE_ID


def test_a_close_up_is_found_with_the_margin_and_its_versions_made_from_the_padded_photo(client):
    r = client.post("/variants", json={"image": image((120, 99, 140)), "closeup_retry": True})
    body = r.json()
    assert body["no_face"] is False and len(body["variants"]) == 2
    first, second = client.state.shapes[-2:]
    assert first[0] == 40 and second[0] > 40              # looked again with a margin
    assert client.state.engine.crops[-1][0] == second[0]   # and cut from that photo


def test_no_face_no_versions(client):
    body = client.post("/variants", json={"image": image((0, 0, 0))}).json()
    assert body["supported"] is True and body["no_face"] is True and body["variants"] == []


def test_an_engine_without_the_rule_says_so(client):
    client.state.engine = StubEngine(supported=False)
    body = client.post("/variants", json={"image": image((120, 130, 140))}).json()
    assert body == {**body, "supported": False, "variants": []}
    assert client.state.engine.crops == []


def test_extract_reports_how_occluded_the_face_looks(client):
    body = client.post("/extract", json={"image": image((120, 130, 140))}).json()
    assert body["occlusion"] == {"index": 0.031, "occluded": True}
    assert body["calibration"]["occ"]["gates"]["1e-5"] == 0.365
    client.state.engine = StubEngine(supported=False)
    body = client.post("/extract", json={"image": image((120, 130, 140))}).json()
    assert "occlusion" not in body and "occ" not in body["calibration"]


class TestFrameQuality:
    def test_the_sdks_quality_model_scores_each_template(self, fake_home):
        eng = engine(fake_home)
        assert eng.quality([np.ones(D)]) is None                   # a package without calib/quality.npz
        eng.frs._qm = ("W1", "b1", "W2", "b2")
        eng.frs._quality = lambda R: np.asarray(R)[:, 0] * 10       # stand-in for the SDK's MLP
        q = eng.quality([np.full(D, 0.05), np.full(D, 0.07)])
        assert q.shape == (2,) and q == pytest.approx([0.5, 0.7])
