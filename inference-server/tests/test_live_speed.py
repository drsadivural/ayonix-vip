"""
What keeps a live match fast, pinned.

The webcam loop sends a face crop a few hundred pixels across, several times
a second, and most indoor frames are dark enough for the low-light branch of
preprocess_frame. Two things there cost more than the whole rest of a match:

  * a non-local-means denoise in the low-light branch: 260 ms per webcam
    frame on x86, 400-600 ms on the ARM server;
  * detecting at 640x640 whatever the image size, so a 350-pixel crop was
    scaled up to four times its pixels before the detector ran.

No model is loaded: these check the pre-processing and the size choice.
"""
from __future__ import annotations

import sys
from pathlib import Path

import cv2
import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app import face_engine  # noqa: E402
from app.face_engine import detection_size_for, preprocess_frame  # noqa: E402


@pytest.mark.parametrize("h, w, expected", [
    (350, 349, 352),    # the console's face crop: its own size, not 640
    (281, 280, 288),
    (480, 640, 640),    # a whole webcam frame: as before
    (1080, 1920, 1920),  # larger than 640: capped by the caller (OFFLINE_DET_SIZE), as before
    (90, 120, 160),     # tiny: the detector's floor
    (160, 160, 160),
    (161, 100, 192),
])
def test_detection_size_never_enlarges_the_image(h, w, expected):
    size = detection_size_for(h, w)
    assert size == expected
    assert size % 32 == 0


def dark_frame():
    rng = np.random.default_rng(0)
    return np.clip(rng.normal(55, 20, (480, 640, 3)), 0, 255).astype(np.uint8)


def test_the_low_light_branch_does_not_run_the_slow_denoise(monkeypatch):
    def slow(*a, **k):
        raise AssertionError("fastNlMeansDenoisingColored is far too slow for a live frame")

    monkeypatch.setattr(cv2, "fastNlMeansDenoisingColored", slow)
    monkeypatch.setenv("FRAME_ENHANCE_LOW_LIGHT", "1")
    frame = dark_frame()
    out = preprocess_frame(frame, source="test", enhance=True)
    assert out.shape == frame.shape and out.dtype == np.uint8
    # It still brightens a dark frame (gamma + CLAHE).
    assert out.mean() > frame.mean() + 10


def test_enhance_false_leaves_the_pixels_alone(monkeypatch):
    monkeypatch.setenv("FRAME_ENHANCE_LOW_LIGHT", "1")
    frame = dark_frame()
    assert np.array_equal(preprocess_frame(frame, source="test", enhance=False), frame)


def test_detection_runs_at_the_crop_size(monkeypatch):
    """detect_faces_offline asks the detector for the crop's own size."""
    seen = {}

    class Det:
        def get_inputs(self):
            return [type("I", (), {"name": "input.1", "shape": [1, 3, "?", "?"]})()]

        def run(self, _, feeds):
            seen["shape"] = feeds["input.1"].shape
            n = lambda s: (seen["shape"][2] // s) * (seen["shape"][3] // s) * 2  # noqa: E731
            return ([np.zeros((n(s), 1), np.float32) for s in (8, 16, 32)]
                    + [np.zeros((n(s), 4), np.float32) for s in (8, 16, 32)]
                    + [np.zeros((n(s), 10), np.float32) for s in (8, 16, 32)])

    monkeypatch.setattr(face_engine, "_get_offline_sessions", lambda *_a, **_k: {"det": Det(), "rec": None})
    monkeypatch.delenv("OFFLINE_DET_SIZE", raising=False)
    crop = np.full((350, 349, 3), 128, np.uint8)
    assert face_engine.detect_faces_offline(crop, "/nowhere", max_faces=1) == []
    assert seen["shape"][2:] == (352, 352)
    frame = np.full((480, 640, 3), 128, np.uint8)
    face_engine.detect_faces_offline(frame, "/nowhere", max_faces=1)
    assert seen["shape"][2:] == (640, 640)
