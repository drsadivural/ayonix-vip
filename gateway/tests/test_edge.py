"""
Face processing on the device (gateway/service/edge): tracking a face to its
best view, the match rule, the stream address, and what each camera role
sends to the server. The server and the engine are fakes; no camera or OpenCV
is needed.
"""
from __future__ import annotations

import asyncio
import base64
from types import SimpleNamespace

import httpx
import numpy as np
import pytest

from gateway.service.edge import matching, streams
from gateway.service.edge.engine_client import EngineClient
from gateway.service.edge.manager import EdgeManager
from gateway.service.edge.tracking import FaceDet, FaceTracker, Report, view_quality
from gateway.service.edge.worker import recording_fps

# ── tracking ──────────────────────────────────────────────────────────────


def face(x=100.0, eye_dist=40.0, nose_offset=0.0, score=0.9):
    y = 100.0
    left, right = (x + 10, y + 20), (x + 10 + eye_dist, y + 20)
    nose = ((left[0] + right[0]) / 2 + nose_offset, y + 35)
    return FaceDet(box=(x, y, eye_dist + 20, eye_dist + 30), landmarks=[left, right, nose, (x + 15, y + 50), (x + 45, y + 50)], score=score)


def test_a_frontal_bigger_view_is_better_than_a_turned_or_small_one():
    assert view_quality(face(eye_dist=50)) > view_quality(face(eye_dist=50, nose_offset=20))
    assert view_quality(face(eye_dist=50)) > view_quality(face(eye_dist=15))


def test_a_face_is_reported_once_soon_after_it_appears_then_when_it_leaves():
    # No view is good enough to send early here: the first report waits for 1 s.
    t = FaceTracker(first_report_after=1.0, re_report_every=30.0, max_age=0.5, early_quality=1.1)
    captured = []

    def capture(d):
        captured.append(d)
        return {"jpeg": b"x"}

    reports = []
    for i in range(10):  # 0.0 .. 0.9 s: not yet
        reports += t.update([face(x=100 + i, eye_dist=30 + i)], i * 0.1, capture)
    assert reports == []
    reports += t.update([face(x=110, eye_dist=40)], 1.0, capture)
    assert len(reports) == 1 and not reports[0].final
    # A better view after the report, then the face is gone: one final report.
    t.update([face(x=111, eye_dist=55)], 1.1, capture)
    gone = t.update([], 2.0, capture)
    assert len(gone) == 1 and gone[0].final and gone[0].det.landmarks[1][0] - gone[0].det.landmarks[0][0] == 55
    # The crop was made only for views better than the best so far.
    assert len(captured) < 13


def test_a_face_seen_in_one_frame_is_never_reported():
    t = FaceTracker(first_report_after=0.0)
    assert t.update([face()], 0.0, lambda d: b"x") == []
    assert t.update([], 5.0, lambda d: b"x") == []
    assert t.flush(5.0) == []


def test_two_faces_are_two_tracks():
    t = FaceTracker(first_report_after=0.2)
    a, b = face(x=100), face(x=400)
    out = []
    for i in range(4):
        out += t.update([a, b], i * 0.1, lambda d: {"x": d.box[0]})
    assert sorted(r.payload["x"] for r in out) == [100.0, 400.0]


def test_a_good_view_is_sent_as_soon_as_the_face_is_confirmed():
    t = FaceTracker(first_report_after=1.5)
    big = face(eye_dist=60)                              # frontal, eyes 60 px apart
    assert t.update([big], 0.0, lambda d: {"jpeg": b"x"}) == []     # seen once: not yet a face
    out = t.update([big], 0.3, lambda d: {"jpeg": b"x"})
    assert len(out) == 1 and out[0].quality >= t.early_quality


def walker(i, speed=2.0, dt=0.4, x0=100.0, y=100.0, size=80.0, score=0.9):
    """The i-th search of a face walking right at `speed` face widths a second."""
    x = x0 + speed * size * dt * i
    eye = size * 0.5
    left, right = (x + size * 0.25, y + size * 0.4), (x + size * 0.25 + eye, y + size * 0.4)
    nose = ((left[0] + right[0]) / 2, y + size * 0.6)
    return FaceDet(box=(x, y, size, size), landmarks=[left, right, nose, (x + 20, y + 60), (x + 60, y + 60)], score=score)


def test_a_face_crossing_the_frame_between_slow_searches_stays_one_track():
    """A Raspberry Pi searches a frame every ~0.4 s; a walking face moves most
    of its width in that time. Overlap with where it was is not enough (the
    rule before lost it every search); overlap with where it is going is."""
    from gateway.service.edge.tracking import iou

    assert iou(walker(0).box, walker(1).box) < 0.3        # the old rule would start a new track
    t = FaceTracker()
    ids = set()
    for i in range(10):
        t.update([walker(i)], i * 0.4, lambda d: {"jpeg": b"x"})
        assert len(t.tracks) == 1
        ids.add(t.tracks[0].id)
    assert len(ids) == 1
    # Between two searches, the box is where the face is by then.
    tr = t.tracks[0]
    x_mid = walker(9.5).box[0]
    assert abs(tr.box_at(9.5 * 0.4)[0] - x_mid) < 0.25 * 80


def test_the_box_is_steadier_than_the_detector():
    import random

    rnd = random.Random(7)
    t = FaceTracker()
    raw, smooth = [], []
    for i in range(30):
        jitter = rnd.uniform(-4, 4)
        d = face(x=200 + jitter)
        t.update([d], i * 0.2, lambda d: {"jpeg": b"x"})
        raw.append(d.box[0])
        smooth.append(t.tracks[0].box[0])
    import statistics

    assert statistics.pstdev(smooth[10:]) < 0.8 * statistics.pstdev(raw[10:])


