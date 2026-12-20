"""
Choosing and fusing views of a face: how good a view is (blur, light, pose),
which views a track keeps, what a report sends, and how the device's own
engine fuses several views into one template.
"""
from __future__ import annotations

import asyncio
import base64
import math
from types import SimpleNamespace

import numpy as np
import pytest

from service.edge import fusion, matching
from service.edge.engine_local import LocalEngine
from service.edge.manager import EdgeManager, report_views, view_meta
from service.edge.tracking import FaceDet, FaceTracker, Report, View, face_pose, view_quality

pytestmark = pytest.mark.filterwarnings("ignore::DeprecationWarning")


def face(x=100.0, eye_dist=40.0, yaw=0.0, pitch=0.0, score=0.9, metrics=None):
    """A face whose landmarks say how it is turned (`yaw`, in eye distances)
    and tilted (`pitch`, in eye-to-mouth distances; positive: looking down)."""
    y = 100.0
    left, right = (x + 10, y + 20), (x + 10 + eye_dist, y + 20)
    mid = (left[0] + right[0]) / 2
    drop = eye_dist * 1.1                       # eyes to mouth
    nose = (mid + yaw * eye_dist, y + 20 + (0.57 + pitch) * drop)
    mouth = (y + 20 + drop)
    return FaceDet(box=(x, y, eye_dist + 20, eye_dist * 1.6 + 20),
                   landmarks=[left, right, nose, (mid - eye_dist * 0.4, mouth), (mid + eye_dist * 0.4, mouth)],
                   score=score, metrics=metrics)


# ── how good a view is ─────────────────────────────────────────────────────

def test_the_pose_comes_from_the_landmarks():
    yaw, pitch, eyes = face_pose(face(yaw=0.2, pitch=0.1, eye_dist=50))
    assert abs(yaw - 0.2) < 1e-6 and abs(pitch - 0.1) < 1e-6 and abs(eyes - 50) < 1e-6
    assert face_pose(face(yaw=-0.2))[0] < 0          # turned the other way


def test_a_blurred_or_washed_out_view_is_worth_less_than_a_sharp_well_lit_one():
    sharp = view_quality(face(metrics={"sharpness": 2.0, "clipped": 0.0, "dark": 0.0}))
    blurred = view_quality(face(metrics={"sharpness": 0.5, "clipped": 0.0, "dark": 0.0}))
    washed = view_quality(face(metrics={"sharpness": 2.0, "clipped": 0.6, "dark": 0.0}))
    unmeasured = view_quality(face())
    assert sharp == unmeasured                       # a sharp, well-lit face loses nothing
    assert blurred < 0.7 * sharp and washed < 0.75 * sharp
    assert blurred > 0 and washed > 0                # less, not nothing: still worth fusing


def test_a_face_looking_down_or_away_is_worth_less():
    straight = view_quality(face())
    assert view_quality(face(pitch=0.2)) < 0.8 * straight
    assert view_quality(face(pitch=-0.2)) < 0.8 * straight
    assert view_quality(face(yaw=0.3)) < 0.6 * straight
    assert view_quality(face(pitch=0.02)) == pytest.approx(straight)   # a small tilt is not a fault


cv2 = pytest.importorskip("cv2")


