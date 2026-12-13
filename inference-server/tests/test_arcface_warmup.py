"""
The ArcFace models are loaded when the server starts, not when the first face
arrives, and they are loaded once.

With the Ayonix engine selected there is a background boot; with ArcFace there
was none, so the first camera frame after a restart waited for two ONNX
sessions to load. The server now loads them at start-up on a thread, which
means a warm-up and a first request can ask at the same moment: the load has
to happen once, whoever asks first.

onnxruntime is not needed here (and is not in requirements-test.txt): a stand-in
module counts the sessions it is asked to build.
"""
from __future__ import annotations

import sys
import threading
import time
import types
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app import face_engine, main  # noqa: E402


class FakeOrt(types.ModuleType):
    """onnxruntime with a slow InferenceSession that remembers what it was given."""

    def __init__(self):
        super().__init__("onnxruntime")
        self.built = []

    def InferenceSession(self, path, providers=None):  # noqa: N802 - the real name
        time.sleep(0.05)  # long enough for every thread to be waiting on it
        self.built.append(Path(path).name)
        return types.SimpleNamespace(path=path)


@pytest.fixture
def models(tmp_path, monkeypatch):
    for name in ("det_10g.onnx", "w600k_r50.onnx"):
        (tmp_path / name).write_bytes(b"not a real model")
    ort = FakeOrt()
    monkeypatch.setitem(sys.modules, "onnxruntime", ort)
    monkeypatch.setattr(face_engine, "_offline_sessions", None)
    return tmp_path, ort


def test_models_load_once_however_many_ask_at_the_same_time(models):
    folder, ort = models
    got, errors = [], []

    def ask():
        try:
            got.append(face_engine._get_offline_sessions(str(folder)))
        except Exception as e:  # pragma: no cover - the assertion below reports it
            errors.append(e)

    threads = [threading.Thread(target=ask) for _ in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(10)

    assert not errors
    assert len(got) == 8 and all(s is got[0] for s in got), "every caller must get the same sessions"
    assert sorted(ort.built) == ["det_10g.onnx", "w600k_r50.onnx"], f"loaded more than once: {ort.built}"


def test_warmup_loads_the_models_it_is_pointed_at(models, monkeypatch):
    folder, ort = models
    monkeypatch.setattr(main.settings, "models_dir", str(folder))
    main._warm_arcface()
    assert sorted(ort.built) == ["det_10g.onnx", "w600k_r50.onnx"]
    # And a request after it does not load them again.
    face_engine._get_offline_sessions(str(folder))
    assert len(ort.built) == 2


def test_warmup_with_no_models_logs_and_does_not_raise(tmp_path, monkeypatch, caplog):
    monkeypatch.setitem(sys.modules, "onnxruntime", FakeOrt())
    monkeypatch.setattr(face_engine, "_offline_sessions", None)
    monkeypatch.setattr(main.settings, "models_dir", str(tmp_path))  # empty
    with caplog.at_level("ERROR"):
        main._warm_arcface()  # runs on a thread at start-up: it must not take the server down
    assert "did not load" in caplog.text and "det_10g.onnx" in caplog.text
    # The failure is not remembered: once the models are installed, the next request loads them.
    assert face_engine._offline_sessions is None
