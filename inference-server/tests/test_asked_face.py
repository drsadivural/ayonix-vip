"""
The face read is the one the caller asked about, not a stronger one beside it.

Reported: in the console's video check, a box over shelves and a sign was
labelled "Sadi Vural 100%". The picture sent for that box has half a face of
margin on each side; the detector here found his real face in the margin, the
strongest in the picture, read it, and his name came back for the shelves.

Callers now say where their face is (`face_box`); only a face that is that
face is read, and with none there, there is no face. The engine's own pass
must also have read the face the detector found (its eyes inside the box),
not another one in the margin it is given.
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

from app import ayonix_engine, face_engine, main  # noqa: E402
from app.face_boxes import (  # noqa: E402
    asked_faces, clamp, eyes_inside, iou, parse_box, same_face, shifted, SAME_FACE_IOU, SAME_FACE_SIZE_RATIO,
)

KEY = "test-key"

# The face asked about in the 240-pixel picture of a 120-pixel face, and the
# same cases the console's src/test/face-agreement.test.ts decides.
ASKED = (60.0, 60.0, 180.0, 180.0)
CASES = [
    ((70, 50, 175, 185), True),       # forehead to chin
    ((100, 70, 210, 190), True),      # a turned face's box shifts
    ((20, 20, 220, 220), True),       # drawn bigger, same centre
    ((150, 170, 230, 240), False),    # the real face beside the box
    ((0, 0, 58, 58), False),
    ((100, 100, 140, 140), False),    # a small face inside a big box
]


class TestBoxes:
    @pytest.mark.parametrize("found, same", CASES)
    def test_the_same_face_as_the_console_decides(self, found, same):
        assert same_face(ASKED, found) is same

    def test_the_rule_is_the_consoles(self):
        assert SAME_FACE_IOU == 0.3 and SAME_FACE_SIZE_RATIO == 2.0

    def test_a_callers_box_is_four_finite_numbers_in_order(self):
        assert parse_box([1, 2, 30, 40]) == (1.0, 2.0, 30.0, 40.0)
        for bad in (None, [1, 2, 3], [1, 2, 0, 40], ["a", 2, 3, 4], [1, 2, float("nan"), 4], "1,2,3,4"):
            assert parse_box(bad) is None

    def test_the_agreeing_faces_best_first(self):
        boxes = [(150, 170, 230, 240), (100, 70, 210, 190), (70, 50, 175, 185)]
        assert asked_faces(ASKED, boxes) == [2, 1]
        assert asked_faces(ASKED, [(0, 0, 58, 58)]) == []

    def test_helpers(self):
        assert shifted((1, 2, 3, 4), 10) == (11, 12, 13, 14)
        assert shifted(None, 10) is None
        assert clamp((-10, 5, 50, 300), 40, 200) == (0.0, 5.0, 40.0, 200.0)
        assert clamp((50, 5, 60, 10), 40, 200) is None
        assert iou((0, 0, 10, 10), (0, 0, 10, 10)) == 1.0

    def test_eyes_inside_a_face_and_not_beside_it(self):
        face = (60, 60, 180, 180)
        assert eyes_inside([95, 105, 145, 105], face)
        assert eyes_inside([58, 100, 120, 100], face)        # a turned face's far eye at the edge
        assert not eyes_inside([190, 200, 225, 200], face)   # the face in the margin


# ── the detector: only the asked face is read ───────────────────────────

A = np.array([20, 20, 80, 80], np.float32)       # the stronger face, beside
B = np.array([110, 110, 190, 190], np.float32)   # the face asked about


def _kps(box):
    x1, y1, x2, y2 = box
    w, h = x2 - x1, y2 - y1
    return np.array([[x1 + .3 * w, y1 + .4 * h], [x1 + .7 * w, y1 + .4 * h], [x1 + .5 * w, y1 + .6 * h],
                     [x1 + .35 * w, y1 + .8 * h], [x1 + .65 * w, y1 + .8 * h]], np.float32)


@pytest.fixture
def two_faces(monkeypatch):
    """A picture where the detector finds A (score .95) and B (.80); the
    template says which face was read (its first value: the box's x1)."""

    class Det:
        def get_inputs(self):
            return [type("I", (), {"name": "input.1", "shape": [1, 3, "?", "?"]})()]

        def run(self, _, feeds):
            return []

    boxes = np.stack([A, B])
    monkeypatch.setattr(face_engine, "_get_offline_sessions", lambda *_a, **_k: {"det": Det(), "rec": object()})
    monkeypatch.setattr(face_engine, "postprocess_fd",
                        lambda *_a, **_k: (boxes.copy(), np.array([.95, .80], np.float32), np.stack([_kps(A), _kps(B)])))
    monkeypatch.setattr(face_engine, "face_like_landmarks", lambda *_a, **_k: True)
    monkeypatch.setattr(face_engine, "_align_face", lambda _img, lm: lm)
    monkeypatch.setattr(face_engine, "_extract_embedding_offline", lambda _rec, lm: [float(lm[0][0])])
    return np.full((220, 220, 3), 128, np.uint8)


def _read(faces):
    """Which face each template came from: A or B, by its left eye's x."""
    return ["A" if abs(f["embedding"][0] - _kps(A)[0][0]) < 1 else "B" for f in faces]


class TestDetector:
    def test_without_a_box_the_strongest_face_is_read(self, two_faces):
        assert _read(face_engine.detect_faces_offline(two_faces, "/nowhere", max_faces=1)) == ["A"]

    def test_with_a_box_the_face_there_is_read_not_the_stronger_one_beside_it(self, two_faces):
        faces = face_engine.detect_faces_offline(two_faces, "/nowhere", max_faces=1, prefer_box=(105, 105, 195, 195))
        assert _read(faces) == ["B"]
        assert faces[0]["bbox"] == [110.0, 110.0, 190.0, 190.0]

    def test_with_no_face_where_the_box_is_there_is_none(self, two_faces):
        # The box over shelves next to both faces.
        assert face_engine.detect_faces_offline(two_faces, "/nowhere", max_faces=1, prefer_box=(150, 20, 210, 80)) == []

    def test_the_close_up_retry_moves_the_box_with_the_margin(self):
        seen = []

        def detect(img, box=None):
            seen.append((img.shape[0], box))
            if img.shape[0] == 100:
                return []                                           # missed as sent
            pad = (img.shape[0] - 100) // 2
            return [{"bbox": [box[0], box[1], box[2], box[3]], "landmarks": [], "embedding": [1.0]}] if box else []

        faces = face_engine.detect_with_closeup_retry(detect, np.full((100, 100, 3), 90, np.uint8), (10.0, 20.0, 60.0, 70.0))
        (h0, b0), (h1, b1) = seen
        pad = (h1 - 100) // 2
        assert b0 == (10.0, 20.0, 60.0, 70.0)
        assert b1 == (10.0 + pad, 20.0 + pad, 60.0 + pad, 70.0 + pad)
        assert faces[0]["bbox"] == [10.0, 20.0, 60.0, 70.0]          # back in the photo's pixels
        assert faces[0]["closeup_margin"] is True


# ── the HTTP routes ─────────────────────────────────────────────────────

def _jpeg(h=240, w=240) -> str:
    ok, buf = cv2.imencode(".jpg", np.full((h, w, 3), 128, np.uint8))
    return "data:image/jpeg;base64," + base64.b64encode(buf.tobytes()).decode("ascii")


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("AYONIX_API_KEY", KEY)
    ayonix_engine._reset_for_tests()
    calls = []

    def detect(image, max_faces=20, threshold=None, prefer_box=None):
        calls.append(prefer_box)
        beside = {"bbox": [150.0, 170.0, 230.0, 240.0], "embedding": [0.1] * 8, "confidence": 0.95}
        there = {"bbox": [70.0, 50.0, 175.0, 185.0], "embedding": [0.2] * 8, "confidence": 0.80}
        if prefer_box is None:
            return [beside]
        return [f for f in (there, beside) if same_face(prefer_box, f["bbox"])][:max_faces]

    monkeypatch.setattr(main, "_detect", detect)
    c = TestClient(main.app, headers={"X-Ayonix-Token": KEY})
    c.calls = calls
    yield c
    ayonix_engine._reset_for_tests()


class TestExtract:
    def test_the_face_in_the_box_is_read(self, client):
        r = client.post("/extract", json={"image": _jpeg(), "face_box": list(ASKED)})
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["no_face"] is False
        assert body["embedding"] == [0.2] * 8
        assert body["bbox"] == [70.0, 50.0, 175.0, 185.0]
        assert client.calls == [ASKED]

    def test_without_a_box_the_main_face_as_before(self, client):
        body = client.post("/extract", json={"image": _jpeg()}).json()
        assert body["embedding"] == [0.1] * 8
        assert client.calls == [None]

    def test_a_box_that_is_not_one_asks_for_the_main_face(self, client):
        body = client.post("/extract", json={"image": _jpeg(), "face_box": [5, 5, 1, 1]}).json()
        assert body["embedding"] == [0.1] * 8

    def test_the_close_up_retry_keeps_to_the_box(self, client):
        body = client.post("/extract", json={"image": _jpeg(), "closeup_retry": True, "face_box": list(ASKED)}).json()
        assert body["embedding"] == [0.2] * 8
        assert client.calls[0] == ASKED


class TestIdentifyFrame:
    @pytest.fixture
    def frame_client(self, monkeypatch):
        monkeypatch.setenv("AYONIX_API_KEY", KEY)
        ayonix_engine._reset_for_tests()
        monkeypatch.setattr(main.settings, "offline_mode", True)
        found = {"faces": []}

        def detect(img, **_k):
            # Nothing in the server's own crop; the whole frame's faces.
            return [dict(f) for f in found["faces"]] if img.shape[:2] == (480, 640) else []

        class DB:
            def enrolled_count(self, _t):
                return 1

            def _get_cached_embeddings(self, _t):
                return [1]

            def identify(self, _t, emb, _thr, _k):
                name = "Beside" if emb[0] == 0.1 else "There"
                top = {"person_id": name.lower(), "display_name": name, "confidence": 0.99}
                return {"matches": [top], "top_match": top}

        monkeypatch.setattr(main, "detect_faces_offline", detect)
        monkeypatch.setattr(main, "_get_offline_db", lambda: DB())
        c = TestClient(main.app, headers={"X-Ayonix-Token": KEY})
        c.found = found
        yield c
        ayonix_engine._reset_for_tests()

    # The browser's box: 96 x 96 pixels at 320, 240 of a 640 x 480 frame.
    BOX = {"x": 0.5, "y": 0.5, "w": 0.15, "h": 0.2}
    # (Templates of 64 floats: the shortest the route takes for one.)
    BESIDE = {"bbox": [100.0, 100.0, 200.0, 200.0], "embedding": [0.1] * 64, "confidence": 0.95, "landmarks": []}
    THERE = {"bbox": [325.0, 235.0, 415.0, 335.0], "embedding": [0.2] * 64, "confidence": 0.8, "landmarks": []}

    def _post(self, c):
        r = c.post("/api/identify-frame", json={"frameImage": _jpeg(480, 640), "detectedFaceBox": self.BOX})
        assert r.status_code == 200, r.text
        return r.json()

    def test_a_face_beside_the_browsers_box_gets_no_name_for_it(self, frame_client):
        frame_client.found["faces"] = [self.BESIDE]
        body = self._post(frame_client)
        assert body["top_match"] is None
        assert body["face"]["bbox"] is None
        assert body["diagnostics"]["finalDecision"] == "No face where the browser's box is"

    def test_the_face_in_the_box_is_the_one_matched(self, frame_client):
        frame_client.found["faces"] = [self.BESIDE, self.THERE]
        body = self._post(frame_client)
        assert body["top_match"]["display_name"] == "There"
        assert body["face"]["bbox"] == self.THERE["bbox"]

    def test_the_browsers_box_in_the_frames_pixels(self):
        assert main._asked_frame_box(self.BOX, 640, 480) == (320.0, 240.0, 416.0, 336.0)
        assert main._asked_frame_box(None, 640, 480) is None
        assert main._asked_frame_box({"x": 0.5, "y": 0.5, "w": 0, "h": 0.2}, 640, 480) is None