def test_a_blurred_less_sure_face_keeps_its_track_but_starts_none_and_sends_no_view():
    t = FaceTracker(first_report_after=99, early_quality=1.1)
    captured = []

    def capture(d):
        captured.append(d)
        return {"jpeg": b"x"}

    for i in range(3):
        t.update([face(x=100 + i)], i * 0.2, capture)
    track = t.tracks[0]
    n = len(captured)
    t.update([face(x=104, score=0.6), face(x=600, score=0.6)], 0.6, capture)
    assert [tr.id for tr in t.tracks] == [track.id]       # the blurred one kept it; the far one started nothing
    assert track.missed == 0 and track.hits == 4
    assert len(captured) == n                             # a less sure view is not one to send


def test_a_face_hidden_for_a_moment_comes_back_as_the_same_track():
    t = FaceTracker()
    for i in range(3):
        t.update([face(x=100)], i * 0.2, lambda d: {"jpeg": b"x"})
    first = t.tracks[0].id
    for k in range(1, 4):                                  # 1.2 s behind somebody
        t.update([], 0.4 + k * 0.4, lambda d: {"jpeg": b"x"})
    assert t.tracks and t.tracks[0].missed == 3
    t.update([face(x=104)], 2.0, lambda d: {"jpeg": b"x"})
    assert [tr.id for tr in t.tracks] == [first]


def test_faces_passing_each_other_keep_their_own_tracks():
    t = FaceTracker()
    for i in range(10):
        a = walker(i, speed=1.5, x0=100.0, y=100.0)
        b = walker(i, speed=-1.5, x0=600.0, y=140.0)       # half a face lower, walking the other way
        t.update([a, b], i * 0.4, lambda d: {"jpeg": b"x"})
        if i == 0:
            id_a, id_b = (tr.id for tr in sorted(t.tracks, key=lambda tr: tr.box[0]))
    by_id = {tr.id: tr for tr in t.tracks}
    assert set(by_id) == {id_a, id_b}
    assert by_id[id_a].box[0] > by_id[id_b].box[0]       # a went right, b went left: they crossed


def test_an_unrecognised_face_is_tried_again_with_a_clearly_better_view():
    t = FaceTracker(early_quality=0.0, retry_every=1.0, max_retries=2)
    known = {"value": False}
    sent = []
    sizes = [24, 24, 30, 40, 50, 60, 60, 60, 60, 60]       # walking towards the camera
    for i, eye in enumerate(sizes):
        sent += t.update([face(x=100, eye_dist=eye)], i * 0.5, lambda d: {"eye": d.landmarks[1][0] - d.landmarks[0][0]},
                         identified=lambda tid: known["value"])
    eyes = [r.payload["eye"] for r in sent]
    assert len(sent) == 3 and eyes[0] == 24 and eyes[-1] == 60   # the first view, then two better ones
    assert t.tracks[0].retries == 2

    # Once recognised, it is not sent again until the half minute is up.
    t2 = FaceTracker(early_quality=0.0, retry_every=1.0)
    sent2 = []
    for i, eye in enumerate(sizes):
        sent2 += t2.update([face(x=100, eye_dist=eye)], i * 0.5, lambda d: {"jpeg": b"x"}, identified=lambda tid: True)
    assert len(sent2) == 1


def test_a_face_far_from_every_track_starts_its_own_instead_of_taking_one():
    t = FaceTracker()
    for i in range(4):
        t.update([walker(i, speed=1.5)], i * 0.4, lambda d: {"jpeg": b"x"})
    a = t.tracks[0].id
    stranger = walker(0, x0=900.0, y=300.0)               # somebody else, four faces away
    t.update([stranger], 1.6, lambda d: {"jpeg": b"x"})     # the first face missed in this search
    ids = {tr.id for tr in t.tracks}
    assert a in ids and len(ids) == 2
    assert next(tr for tr in t.tracks if tr.id == a).box[0] < 500


def people_walking(seed, rate, seconds=12.0):
    """Three people crossing a 1080p frame at 0.5-2.5 face widths a second,
    searched `rate` times a second by a detector that misses 15% of faces,
    is unsure of 12% (blur), and jitters by 3%."""
    import random

    rnd = random.Random(seed)
    people = []
    for k in range(3):
        size = rnd.uniform(50, 110)
        people.append((rnd.uniform(0, 300) + 450 * k, rnd.uniform(100, 500), size,
                       rnd.choice([-1, 1]) * rnd.uniform(0.5, 2.5) * size, rnd.uniform(-0.3, 0.3) * size))
    for i in range(int(seconds * rate)):
        at = i / rate
        dets = []
        for who, (x0, y0, size, vx, vy) in enumerate(people):
            x, y = x0 + vx * at, y0 + vy * at
            if not (-size < x < 1920 and -size < y < 1080):
                continue
            r = rnd.random()
            if r < 0.15:
                continue
            score = rnd.uniform(0.5, 0.74) if r < 0.27 else rnd.uniform(0.8, 0.98)
            bx, by, bs = x + rnd.gauss(0, 0.03 * size), y + rnd.gauss(0, 0.03 * size), size * (1 + rnd.gauss(0, 0.03))
            eye = bs * 0.45
            lm = [(bx + bs * 0.27, by + bs * 0.4), (bx + bs * 0.27 + eye, by + bs * 0.4), (bx + bs * 0.5, by + bs * 0.6),
                  (bx + bs * 0.3, by + bs * 0.8), (bx + bs * 0.7, by + bs * 0.8)]
            dets.append((who, FaceDet(box=(bx, by, bs, bs), landmarks=lm, score=score)))
        yield at, dets


