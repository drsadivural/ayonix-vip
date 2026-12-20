"""
Tests for engine selection, lifecycle and the Ayonix wrapper.

The real ayonix_frs_1n package is ~1.9 GB and its recognition weights are
licensed for non-commercial use, so it is never in this repository or in CI.
These run against a stand-in package with the same layout and the same SDK
interface — including the SDK's calibration formula — so what is tested is
this server's wiring: which engine gets chosen, what happens when it cannot
start, how faces are cropped for it, and whether the calibration it publishes
reproduces the confidence it reports. The real engine was exercised end to
end separately (see the pull request).
"""
from __future__ import annotations

import json
import math
import sys
import textwrap
import time
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app import ayonix_engine  # noqa: E402

FAKE_SDK = textwrap.dedent('''
    """Stand-in for ayonix_frs.py: same interface, same calibration maths."""
    import numpy as np
    D = 1536
    calls = []

    class _Emb:
        def embed_array(self, bgr):
            calls.append(bgr.shape)
            if bgr.mean() < 1:            # an all-black crop holds no face
                return None
            v = np.random.default_rng(int(bgr.mean() * 1000)).normal(size=D).astype(np.float32)
            return v / np.linalg.norm(v)
        def close(self):
            pass

    class AyonixFRS:
        def __init__(self, profile="general", device="auto"):
            if profile == "boom":
                raise RuntimeError("embed_server exited during init")
            self.profile, self.provider = profile, "CPU"
            self.emb, self._U = _Emb(), None
            c = np.random.default_rng(7).normal(size=(64, D)).astype(np.float32)
            self.cohort = c / np.linalg.norm(c, axis=1, keepdims=True)
            self.A, self.B = 4.2184, 6.1676
            self.thr_1to1 = {"1e-3": 0.2424, "1e-4": 0.2939, "1e-5": 0.3391, "1e-6": 0.3764}
        def _adapt(self, X):
            return X
        def _confidence(self, cos_vec, probe):          # copied from the SDK
            sc = probe @ self.cohort.T
            mu, sd = float(sc.mean()), float(sc.std()) + 1e-9
            z = (cos_vec - mu) / sd
            return 1.0 / (1.0 + np.exp(-self.A * (z - self.B)))
        def confidence_from_cosine(self, cos, fmr="1e-5"):
            return float(1.0 / (1.0 + 10.0 ** (-(cos - 0.3391) * 25)))
        def close(self):
            pass
''')


@pytest.fixture
def fake_home(tmp_path):
    """A package directory the server accepts as an ayonix_frs_1n install."""
    home = tmp_path / "ayonix_frs_1n"
    (home / "python").mkdir(parents=True)
    (home / "config" / "models").mkdir(parents=True)
    (home / "python" / "ayonix_frs.py").write_text(FAKE_SDK)
    (home / "config" / "config.json").write_text(json.dumps({"detector_model": "models/det_10g.onnx"}))
    (home / "config" / "models" / "det_10g.onnx").write_bytes(b"")
    (home / "VERSION").write_text("ayonix-frs-1n 1.9.0 (engine 003 + profiles; built 2026-10-16)\n")
    yield str(home)
    sys.modules.pop("ayonix_frs", None)
    sys.path[:] = [p for p in sys.path if not p.startswith(str(tmp_path))]


@pytest.fixture(autouse=True)
def reset_engine():
    ayonix_engine._reset_for_tests()
    yield
    ayonix_engine._reset_for_tests()


def settings_for(home, engine="auto", profile="general"):
    return SimpleNamespace(face_engine=engine, ayonix_frs_home=home, ayonix_profile=profile,
                           ayonix_device="cpu", ayonix_crop_margin=0.6)


def wait_until_settled():
    for _ in range(200):
        if ayonix_engine.status()["state"] in ("ready", "failed", "disabled"):
            return
        time.sleep(0.01)


class TestSelection:
    def test_auto_picks_ayonix_when_the_package_is_mounted(self, fake_home):
        assert ayonix_engine.select("auto", fake_home) == "ayonix"

    def test_auto_keeps_arcface_without_the_package(self, tmp_path):
        # An installation that has not mounted the package must keep working
        # exactly as before, on the ArcFace models it already has.
        assert ayonix_engine.select("auto", str(tmp_path / "absent")) == "arcface"

    def test_an_explicit_choice_wins(self, fake_home, tmp_path):
        assert ayonix_engine.select("arcface", fake_home) == "arcface"
        assert ayonix_engine.select("ayonix", str(tmp_path / "absent")) == "ayonix"

    def test_a_typo_is_an_error_not_a_silent_default(self, fake_home):
        with pytest.raises(ValueError):
            ayonix_engine.select("ayonyx", fake_home)

    def test_a_package_without_its_detector_is_not_accepted(self, fake_home):
        (Path(fake_home) / "config" / "models" / "det_10g.onnx").unlink()
        assert not ayonix_engine.package_present(fake_home)