def _textured(size=300, seed=1):
    """Something like a face's skin to the measure: smooth shading with fine texture."""
    rng = np.random.default_rng(seed)
    base = rng.integers(60, 190, size=(size // 10, size // 10)).astype(np.float32)
    img = cv2.resize(base, (size, size), interpolation=cv2.INTER_CUBIC)
    img += rng.normal(0, 6, size=(size, size))
    img = cv2.GaussianBlur(img, (0, 0), 1.0)
    return cv2.cvtColor(np.clip(img, 0, 255).astype(np.uint8), cv2.COLOR_GRAY2BGR)


def test_face_metrics_tell_a_sharp_face_from_a_blurred_one_and_see_washed_out_light():
    from service.edge.vision import face_metrics

    det = face(x=20, eye_dist=100)
    frame = _textured(300)
    sharp = face_metrics(frame, det)
    blurred = face_metrics(cv2.GaussianBlur(frame, (0, 0), 8), det)   # a face moving fast
    assert sharp["sharpness"] > 2 * blurred["sharpness"]
    assert view_quality(face(x=20, eye_dist=100, metrics=sharp)) > view_quality(face(x=20, eye_dist=100, metrics=blurred))
    bright = np.clip(frame.astype(np.int32) + 200, 0, 255).astype(np.uint8)
    washed = face_metrics(bright, det)
    assert washed["clipped"] > 0.5 and washed["brightness"] > 230
    assert sharp["clipped"] == 0.0 and sharp["dark"] == 0.0


def test_face_metrics_judge_blur_at_the_engines_scale_not_the_cameras():
    from service.edge.vision import face_metrics

    # The same face, filmed twice as close: as sharp to the engine.
    small = face_metrics(_textured(300), face(x=20, eye_dist=100))
    big_frame = cv2.resize(_textured(300), (600, 600), interpolation=cv2.INTER_CUBIC)
    big = face_metrics(big_frame, face(x=40, eye_dist=200))
    assert 0.5 < big["sharpness"] / small["sharpness"] < 2.0


# ── which views a track keeps ──────────────────────────────────────────────

def run(tracker, faces, start=0.0, step=0.6, identified=None):
    reports = []
    for i, f in enumerate(faces):
        reports += tracker.update([f], start + i * step, lambda d: {"jpeg": b"x", "yaw": face_pose(d)[0]},
                                  identified=identified)
    return reports


def test_a_track_keeps_its_best_views_each_a_different_pose_and_sends_them():
    t = FaceTracker(early_quality=1.1, first_report_after=100.0, max_views=4)
    poses = [0.0, 0.15, -0.15, 0.3, -0.3, 0.02]
    run(t, [face(yaw=y) for y in poses])
    views = t.tracks[0].views
    assert len(views) == 4
    assert [v.quality for v in views] == sorted((v.quality for v in views), reverse=True)
    yaws = sorted(round(face_pose(v.det)[0], 2) for v in views)
    assert yaws == [-0.15, 0.0, 0.15, 0.3] or yaws == [-0.3, -0.15, 0.0, 0.15]
    out = t.flush(10.0)
    assert len(out) == 1 and len(out[0].views) == 4 and out[0].final


def test_a_better_view_of_the_same_pose_replaces_it_and_the_same_moment_counts_once():
    t = FaceTracker(early_quality=1.1, first_report_after=100.0)
    blurred = face(metrics={"sharpness": 0.5, "clipped": 0.0, "dark": 0.0})
    sharp = face(metrics={"sharpness": 2.0, "clipped": 0.0, "dark": 0.0})
    run(t, [blurred, blurred, sharp])
    views = t.tracks[0].views
    assert len(views) == 1 and views[0].det.metrics["sharpness"] == 2.0
    t2 = FaceTracker(early_quality=1.1, first_report_after=100.0)
    run(t2, [face(yaw=0.0), face(yaw=0.3)], step=0.1)          # turned, but a tenth of a second later
    assert len(t2.tracks[0].views) == 1


def test_new_views_are_reason_to_try_an_unrecognised_face_again():
    t = FaceTracker(early_quality=0.0, retry_every=1.0, max_retries=3)
    # The same quality throughout, so only the new poses can bring a retry.
    poses = [0.0, 0.0, 0.0, 0.12, -0.12, 0.0, 0.0, 0.0]
    sent = run(t, [face(yaw=y) for y in poses], identified=lambda tid: False)
    assert len(sent) == 2
    assert len(sent[1].views) >= 3
    t2 = FaceTracker(early_quality=0.0, retry_every=1.0, max_retries=3)
    assert len(run(t2, [face(yaw=y) for y in poses], identified=lambda tid: True)) == 1


def test_a_confirmed_track_takes_views_from_less_sure_faces_down_to_the_view_score():
    t = FaceTracker(early_quality=1.1, first_report_after=100.0, view_score=0.6)
    run(t, [face(score=0.9), face(score=0.9)])
    run(t, [face(yaw=0.2, score=0.65)], start=2.0)
    assert len(t.tracks[0].views) == 2
    run(t, [face(yaw=-0.25, score=0.55)], start=3.0)              # too unsure: keeps the track only
    assert len(t.tracks[0].views) == 2 and t.tracks[0].last_seen == 3.0


# ── what a report sends ────────────────────────────────────────────────────

def _report(n_views=3):
    det = face()
    photo = {"jpeg": b"photo", "landmarks": [[1, 2]] * 5, "bbox": [0, 0, 10, 10]}
    views = [View(photo, det, 0.9, 1.0)] + [
        View({"jpeg": f"view{i}".encode()}, face(yaw=0.1 * (i + 1), metrics={"sharpness": 1.0 + i}), 0.8 - 0.1 * i, 2.0 + i)
        for i in range(n_views)]
    return Report(track_id=5, payload=photo, det=det, quality=0.9, seen_at=1.0, views=views)


def test_a_report_sends_its_photo_then_the_tracks_other_views_once_each_at_most_four():
    r = _report(n_views=5)
    views = report_views(r)
    assert [p["jpeg"] for p, _d, _q in views] == [b"photo", b"view0", b"view1", b"view2"]
    meta = view_meta(views[1][1], views[1][2])
    assert meta["quality"] == 0.8 and meta["sharpness"] == 1.0 and abs(meta["yaw"] - 0.1) < 1e-6
    assert "pitch" in meta and "eyes" in meta and meta["score"] == 0.9


CAM = "11111111-1111-4111-8111-111111111111"
CAL = {"mu": 0.02, "sd": 0.05, "A": 4.2, "B": 6.2, "gate": 0.34}


class Server:
    def __init__(self, role):
        self.calls = []
        self.role = role

    async def __call__(self, method, path, json=None, params=None, timeout=60.0):
        self.calls.append((method, path, json))
        if path.endswith("/config"):
            return 200, {"cameras": [{"id": CAM, "name": "Door", "role": self.role, "rtsp_url": "rtsp://10.0.0.9/live"}],
                         "engine": {"model_version": "ayonix-frs-003"}, "match": {"confidence": 0.48, "raw_threshold": 0.48}}
        return 200, {"matched": False}


class Engine:
    def __init__(self):
        self.asked = []

    async def __call__(self, method, path, json=None):
        if path == "/health":
            return 200, {"recognition": {"engine": "ayonix", "id": "ayonix-frs-003", "state": "ready", "dim": 4}}
        self.asked.append(json)
        return 200, {"embedding": [1.0, 0.0, 0.0, 0.0], "calibration": CAL, "model_version": "ayonix-frs-003",
                     "fused": {"views": len(json.get("images") or [1]), "faces": 3, "used": 3},
                     "segments": [[2, 0.7071], [2, 0.7071]]}


class Worker:
    def __init__(self, *a):
        self.stats = {}

    def start(self):
        pass

    def stop(self):
        pass

    def is_alive(self):
        return True


def _manager(role, engine=None):
    server = Server(role)
    m = EdgeManager(SimpleNamespace(gateway_id="gw-1", engine_url="http://127.0.0.1:8100" if engine else None),
                    request=server, engine_request=engine, worker_factory=Worker, detector_status=lambda: {"ok": True})
    return m, server


async def test_detection_sends_the_photo_the_other_views_and_how_each_was_judged():
    m, server = _manager("detection")
    await m.refresh_config()
    await m.handle(CAM, _report(), 1_700_000_000.0)
    (_, _, body), = [c for c in server.calls if c[1].endswith("/faces")]
    assert base64.b64decode(body["image"]) == b"photo"
    assert [base64.b64decode(b) for b in body["more_images"]] == [b"view0", b"view1", b"view2"]
    assert len(body["views"]) == 4 and body["views"][0]["quality"] == 0.9


async def test_extraction_asks_the_devices_engine_to_fuse_the_views_and_sends_one_template():
    engine = Engine()
    m, server = _manager("extraction", engine)
    await m.refresh_config()
    await m.refresh_engine()
    await m.handle(CAM, _report(), 1_700_000_000.0)
    (asked,) = engine.asked
    assert len(asked["images"]) == 4 and asked["image"] == asked["images"][0]
    assert asked["weights"] == [0.9, 0.8, 0.7, 0.6]
    (_, _, body), = [c for c in server.calls if c[1].endswith("/embeddings")]
    assert body["fused"] == {"views": 4, "faces": 3, "used": 3} and body["more_images"] == []
    assert body["segments"] == [[2, 0.7071], [2, 0.7071]]
    assert matching.decode_template(body["embedding"])[0] == 1.0


async def test_a_report_with_one_view_asks_the_engine_as_before():
    engine = Engine()
    m, _server = _manager("extraction", engine)
    await m.refresh_config()
    await m.refresh_engine()
    await m.handle(CAM, _report(n_views=0), 1_700_000_000.0)
    (asked,) = engine.asked
    assert "images" not in asked and asked["image"].startswith("data:image/jpeg;base64,")


# ── fusing views ───────────────────────────────────────────────────────────

def _unit(v):
    v = np.asarray(v, dtype=np.float64)
    return v / np.linalg.norm(v)


def test_equal_views_fuse_by_the_sdks_rule_per_network():
    rng = np.random.default_rng(3)
    sw = np.sqrt([0.5, 0.25, 0.25])
    views = [np.concatenate([sw[k] * _unit(rng.normal(size=512)) for k in range(3)]) for _ in range(3)]
    ours = fusion.fuse(views, segments=[(512, sw[0]), (512, sw[1]), (512, sw[2])])
    # The SDK's _fuse: per network, the sum of each view's part over its weight, normalised, times the weight.
    sdk = np.concatenate([sw[k] * _unit(sum(v[512 * k:512 * (k + 1)] / sw[k] for v in views)) for k in range(3)])
    assert np.allclose(ours, sdk, atol=1e-6)
    assert abs(np.linalg.norm(ours) - 1.0) < 1e-6


def test_a_better_view_counts_for_more():
    a, b = _unit([1.0, 0.0]), _unit([0.0, 1.0])
    f = fusion.fuse([a, b], [3.0, 1.0])
    assert f[0] > f[1] and abs(math.atan2(f[1], f[0]) - math.atan2(1, 3)) < 1e-6


def test_a_view_that_disagrees_with_the_others_is_left_out():
    rng = np.random.default_rng(5)
    person = _unit(rng.normal(size=128))
    views = [_unit(person + 0.5 * _unit(rng.normal(size=128))) for _ in range(3)]
    stranger = _unit(rng.normal(size=128))
    keep = fusion.agreeing(views + [stranger], [1.0, 1.0, 1.0, 1.0], min_cosine=0.3)
    assert keep == [True, True, True, False]
    # Two that disagree: the better one alone.
    assert fusion.agreeing([views[0], stranger], [0.4, 0.9], min_cosine=0.3) == [False, True]
    # Nothing agrees: the best view stays.
    assert sum(fusion.agreeing([_unit(rng.normal(size=64)) for _ in range(3)], [0.2, 0.9, 0.5], 0.9)) == 1


def test_fused_views_are_nearer_the_face_than_most_single_views():
    rng = np.random.default_rng(7)
    person = _unit(rng.normal(size=512))
    views = [_unit(person + 1.2 * _unit(rng.normal(size=512))) for _ in range(4)]
    single = [float(v @ person) for v in views]
    fused = float(fusion.fuse(views) @ person)
    assert fused > max(single)


# ── the device's built-in engine fuses views too ───────────────────────────

class FakeArc:
    """An engine whose template of an image is its colour."""

    def __init__(self):
        self.embedded = 0

    def embed(self, img, closeup_retry=False):
        self.embedded += 1
        b, g, r = (float(x) for x in img[0, 0])
        if b == g == r == 0:
            return None                                       # black: no face
        v = _unit([b + 1, g + 1, r + 1] + [0.0] * 509)
        return {"embedding": v.tolist(), "confidence": 0.9, "bbox": [0, 0, 4, 4], "landmarks": [[1, 1]] * 5}


def _png(bgr):
    ok, buf = cv2.imencode(".png", np.full((8, 8, 3), bgr, np.uint8))
    return "data:image/png;base64," + base64.b64encode(buf.tobytes()).decode("ascii")


def _local(tmp_path):
    eng = LocalEngine(SimpleNamespace(cloud_api_base=None), models_dir=tmp_path)
    eng.engine = FakeArc()
    eng.status = {"state": "ready"}
    return eng


def test_the_built_in_engine_fuses_the_views_and_leaves_out_one_of_somebody_else(tmp_path):
    eng = _local(tmp_path)
    same = [_png((200, 10, 10)), _png((190, 20, 10)), _png((210, 5, 15))]
    other = _png((0, 0, 220))
    status, body = asyncio.run(eng("POST", "/extract", {"image": same[0], "images": same + [other, _png((0, 0, 0))],
                                                        "weights": [0.9, 0.8, 0.7, 0.6, 0.5]}))
    assert status == 200 and not body["no_face"]
    assert body["fused"] == {"views": 5, "faces": 4, "used": 3}
    assert body["embedding"][0] > 0.99 and body["dim"] == 512
    # The same views again (the track's next report): read from memory, not embedded again.
    before = eng.engine.embedded
    asyncio.run(eng("POST", "/extract", {"image": same[0], "images": same}))
    assert eng.engine.embedded == before


def test_the_built_in_engine_still_reads_a_single_image_as_before(tmp_path):
    eng = _local(tmp_path)
    status, body = asyncio.run(eng("POST", "/extract", {"image": _png((200, 10, 10))}))
    assert status == 200 and "fused" not in body and body["confidence"] == 0.9
    status, body = asyncio.run(eng("POST", "/extract", {"image": _png((0, 0, 0))}))
    assert status == 200 and body["no_face"]
    status, _ = asyncio.run(eng("POST", "/extract", {"image": "data:image/png;base64,bm90IGFuIGltYWdl"}))
    assert status == 400


# ── a learned template is scored less its shift ────────────────────────────

def test_a_learned_template_is_scored_as_the_server_scores_it():
    g = matching.Gallery()
    probe = _unit([1.0, 0.2, 0.0])
    g.load([("ann", _unit([1.0, 0.25, 0.0]), 0.0524), ("bob", _unit([1.0, 0.3, 0.05]))], {}, "v", "m")
    person, cos = g.best(probe)
    assert person == "bob"                                   # ann's raw cosine is higher, less the shift it is not
    assert abs(cos - float(_unit([1.0, 0.3, 0.05]) @ probe)) < 1e-6