def test_people_walking_past_a_slow_device_keep_one_track_each():
    """What a Raspberry Pi sees (2.5 searches a second): before the motion
    model this came to about nine tracks per person, each a new event and
    a new 'pending' box; now about one, and nobody takes another's."""
    tracks_per_person, swaps = [], 0
    for seed in range(10):
        t = FaceTracker()
        owner, ids = {}, {}
        for at, dets in people_walking(seed, 2.5):
            t.update([d for _, d in dets], at, lambda d: {"jpeg": b"x"})
            for who, d in dets:
                cx, cy = d.box[0] + d.box[2] / 2, d.box[1] + d.box[3] / 2
                near = [(abs(tr.box[0] + tr.box[2] / 2 - cx) + abs(tr.box[1] + tr.box[3] / 2 - cy), tr.id)
                        for tr in t.tracks if tr.last_seen == at]
                if not near or min(near)[0] > d.box[2] / 2:
                    continue
                tid = min(near)[1]
                if owner.setdefault(tid, who) != who:
                    swaps += 1
                ids.setdefault(who, set()).add(tid)
        tracks_per_person.append(sum(len(v) for v in ids.values()) / len(ids))
    assert sum(tracks_per_person) / len(tracks_per_person) <= 1.2, tracks_per_person
    assert swaps <= 1


def test_assignment_finds_the_best_pairing_overall():
    from gateway.service.edge.tracking import assign

    # Greedy would take the cheapest pair first (0.1) and then be left with 0.9.
    assert assign([[0.1, 0.2], [0.15, 0.9]]) == [(0, 1), (1, 0)]
    # More columns than rows and the other way round; pairs at the limit are left out.
    assert assign([[0.5, 0.2, 0.9]]) == [(0, 1)]
    assert assign([[0.3], [0.1], [0.7]]) == [(1, 0)]
    assert assign([[1.0, 2.0]], limit=1.0) == []
    assert assign([]) == []


def test_a_recording_plays_at_its_own_rate_and_a_camera_stream_as_it_comes():
    cv2 = SimpleNamespace(CAP_PROP_FRAME_COUNT=7, CAP_PROP_FPS=5)

    class Cap:
        def __init__(self, frames, fps):
            self.values = {7: frames, 5: fps}

        def get(self, prop):
            return self.values[prop]

    assert recording_fps(Cap(80, 10.0), cv2) == 10.0       # a video file
    assert recording_fps(Cap(-1, 25.0), cv2) == 0.0        # RTSP: no frame count
    assert recording_fps(Cap(-9.2e18, 25.0), cv2) == 0.0
    assert recording_fps(Cap(0, 25.0), cv2) == 0.0
    assert recording_fps(Cap(80, 0.0), cv2) == 0.0         # no rate to play it at


# ── the match rule ───────────────────────────────────────────────────────

CAL = {"mu": 0.02, "sd": 0.04, "A": 4.2184, "B": 6.1676, "gate": 0.3391}


def test_the_floor_is_the_confidence_cosine_but_never_below_the_gate():
    # The confidence alone would allow a cosine of about 0.27: the gate holds.
    assert matching.cosine_for_confidence(CAL, 0.48) < 0.3391
    assert matching.match_floor(CAL, 0.48, 0.48) == pytest.approx(0.3391)
    # Where the confidence asks for more than the gate, the confidence decides.
    wide = {**CAL, "sd": 0.06}
    assert matching.match_floor(wide, 0.999, 0.48) == pytest.approx(matching.cosine_for_confidence(wide, 0.999))
    assert matching.match_floor(wide, 0.999, 0.48) > 0.3391
    assert matching.calibrated_confidence(CAL, matching.cosine_for_confidence(CAL, 0.9)) == pytest.approx(0.9, abs=1e-6)


def test_without_calibration_the_raw_threshold_applies():
    assert matching.match_floor(None, 0.9, 0.48) == 0.48
    assert matching.reported_confidence(None, 0.61) == 0.61


def test_templates_round_trip_and_the_gallery_finds_the_closest_person():
    rng = np.random.default_rng(1)
    a, b = rng.normal(size=128), rng.normal(size=128)
    assert np.allclose(matching.decode_template(matching.encode_template(a)), a.astype(np.float32))
    g = matching.Gallery()
    g.load([("alice", a), ("bob", b), ("bad", np.zeros(128))], {"alice": "Alice"}, "v1", "m1")
    assert g.size == 2
    pid, cos = g.best(a + 0.05 * rng.normal(size=128))
    assert pid == "alice" and cos > 0.9
    assert g.best(np.ones(64)) == (None, 0.0)  # another engine's size


# ── the stream address ───────────────────────────────────────────────────


def test_credentials_replace_the_masked_ones():
    url = streams.with_credentials("rtsp://***:***@10.0.0.5:554/Streaming/Channels/101", "admin", "p@ss:word")
    assert url == "rtsp://admin:p%40ss%3Aword@10.0.0.5:554/Streaming/Channels/101"


def test_a_known_maker_gets_its_usual_address():
    cam = {"ip": "10.0.0.7", "vendor": "Hikvision", "channel_number": 3, "username": "u", "password": "p"}
    assert streams.stream_url(cam) == "rtsp://u:p@10.0.0.7:554/Streaming/Channels/301"
    assert streams.stream_url({"ip": "10.0.0.8", "vendor": "Unknown"}) is None
    full = {"stream_url": "rtsp://cam/live", "rtsp_url": "rtsp://***:***@cam/other", "username": "u", "password": "p"}
    assert streams.stream_url(full) == "rtsp://u:p@cam/live"