class TestLifecycle:
    def test_arcface_selection_means_no_engine(self, tmp_path):
        assert ayonix_engine.start(settings_for(str(tmp_path / "absent"))) == "arcface"
        assert ayonix_engine.active() is None
        assert ayonix_engine.status()["state"] == "disabled"

    def test_engine_comes_up_in_the_background(self, fake_home):
        ayonix_engine.start(settings_for(fake_home))
        eng = ayonix_engine.active(wait=5)
        assert eng is not None and eng.version == "ayonix-frs-1n 1.9.0"
        st = ayonix_engine.status()
        assert st["state"] == "ready" and st["dim"] == 1536 and st["id"] == "ayonix-frs-003"

    def test_a_selected_engine_that_cannot_start_fails_loudly(self, fake_home):
        # Falling back to ArcFace here would embed probes in a space the
        # gallery is not in: everyone would quietly stop matching.
        ayonix_engine.start(settings_for(fake_home, engine="ayonix", profile="boom"))
        wait_until_settled()
        assert ayonix_engine.status()["state"] == "failed"
        assert "embed_server exited during init" in ayonix_engine.status()["error"]
        with pytest.raises(ayonix_engine.EngineUnavailable, match="embed_server exited"):
            ayonix_engine.active(wait=1)

    def test_forcing_ayonix_without_the_package_fails_with_the_reason(self, tmp_path):
        ayonix_engine.start(settings_for(str(tmp_path / "absent"), engine="ayonix"))
        wait_until_settled()
        with pytest.raises(ayonix_engine.EngineUnavailable, match="no ayonix_frs_1n package"):
            ayonix_engine.active(wait=1)

    def test_start_is_idempotent(self, fake_home):
        assert ayonix_engine.start(settings_for(fake_home)) == "ayonix"
        assert ayonix_engine.start(settings_for(fake_home, engine="arcface")) == "ayonix"


class TestWrapper:
    @pytest.fixture
    def engine(self, fake_home):
        return ayonix_engine.AyonixEngine(fake_home, profile="general", device="cpu", crop_margin=0.6)

    def test_faces_reach_the_engine_with_context_not_a_tight_box(self, engine):
        sdk = sys.modules["ayonix_frs"]
        img = np.full((400, 400, 3), 120, np.uint8)
        engine.embed_face(img, (150, 150, 250, 250))       # a 100 px face
        h, w = sdk.calls[-1][:2]
        # 100 px face + 60 px of context on every side.
        assert (h, w) == (220, 220)

    def test_the_crop_is_clamped_to_the_frame(self, engine):
        sdk = sys.modules["ayonix_frs"]
        engine.embed_face(np.full((300, 300, 3), 120, np.uint8), (0, 0, 100, 100))
        assert sdk.calls[-1][:2] == (160, 160)

    def test_a_degenerate_box_is_not_sent_to_the_engine(self, engine):
        sdk = sys.modules["ayonix_frs"]
        before = len(sdk.calls)
        assert engine.embed_face(np.full((100, 100, 3), 120, np.uint8), (50, 50, 50, 50)) is None
        assert len(sdk.calls) == before

    def test_published_calibration_reproduces_the_reported_confidence(self, engine):
        # The contract the hosted matcher relies on: given only a raw cosine
        # and these four numbers, compute the same confidence the server does.
        rng = np.random.default_rng(3)
        probe = rng.normal(size=1536).astype(np.float32); probe /= np.linalg.norm(probe)
        gallery = rng.normal(size=(5, 1536)).astype(np.float32)
        gallery[0] = probe * 0.8 + gallery[0] * 0.05
        gallery /= np.linalg.norm(gallery, axis=1, keepdims=True)

        cos, conf = engine.score(probe, gallery)
        cal = engine.calibration(probe)
        for c, expected in zip(cos, conf):
            z = (c - cal["mu"]) / cal["sd"]
            assert 1 / (1 + math.exp(-cal["A"] * (z - cal["B"]))) == pytest.approx(expected, abs=1e-9)
        assert cal["profile"] == "general"
        # The SDK's own 1:1 threshold at FMR 1e-5: the floor every match must reach.
        assert cal["gate"] == pytest.approx(0.3391)

    def test_calibration_without_published_thresholds_has_no_gate(self, engine):
        # An SDK too old to publish its 1:1 thresholds: the calibration still
        # works, the matcher falls back to the confidence threshold alone.
        engine.frs.thr_1to1 = {}
        cal = engine.calibration(np.ones(1536, np.float32) / math.sqrt(1536))
        assert "gate" not in cal and set(cal) >= {"mu", "sd", "A", "B"}

    def test_calibration_carries_every_gate_and_the_sdks_update_rule(self, engine):
        # What learning from sure camera matches goes by: the stricter gates,
        # and the SDK's template-updating rule (K captures, scored `shift` lower).
        engine.frs.upd = {"K": 3, "card_weight": "equal", "thr_upd": 0.3915}
        cal = engine.calibration(np.ones(1536, np.float32) / math.sqrt(1536))
        assert cal["gates"]["1e-6"] == pytest.approx(0.3764) and cal["gates"]["1e-3"] == pytest.approx(0.2424)
        assert cal["update"]["K"] == 3 and cal["update"]["shift"] == pytest.approx(0.0524)
        engine.frs.upd = None                     # a profile without updating (video): no rule
        assert "update" not in engine.calibration(np.ones(1536, np.float32) / math.sqrt(1536))

    def test_the_networks_weights_divide_the_template(self, engine):
        engine.frs._sw = np.sqrt(np.array([0.5, 0.25, 0.25], np.float32))
        segs = engine.segments()
        assert [s for s, _w in segs] == [512, 512, 512]
        assert [w for _s, w in segs] == pytest.approx([math.sqrt(0.5), 0.5, 0.5])
        assert engine.same_person_cosine() == pytest.approx(0.2424)
        del engine.frs._sw
        assert engine.segments() is None

    def test_one_to_one_uses_the_gate_confidence(self, engine):
        probe = np.ones(1536, np.float32) / math.sqrt(1536)
        _, conf = engine.score_1to1(probe, probe[None, :])
        assert conf[0] == pytest.approx(engine.frs.confidence_from_cosine(1.0))