# ── the manager: what each role sends ────────────────────────────────────

CAM = "11111111-1111-4111-8111-111111111111"


class FakeServer:
    def __init__(self, cameras, engine_model="ayonix-frs-003"):
        self.calls = []
        self.cameras = cameras
        self.engine_model = engine_model
        self.gallery_pages = []

    async def __call__(self, method, path, json=None, params=None, timeout=60.0):
        self.calls.append((method, path, json, params))
        if path.endswith("/config"):
            return 200, {"cameras": self.cameras, "engine": {"model_version": self.engine_model},
                         "match": {"confidence": 0.48, "raw_threshold": 0.48}}
        if path.endswith("/gallery/version"):
            return 200, {"version": "v1"}
        if path.endswith("/gallery"):
            return 200, self.gallery_pages.pop(0)
        return 200, {"ok": True, "matched": path.endswith("/events") and bool((json or {}).get("person_id"))}

    def posted(self, suffix):
        return [c for c in self.calls if c[0] == "POST" and c[1].endswith(suffix)]


class FakeEngine:
    def __init__(self, model="ayonix-frs-003", embedding=None):
        self.model = model
        self.embedding = embedding if embedding is not None else [1.0] + [0.0] * 127

    async def __call__(self, method, path, json=None):
        if path == "/health":
            return 200, {"recognition": {"engine": "ayonix", "id": self.model, "state": "ready", "dim": 128}}
        if path == "/extract":
            return 200, {"embedding": self.embedding, "calibration": CAL, "model_version": self.model}
        return 404, None


class FakeWorker:
    started = 0

    def __init__(self, cid, url, fps, label):
        self.cid, self.url, self.alive, self.stats = cid, url, False, {"state": "running"}

    def start(self):
        FakeWorker.started += 1
        self.alive = True

    def stop(self):
        self.alive = False

    def is_alive(self):
        return self.alive


def manager(cameras, engine=None, engine_url="http://127.0.0.1:8100"):
    server = FakeServer(cameras)
    cfg = SimpleNamespace(gateway_id="gw-1", engine_url=engine_url)
    m = EdgeManager(cfg, request=server, engine_request=engine, worker_factory=FakeWorker,
                    detector_status=lambda: {"ok": True})
    return m, server


def report(track=7):
    det = face()
    return Report(track_id=track, payload={"jpeg": b"\xff\xd8jpeg", "landmarks": [[1, 2]] * 5, "bbox": [0, 0, 10, 10]},
                  det=det, quality=0.8, seen_at=0.0)


def camera(role, **kw):
    return {"id": CAM, "name": "Door", "role": role, "rtsp_url": "rtsp://***:***@10.0.0.9/live",
            "username": "admin", "password": "pw", **kw}


async def test_cameras_get_a_worker_each_and_lose_it_when_moved_away():
    m, server = manager([camera("detection")])
    await m.refresh_config()
    worker = m.workers[CAM][0]
    assert worker.alive and worker.url == "rtsp://admin:pw@10.0.0.9/live"
    before = FakeWorker.started
    await m.refresh_config()                    # unchanged: the same worker
    assert m.workers[CAM][0] is worker and FakeWorker.started == before
    server.cameras = [camera("detection", password="new")]
    await m.refresh_config()                    # new password: a new worker
    assert m.workers[CAM][0] is not worker and not worker.alive
    server.cameras = []
    await m.refresh_config()                    # moved to another device
    assert m.workers == {}


async def test_detection_sends_the_face_and_its_landmarks():
    m, server = manager([camera("detection")])
    await m.refresh_config()
    await m.handle(CAM, report(), 1_700_000_000.0)
    (_, path, body, _), = server.posted("/faces")
    assert path == "/gateways/gw-1/faces"
    assert base64.b64decode(body["image"]) == b"\xff\xd8jpeg"
    assert body["landmarks"] and body["camera_id"] == CAM and body["track_id"] == 7


async def test_extraction_sends_the_template_from_the_devices_engine():
    m, server = manager([camera("extraction")], engine=FakeEngine())
    await m.refresh_config()
    await m.refresh_engine()
    await m.handle(CAM, report(), 1_700_000_000.0)
    (_, _, body, _), = server.posted("/embeddings")
    assert body["model_version"] == "ayonix-frs-003" and body["calibration"] == CAL
    assert matching.decode_template(body["embedding"])[0] == 1.0
    assert server.posted("/faces") == []


async def test_an_engine_whose_templates_the_server_does_not_keep_falls_back_to_detection():
    m, server = manager([camera("extraction")], engine=FakeEngine(model="arcface-v1.0"))
    await m.refresh_config()
    await m.refresh_engine()
    await m.handle(CAM, report(), 1_700_000_000.0)
    assert len(server.posted("/faces")) == 1 and server.posted("/embeddings") == []
    assert "keeps no templates of this device's engine (arcface-v1.0)" in m.camera_stats[CAM]["fallback"]


async def test_no_engine_set_means_detection_only():
    m, server = manager([camera("recognition")], engine=FakeEngine(), engine_url=None)
    await m.refresh_config()
    await m.refresh_engine()
    assert m.local_engine["state"] == "none"
    assert m.capabilities()["roles"] == ["detection"]
    await m.handle(CAM, report(), 1_700_000_000.0)
    assert len(server.posted("/faces")) == 1


async def test_recognition_matches_on_the_device_against_the_gallery_copy():
    probe = [1.0] + [0.0] * 127
    m, server = manager([camera("recognition")], engine=FakeEngine(embedding=probe))
    await m.refresh_config()
    await m.refresh_engine()
    near = [0.95, 0.3] + [0.0] * 126            # cosine ~0.95 with the probe
    far = [0.0, 1.0] + [0.0] * 126              # cosine 0
    server.gallery_pages = [
        {"templates": [{"person_id": "p-near", "embedding": matching.encode_template(near)}],
         "persons": [{"id": "p-near", "display_name": "Near"}], "next": "p-near"},
        {"templates": [{"person_id": "p-far", "embedding": matching.encode_template(far)}],
         "persons": [{"id": "p-far", "display_name": "Far"}], "next": None},
    ]
    assert await m.refresh_gallery() is True
    assert m.gallery.size == 2
    out = await m.handle(CAM, report(), 1_700_000_000.0)
    (_, _, body, _), = server.posted("/events")
    assert out["matched"] and body["person_id"] == "p-near" and body["confidence"] > 0.99
    assert "embedding" not in body                # the template stays on the device

    m.gallery.load([("p-far", np.asarray(far))], {}, "v2", "ayonix-frs-003")
    await m.handle(CAM, report(track=8), 1_700_000_001.0)
    body = server.posted("/events")[-1][2]
    assert body["person_id"] is None and body["confidence"] == 0.0


async def test_recognition_without_the_gallery_yet_sends_templates_instead():
    m, server = manager([camera("recognition")], engine=FakeEngine())
    await m.refresh_config()
    await m.refresh_engine()
    await m.handle(CAM, report(), 1_700_000_000.0)
    assert len(server.posted("/embeddings")) == 1 and server.posted("/events") == []


async def test_a_full_queue_drops_the_oldest_report():
    m, _ = manager([camera("detection")])
    m._loop = asyncio.get_running_loop()
    m._queue = asyncio.Queue(maxsize=2)
    for i in range(3):
        m.enqueue(CAM, report(track=i), float(i))
    await asyncio.sleep(0)
    assert m._queue.qsize() == 2 and m.counters["dropped"] == 1
    assert (await m._queue.get())[1].track_id == 1


async def test_the_heartbeat_says_what_the_device_can_do_and_how_its_cameras_run():
    m, _ = manager([camera("extraction")], engine=FakeEngine())
    await m.refresh_config()
    await m.refresh_engine()
    caps = m.capabilities()
    assert caps["roles"] == ["detection", "extraction", "recognition"]
    assert caps["engine"]["model_version"] == "ayonix-frs-003"
    stats = m.stats()
    assert stats["cameras"][CAM]["role"] == "extraction" and stats["cameras"][CAM]["state"] == "running"


# ── the device's own engine ──────────────────────────────────────────────


async def test_the_engine_client_sends_the_key_and_reports_an_unset_engine_as_none():
    seen = {}

    def answer(req):
        seen["token"] = req.headers.get("X-Ayonix-Token")
        return httpx.Response(200, json={"ok": True})

    cfg = SimpleNamespace(engine_url=None, engine_token="k-1")
    client = EngineClient(cfg, transport=httpx.MockTransport(answer))
    assert await client("GET", "/health") == (0, None)
    cfg.engine_url = "http://127.0.0.1:8100/"
    assert await client("GET", "/health") == (200, {"ok": True})
    assert seen["token"] == "k-1"
    await client.aclose()


# ── live view: the camera as the device sees it ──────────────────────────

from gateway.service.config import server_relay_url  # noqa: E402
from gateway.service.edge.preview import PreviewSource  # noqa: E402
from gateway.service.edge.tracking import Track  # noqa: E402
from gateway.service.edge.worker import CameraWorker, FaceSearch, preview_faces  # noqa: E402


async def test_live_view_names_each_face_as_the_server_answered():
    m, server = manager([camera("detection")])
    await m.refresh_config()

    async def answer(method, path, json=None, params=None, timeout=60.0):
        server.calls.append((method, path, json, params))
        if json and json.get("track_id") == 7:
            return 200, {"matched": True, "person_id": "p1", "display_name": "山田 太郎", "confidence": 0.873}
        return 200, {"matched": False, "person_id": None, "display_name": None, "confidence": 0}

    m._request = answer
    assert m.label_for(7) is None                  # nobody has said yet
    await m.handle(CAM, report(track=7), 1_700_000_000.0)
    await m.handle(CAM, report(track=8), 1_700_000_000.0)
    assert m.label_for(7) == ("match", "山田 太郎", 0.873)
    assert m.label_for(8) == ("unknown", None, None)


async def test_a_recognised_face_keeps_its_name_and_only_a_surer_answer_replaces_it():
    m, _ = manager([camera("detection")])
    m._label(report(track=21), True, "Ada", 0.71, "p-ada")
    m._label(report(track=21), False, None, None)              # a poorer view, later: nobody
    assert m.label_for(21) == ("match", "Ada", 0.71)
    m._label(report(track=21), True, "Ada", 0.93, "p-ada")     # the same person, surer
    assert m.label_for(21) == ("match", "Ada", 0.93)
    m._label(report(track=21), True, "Bob", 0.60, "p-bob")     # somebody else, less sure: ignored
    assert m.label_for(21) == ("match", "Ada", 0.93)
    m._label(report(track=21), True, "Bob", 0.97, "p-bob")     # surer than Ada: Bob
    assert m.label_for(21) == ("match", "Bob", 0.97)
    m._label(report(track=22), False, None, None)
    m._label(report(track=22), True, "Cy", 0.8, "p-cy")         # unknown first, then recognised
    assert m.label_for(22) == ("match", "Cy", 0.8)


async def test_live_view_names_a_face_the_device_matched_from_its_gallery():
    probe = [1.0] + [0.0] * 127
    m, server = manager([camera("recognition")], engine=FakeEngine(embedding=probe))
    await m.refresh_config()
    await m.refresh_engine()
    server.gallery_pages = [{"templates": [{"person_id": "p-near", "embedding": matching.encode_template([0.95, 0.3] + [0.0] * 126)}],
                             "persons": [{"id": "p-near", "display_name": "Near"}], "next": None}]
    await m.refresh_gallery()
    await m.handle(CAM, report(track=11), 1_700_000_000.0)
    kind, name, conf = m.label_for(11)
    assert (kind, name) == ("match", "Near") and conf > 0.99


def test_preview_faces_are_in_the_previews_pixels_with_who_they_are():
    now = 100.0
    seen = Track(id=1, box=(200.0, 100.0, 80.0, 100.0), first_seen=90.0, last_seen=now, confirmed=True)
    pending = Track(id=2, box=(1000.0, 500.0, 60.0, 60.0), first_seen=99.0, last_seen=now - 0.1, confirmed=True)
    gone = Track(id=3, box=(0.0, 0.0, 10.0, 10.0), first_seen=90.0, last_seen=now - 5, confirmed=True, missed=4)
    once = Track(id=4, box=(300.0, 300.0, 50.0, 50.0), first_seen=now, last_seen=now)   # seen once: not drawn
    labels = {1: ("match", "Ada", 0.91)}
    faces = preview_faces([seen, pending, gone, once], now, 0.5, labels.get)
    assert faces == [
        {"box": [100.0, 50.0, 40.0, 50.0], "track": 1, "kind": "match", "name": "Ada", "confidence": 0.91},
        {"box": [500.0, 250.0, 30.0, 30.0], "track": 2, "kind": "pending"},
    ]


def test_live_view_draws_a_moving_face_where_it_is_between_searches():
    t = FaceTracker()
    for i in range(6):                                     # searched every 0.4 s
        t.update([walker(i)], i * 0.4, lambda d: {"jpeg": b"x"})
    track = t.tracks[0]
    # Four live frames between the last search (2.0 s) and the next one.
    for k, now in enumerate((2.1, 2.2, 2.3)):
        (f,) = preview_faces([track], now, 1.0, None)
        true_x = walker(now / 0.4).box[0]
        assert abs(f["box"][0] - true_x) < 0.2 * 80, (now, f["box"][0], true_x)


def test_a_drawn_box_glides_to_a_correction_instead_of_jumping():
    drawn = {}
    a = Track(id=9, box=(100.0, 100.0, 80.0, 80.0), first_seen=0.0, last_seen=1.0, confirmed=True)
    (f0,) = preview_faces([a], 1.0, 1.0, None, drawn)
    assert f0["box"][0] == 100.0
    a.box = (140.0, 100.0, 80.0, 80.0)                     # a search moved it 40 px
    (f1,) = preview_faces([a], 1.04, 1.0, None, drawn)       # the next frame, 40 ms on
    assert 100.0 < f1["box"][0] < 140.0
    later = None
    for k in range(2, 12):
        (later,) = preview_faces([a], 1.0 + 0.04 * k, 1.0, None, drawn)
    assert abs(later["box"][0] - 140.0) < 1.0


def test_the_worker_keeps_a_preview_only_while_somebody_watches():
    widths = []
    w = CameraWorker("cam", "rtsp://x", on_report=lambda *a: None, detector_factory=lambda: None,
                     crop=lambda f, d: None,
                     encode=lambda frame, width, q: (widths.append(width) or b"jpeg:" + frame, 0.5, 960, 540),
                     label_for=lambda tid: None)
    assert not w.previewing
    w.want_preview()
    assert w.previewing
    t = Track(id=5, box=(10.0, 20.0, 30.0, 40.0), first_seen=0.0, last_seen=1.0, confirmed=True)
    w.publish_preview(b"frame", [t], 1.0)
    number, jpeg, faces = w.preview
    assert number == 1 and jpeg == b"jpeg:frame"
    assert faces == {"size": [960, 540], "faces": [{"box": [5.0, 10.0, 15.0, 20.0], "track": 5, "kind": "pending"}]}
    assert widths == [960]


def test_a_grid_cell_gets_smaller_frames_unless_somebody_watches_the_camera_alone():
    from gateway.service.edge.worker import PREVIEW_MAX_WIDTH, PREVIEW_SUB_WIDTH

    w = CameraWorker("cam", "rtsp://x", on_report=lambda *a: None, detector_factory=lambda: None,
                     crop=lambda f, d: None)
    w.want_preview(PREVIEW_SUB_WIDTH)
    assert w.preview_width() == PREVIEW_SUB_WIDTH
    w.want_preview(PREVIEW_MAX_WIDTH)
    assert w.preview_width() == PREVIEW_MAX_WIDTH

    asked = []
    src = PreviewSource("cam", worker_for=lambda cid: SimpleNamespace(
        want_preview=lambda width=None: asked.append(width), preview=(0, None, None), stats={}), hosted=lambda cid: True)
    src.set_quality("sub")
    assert src.max_width == PREVIEW_SUB_WIDTH


def test_the_live_view_encoder_takes_the_newest_frame_and_never_holds_up_the_camera():
    import threading
    import time as _time

    from gateway.service.edge.worker import PreviewEncoder

    published = []
    gate = threading.Event()

    def publish(frame, at):
        published.append(frame)
        gate.wait(5)                                       # a slow device: each frame takes a while

    enc = PreviewEncoder(publish, max_fps=100)
    try:
        enc.offer(1, 0.0)
        for _ in range(200):
            if published:
                break
            _time.sleep(0.005)
        start = _time.monotonic()
        assert not enc.waiting
        for n in range(2, 7):                              # the camera goes on while frame 1 is encoded
            enc.offer(n, 0.0)
        assert _time.monotonic() - start < 0.05
        assert enc.waiting                                 # one frame ready for when 1 is done
        gate.set()
        assert enc.wait_idle(5)
        assert published == [1, 6]                         # 2..5 were overtaken by 6: never an old frame
    finally:
        enc.close()


async def test_the_preview_source_takes_each_new_frame_once_and_keeps_the_preview_on():
    class W:
        def __init__(self):
            self.preview = (0, None, None)
            self.wanted = 0
            self.stats = {"state": "error", "last_error": "could not open the stream"}

        def want_preview(self):
            self.wanted += 1

    w = W()
    hosted = {"cam": True}
    src = PreviewSource("cam", worker_for=lambda cid: w, hosted=lambda cid: hosted.get(cid, False))
    await src.open()
    assert await src.next_frame(0.05) is None and w.wanted > 0
    assert "could not open the stream" in src.stalled()
    w.preview = (1, b"jpeg1", {"size": [2, 2], "faces": []})
    frame = await src.next_frame(0.5)
    assert frame.jpeg == b"jpeg1" and frame.faces == {"size": [2, 2], "faces": []}
    assert await src.next_frame(0.05) is None    # the same frame is not sent twice
    hosted["cam"] = False                         # moved to another device
    with pytest.raises(LookupError):
        await src.next_frame(0.05)


async def test_a_new_live_view_starts_from_the_next_frame_not_one_left_from_before():
    class W:
        def __init__(self):
            self.preview = (5, b"minutes-old", {"size": [2, 2], "faces": [{"box": [0, 0, 1, 1], "kind": "match"}]})
            self.stats = {}

        def want_preview(self, width=None):
            pass

    w = W()
    src = PreviewSource("cam", worker_for=lambda cid: w, hosted=lambda cid: True)
    await src.open()
    assert await src.next_frame(0.05) is None            # the leftover is not sent
    w.preview = (6, b"now", {"size": [2, 2], "faces": []})
    frame = await src.next_frame(0.5)
    assert frame.jpeg == b"now"


async def test_only_a_hosted_camera_has_a_preview_source():
    m, _ = manager([camera("detection")])
    await m.refresh_config()
    assert isinstance(m.preview_source(CAM), PreviewSource)
    assert m.preview_source("22222222-2222-4222-8222-222222222222") is None


def test_the_relay_is_reached_where_the_server_is():
    api = "https://192.168.3.10:9443/functions/v1/gateway-api"
    # The server's own name for itself may not resolve from here: its path, our address.
    assert server_relay_url(api, "https://frs.internal:9443/relay") == "https://192.168.3.10:9443/relay"
    assert server_relay_url(api, "https://192.168.3.10:9443/relay/") == "https://192.168.3.10:9443/relay"
    assert server_relay_url(api, None) is None
    assert server_relay_url(None, "https://x/relay") is None
    assert server_relay_url(api, "javascript:alert(1)") is None
    assert server_relay_url(api, "https://x/../etc") is None


def test_the_face_search_takes_one_frame_at_a_time_in_its_own_thread():
    import threading
    import time as _time

    release = threading.Event()
    searched = []

    class SlowDetector:
        def detect(self, frame):
            searched.append(frame)
            release.wait(5)
            return [face()]

    reports, stats = [], {"frames": 0, "faces": 0, "fps": 0.0}
    s = FaceSearch(SlowDetector(), crop=lambda f, d: {"jpeg": b"x", "from": f}, emit=reports.append,
                   stats=stats, on_error=lambda m: None)
    try:
        assert s.offer("f1", 0.0) is True
        for _ in range(200):
            if searched:
                break
            _time.sleep(0.01)
        assert s.offer("f2", 0.1) is False        # still on f1: the camera goes on without it
        assert not s.idle
        release.set()
        assert s.wait_idle(5) and s.idle
        for frame, at in (("g1", 0.5), ("g2", 1.6)):
            assert s.offer(frame, at)
            assert s.wait_idle(5)
        assert searched == ["f1", "g1", "g2"] and stats["frames"] == 3 and stats["faces"] == 3
        # The face, seen 1.6 s: reported once, its crop from a frame that was searched.
        assert len(reports) == 1 and reports[0].payload["from"] in searched
        assert len(s.tracks()) == 1
        s.flush(2.0)
        assert s.tracks() == []
    finally:
        s.close()


def test_live_view_keeps_its_pace_while_a_slow_face_search_runs(monkeypatch):
    """On a slow CPU (a Raspberry Pi's) one search takes longer than several
    frames: the camera's frames, and its live view, must not wait for it."""
    import sys
    import time as _time

    class Camera:  # a 25 fps stream, as OpenCV gives it
        def __init__(self, url, api):
            self.n = 0

        def isOpened(self):
            return True

        def set(self, *args):
            return True

        def get(self, prop):
            return 0  # a stream: no frame count

        def grab(self):
            _time.sleep(0.04)
            self.n += 1
            return True

        def retrieve(self):
            return True, f"frame-{self.n}"

        def release(self):
            pass

    monkeypatch.setitem(sys.modules, "cv2", SimpleNamespace(
        VideoCapture=Camera, CAP_FFMPEG=1900, CAP_PROP_BUFFERSIZE=38, CAP_PROP_FRAME_COUNT=7, CAP_PROP_FPS=5))

    class Slow:
        def detect(self, frame):
            _time.sleep(0.25)
            return [face()]

    from gateway.service.edge.worker import THUMBNAIL_WIDTH

    # Live view's frames (the camera's thumbnail, once a minute, is encoded too, smaller).
    previews = []
    w = CameraWorker("cam", "rtsp://x", on_report=lambda *a: None, detector_factory=Slow,
                     crop=lambda f, d: {"jpeg": b"x"}, fps=5.0,
                     encode=lambda frame, width, q: ((previews.append(frame) if width != THUMBNAIL_WIDTH else None) or b"jpeg",
                                                     1.0, 640, 360),
                     label_for=lambda tid: None)
    w.start()
    try:
        end = _time.monotonic() + 2.5
        while _time.monotonic() < end:
            w.want_preview()
            _time.sleep(0.1)
    finally:
        w.stop()
        w.join(5)
    # About 12 live frames a second; with the search in the camera's loop it was 4.
    assert len(previews) >= 15, len(previews)
    assert len(set(previews)) == len(previews)         # each a new frame
    assert 3 <= w.stats["frames"] <= 11, w.stats       # 0.25 s a search: at most 4 a second
    assert w.stats["faces"] == w.stats["frames"]
    # What the camera sends, and what live view made of it, for the console.
    assert 18 <= w.stats["source_fps"] <= 30, w.stats
    assert w.stats["preview_fps"] >= 8, w.stats
    assert w.stats["state"] == "stopped" and not w.is_alive()


# ── thumbnails: each camera's last frame, once a minute ─────────────────

def test_a_worker_keeps_a_small_copy_of_the_frame_as_its_thumbnail():
    from gateway.service.edge.worker import THUMBNAIL_QUALITY, THUMBNAIL_WIDTH

    asked = []

    def encode(frame, width, quality):
        asked.append((width, quality))
        return b"\xff\xd8thumb", 0.5, width, 270

    w = CameraWorker(CAM, "rtsp://cam/live", on_report=lambda *a: None, detector_factory=lambda: None,
                     crop=lambda *a: None, encode=encode)
    assert w.thumbnail == (0.0, None)
    w.take_thumbnail(np.zeros((1080, 1920, 3), dtype=np.uint8))
    at, jpeg = w.thumbnail
    assert jpeg == b"\xff\xd8thumb" and at > 0
    assert asked == [(THUMBNAIL_WIDTH, THUMBNAIL_QUALITY)]
    # Without an encoder (no OpenCV), there is none.
    bare = CameraWorker(CAM, "rtsp://cam/live", on_report=lambda *a: None, detector_factory=lambda: None, crop=lambda *a: None)
    bare.take_thumbnail(np.zeros((10, 10, 3), dtype=np.uint8))
    assert bare.thumbnail == (0.0, None)


async def test_the_manager_sends_each_new_thumbnail_once():
    m, server = manager([camera("detection")])
    await m.refresh_config()
    worker = m.workers[CAM][0]
    assert await m.send_thumbnails() == 0 and not server.posted("/thumbnails")  # none taken yet
    worker.thumbnail = (1000.0, b"\xff\xd8one")
    server_reply = {"ok": True, "stored": 1}
    sent = []

    async def answer(method, path, json=None, params=None, timeout=60.0):
        sent.append((path, json))
        return 200, server_reply
    m._request = answer
    assert await m.send_thumbnails() == 1
    (path, body), = sent
    assert path == "/gateways/gw-1/thumbnails"
    (item,) = body["thumbnails"]
    assert item["camera_id"] == CAM and base64.b64decode(item["image"]) == b"\xff\xd8one"
    assert item["taken_at"].startswith("1970-01-01T00:16:40")
    assert await m.send_thumbnails() == 0 and len(sent) == 1      # the same frame: not again
    worker.thumbnail = (1060.0, b"\xff\xd8two")
    assert await m.send_thumbnails() == 1 and len(sent) == 2      # a newer one


async def test_thumbnails_wait_for_a_server_that_keeps_them():
    m, _server = manager([camera("detection")])
    await m.refresh_config()
    m.workers[CAM][0].thumbnail = (1000.0, b"\xff\xd8one")
    calls = []

    async def old_server(method, path, json=None, params=None, timeout=60.0):
        calls.append(path)
        return 404, {"error": "Not found"}
    m._request = old_server
    assert await m.send_thumbnails() == 0 and len(calls) == 1
    assert await m.send_thumbnails() == 0 and len(calls) == 1      # not asked again every minute

    async def failing(method, path, json=None, params=None, timeout=60.0):
        calls.append(path)
        return 503, None
    m._thumbs_paused_until = 0.0
    m._request = failing
    assert await m.send_thumbnails() == 0 and len(calls) == 2
    assert await m.send_thumbnails() == 0 and len(calls) == 3      # not marked sent: tried again


async def test_thumbnails_go_a_few_at_a_time():
    from gateway.service.edge.manager import THUMBNAIL_BATCH

    cams = [dict(camera("detection"), id=f"11111111-1111-4111-8111-{i:012d}") for i in range(THUMBNAIL_BATCH + 3)]
    m, _server = manager(cams)
    await m.refresh_config()
    for cid, (worker, _sig) in m.workers.items():
        worker.thumbnail = (1000.0, b"\xff\xd8" + cid.encode())
    batches = []

    async def answer(method, path, json=None, params=None, timeout=60.0):
        batches.append(len(json["thumbnails"]))
        return 200, {"ok": True, "stored": len(json["thumbnails"])}
    m._request = answer
    assert await m.send_thumbnails() == THUMBNAIL_BATCH + 3
    assert batches == [THUMBNAIL_BATCH, 3]
