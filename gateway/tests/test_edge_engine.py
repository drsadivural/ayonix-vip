"""
The device's built-in face engine at work (gateway/service/edge/
engine_local.py with manager.py): the server offering its model files, the
device fetching and checking them when a camera needs them, the feature
extraction and face recognition modes running on it, the limits on the
gallery copy, and the device's own state in the heartbeat.

The last tests run the real engine end to end when AYONIX_TEST_ARCFACE_MODELS
names the folder holding det_10g.onnx and w600k_r50.onnx: the device fetches
them from a stand-in server, the gallery holds templates the server's own
pipeline made, and the device recognises the face on its own.
"""
from __future__ import annotations

import asyncio
import base64
import hashlib
import os
import sys
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

from gateway.service.edge import arcface, engine_local, matching
from gateway.service.edge.manager import EdgeManager
from gateway.service.edge.tracking import FaceDet, Report

ROOT = Path(__file__).resolve().parents[2]
CAM = "22222222-2222-4222-8222-222222222222"
OFFER = {"name": "arcface", "model_version": "arcface-v1.0", "path": "/edge/models/arcface/",
         "files": ["det_10g.onnx", "w600k_r50.onnx"]}
MODELS = os.environ.get("AYONIX_TEST_ARCFACE_MODELS", "")
HAVE_MODELS = bool(MODELS) and all(os.path.isfile(os.path.join(MODELS, f)) for f in arcface.MODEL_FILES)


class Files:
    """The server's /edge/ files: `fetch` as LocalEngine calls it."""

    def __init__(self, files: dict, corrupt: bool = False):
        self.files, self.corrupt, self.got = files, corrupt, []

    async def __call__(self, path, dest=None, progress=None):
        self.got.append(path)
        name = path.rsplit("/", 1)[-1]
        if name.endswith(".sha256"):
            data = self.files.get(name[:-7])
            return (200, hashlib.sha256(data).hexdigest().encode() + b"  " + name[:-7].encode()) if data else (404, None)
        data = self.files.get(name)
        if data is None:
            return 404, None
        if self.corrupt:
            data = data[:-1] + bytes([data[-1] ^ 1])
        Path(dest).write_bytes(data)
        if progress:
            progress(len(data), len(data))
        return 200, None


class StubArcFace:
    """Stands in for the two networks: every face is the same template."""

    loaded = 0

    def __init__(self, models_dir, backend="auto"):
        for f in arcface.MODEL_FILES:
            assert Path(models_dir, f).is_file()
        StubArcFace.loaded += 1
        self.backend, self.load_seconds = "stub", 0.0

    def detect(self, image, max_faces=1, threshold=0.5):
        return []

    def embed(self, image, closeup_retry=False):
        emb = np.zeros(512, np.float32)
        emb[0] = 1.0
        return {"embedding": emb, "confidence": 0.9, "bbox": [1.0, 2.0, 30.0, 40.0], "landmarks": [[0.0, 0.0]] * 5}


class Server:
    def __init__(self, cameras, gallery=None, offer=OFFER):
        self.cameras, self.calls, self.gallery_pages = cameras, [], []
        self.gallery = gallery if gallery is not None else {
            "faces": 2, "recognition_limit": 1_000_000, "recognition_allowed": True,
            "engines": ["ayonix-frs-003", "arcface-v1.0"]}
        self.offer = offer

    async def __call__(self, method, path, json=None, params=None, timeout=60.0):
        self.calls.append((method, path, json, params))
        if path.endswith("/config"):
            return 200, {"cameras": self.cameras, "engine": {"model_version": "ayonix-frs-003"},
                         "device_engine": self.offer, "gallery": self.gallery,
                         "match": {"confidence": 0.48, "raw_threshold": 0.48}}
        if path.endswith("/gallery/version"):
            return 200, {"version": "v1"}
        if path.endswith("/gallery"):
            return 200, self.gallery_pages.pop(0)
        return 200, {"ok": True, "matched": False}

    def posted(self, suffix):
        return [c for c in self.calls if c[0] == "POST" and c[1].endswith(suffix)]


class Monitor:
    def __init__(self, available=8 * 2**30):
        self.available = available

    def memory(self):
        return {"total": 16 * 2**30, "available": self.available, "used": 2**30, "percent": 10.0}

    def snapshot(self):
        return {"cpu": {"percent": 12.5, "cores": 4}, "memory": self.memory(),
                "disk": {"total": 64 * 2**30, "free": 40 * 2**30, "percent": 37.5},
                "accelerators": [{"name": "fdab0000.npu", "kind": "npu", "percent": 30.0}], "temperature": 51.2}


class Workers:
    def __init__(self, cid, url, fps, label):
        self.stats, self.alive = {"state": "running"}, False

    def start(self):
        self.alive = True

    def stop(self):
        self.alive = False

    def is_alive(self):
        return self.alive


def camera(role):
    return {"id": CAM, "name": "Gate", "role": role, "rtsp_url": "rtsp://10.0.0.7/live"}


def device(tmp_path, cameras, files=None, gallery=None, monitor=None, offer=OFFER):
    server = Server(cameras, gallery=gallery, offer=offer)
    cfg = SimpleNamespace(gateway_id="gw-9", engine_url=None, cloud_api_base="https://frs.local:9443/functions/v1/gateway-api")
    fetch = Files(files if files is not None else {"det_10g.onnx": b"det" * 10, "w600k_r50.onnx": b"rec" * 10})
    local = engine_local.LocalEngine(cfg, models_dir=tmp_path / "models", fetch=fetch)
    m = EdgeManager(cfg, request=server, engine_request=None, worker_factory=Workers,
                    detector_status=lambda: {"ok": True}, builtin_engine=local,
                    system_monitor=monitor or Monitor())
    return m, server, local, fetch


async def settle(m, local):
    await m.refresh_config()
    await m.refresh_engine()
    if local._task is not None:
        await local._task
    await m.refresh_engine()


def _gray_jpeg() -> bytes:
    import cv2

    return cv2.imencode(".jpg", np.full((64, 64, 3), 128, np.uint8))[1].tobytes()


GRAY_JPEG = _gray_jpeg()


def report(jpeg=GRAY_JPEG, track=3):
    det = FaceDet(box=(10, 10, 40, 50), landmarks=[(20, 25), (40, 25), (30, 35), (22, 45), (38, 45)], score=0.9)
    return Report(track_id=track, payload={"jpeg": jpeg, "landmarks": [[1, 2]] * 5, "bbox": [0, 0, 10, 10]},
                  det=det, quality=0.8, seen_at=0.0)


@pytest.fixture(autouse=True)
def stub_networks(monkeypatch, request):
    if "real_engine" not in request.keywords:
        monkeypatch.setattr(engine_local.arcface, "ArcFace", StubArcFace)


def test_the_server_address_comes_from_the_api_address():
    assert engine_local.server_origin("https://192.168.3.10:9443/functions/v1/gateway-api") == "https://192.168.3.10:9443"
    assert engine_local.server_origin("ftp://x/y") is None and engine_local.server_origin(None) is None


def test_only_the_engines_own_files_from_a_path_on_the_server_are_taken():
    assert engine_local._valid_offer(OFFER)["files"] == ["det_10g.onnx", "w600k_r50.onnx"]
    assert engine_local._valid_offer({**OFFER, "files": ["../../etc/passwd", "w600k_r50.onnx"]}) is None
    assert engine_local._valid_offer({**OFFER, "path": "https://elsewhere.example/"}) is None
    assert engine_local._valid_offer({**OFFER, "path": "/edge/../x/"}) is None
    assert engine_local._valid_offer({**OFFER, "model_version": "other"}) is None


async def test_offered_by_the_server_both_modes_are_available_before_anything_is_fetched(tmp_path):
    m, _, local, fetch = device(tmp_path, [camera("detection")])
    await settle(m, local)
    caps = m.capabilities()
    assert caps["roles"] == ["detection", "extraction", "recognition"]
    assert caps["engine"]["state"] == "available" and caps["engine"]["builtin"] is True
    assert fetch.got == []                      # nothing needs it yet


async def test_without_the_servers_offer_the_device_does_detection_only(tmp_path):
    m, _, local, _ = device(tmp_path, [camera("extraction")], offer=None)
    await settle(m, local)
    assert m.capabilities()["roles"] == ["detection"]
    role, why = m.effective_role("extraction")
    assert role == "detection" and "no face engine" in why


async def test_a_camera_in_extraction_mode_fetches_checks_and_loads_the_engine_then_sends_templates(tmp_path):
    m, server, local, fetch = device(tmp_path, [camera("extraction")])
    await settle(m, local)
    assert m.local_engine["state"] == "ready"
    assert sorted(p.name for p in (tmp_path / "models").iterdir()) == [
        "det_10g.onnx", "det_10g.onnx.sha256", "w600k_r50.onnx", "w600k_r50.onnx.sha256"]
    await m.handle(CAM, report(), 1_700_000_000.0)
    (_, path, body, _), = server.posted("/embeddings")
    assert path == "/gateways/gw-9/embeddings" and body["model_version"] == "arcface-v1.0"
    assert matching.decode_template(body["embedding"]).shape == (512,)
    assert server.posted("/faces") == [] and m.camera_stats[CAM]["fallback"] is None

    # Started again: the files are there and still match, so nothing is fetched.
    before = len(fetch.got)
    local2 = engine_local.LocalEngine(m.config, models_dir=tmp_path / "models", fetch=fetch)
    local2.set_offer(OFFER)
    assert await local2.prepare() is True
    assert [p for p in fetch.got[before:] if not p.endswith(".sha256")] == []


async def test_a_file_that_does_not_match_its_checksum_is_thrown_away_and_faces_go_to_the_server(tmp_path):
    m, server, local, fetch = device(tmp_path, [camera("extraction")])
    fetch.corrupt = True
    await settle(m, local)
    assert m.local_engine["state"] == "error" and "did not download intact" in m.local_engine["detail"]
    assert not any(p.suffix in (".onnx", ".part") for p in (tmp_path / "models").iterdir())
    await m.handle(CAM, report(), 1_700_000_000.0)
    assert len(server.posted("/faces")) == 1
    assert "could not start" in m.camera_stats[CAM]["fallback"]


async def test_while_the_engine_is_being_fetched_faces_go_to_the_server_and_say_so(tmp_path):
    m, server, local, _ = device(tmp_path, [camera("recognition")])
    await m.refresh_config()
    local.status = {"state": "downloading", "progress": 40}
    m.local_engine = local.describe()
    await m.handle(CAM, report(), 1_700_000_000.0)
    assert len(server.posted("/faces")) == 1
    assert "being fetched from the server (40%)" in m.camera_stats[CAM]["fallback"]


async def test_recognition_copies_the_gallery_and_matches_on_the_device(tmp_path):
    m, server, local, _ = device(tmp_path, [camera("recognition")])
    await settle(m, local)
    probe = np.zeros(512, np.float32)
    probe[0] = 1.0
    near = probe.copy()
    near[1] = 0.2
    server.gallery_pages = [{"templates": [{"person_id": "p-1", "embedding": matching.encode_template(near)}],
                             "persons": [{"id": "p-1", "display_name": "Visitor One"}], "next": None}]
    assert await m.refresh_gallery() is True
    (_, _, _, params), = [c for c in server.calls if c[1].endswith("/gallery")]
    assert params["model_version"] == "arcface-v1.0"
    out = await m.handle(CAM, report(), 1_700_000_000.0)
    (_, _, body, _), = server.posted("/events")
    assert out["matched"] and body["person_id"] == "p-1" and body["model_version"] == "arcface-v1.0"
    assert "embedding" not in body


async def test_above_a_million_faces_recognition_is_off_and_says_why(tmp_path):
    gallery = {"faces": 1_000_001, "recognition_limit": 1_000_000, "engines": ["arcface-v1.0"]}
    m, server, local, _ = device(tmp_path, [camera("recognition")], gallery=gallery)
    await settle(m, local)
    role, why = m.effective_role("recognition")
    assert role == "extraction"
    assert why == ("the face database has 1,000,001 faces, more than the 1,000,000 a device can hold; "
                   "the server matches them instead")
    assert await m.refresh_gallery() is False                    # no copy is made
    assert not [c for c in server.calls if c[1].endswith("/gallery")]
    await m.handle(CAM, report(), 1_700_000_000.0)
    assert len(server.posted("/embeddings")) == 1 and server.posted("/events") == []


async def test_the_servers_own_refusal_is_passed_on(tmp_path):
    gallery = {"faces": 10, "recognition_allowed": False, "recognition_reason": "kept on the server by the administrator",
               "engines": ["arcface-v1.0"]}
    m, _, local, _ = device(tmp_path, [camera("recognition")], gallery=gallery)
    await settle(m, local)
    assert m.effective_role("recognition") == ("extraction", "kept on the server by the administrator")


async def test_a_gallery_that_would_not_fit_in_the_devices_memory_is_not_copied(tmp_path):
    gallery = {"faces": 400_000, "recognition_limit": 1_000_000, "engines": ["arcface-v1.0"]}
    m, _, local, _ = device(tmp_path, [camera("recognition")], gallery=gallery, monitor=Monitor(available=512 * 2**20))
    await settle(m, local)
    role, why = m.effective_role("recognition")
    assert role == "extraction" and "needs about 0.8 GB of memory" in why and "0.5 GB free" in why


async def test_an_engine_whose_templates_the_server_keeps_is_matched_even_if_not_the_servers_own(tmp_path):
    m, _, local, _ = device(tmp_path, [camera("extraction")], gallery={"faces": 1, "engines": ["ayonix-frs-003"]})
    await settle(m, local)
    role, why = m.effective_role("extraction")
    assert role == "detection" and "keeps no templates of this device's engine (arcface-v1.0)" in why
    m.server_gallery = {"faces": 1, "engines": ["ayonix-frs-003", "arcface-v1.0"]}
    assert m.effective_role("extraction") == ("extraction", None)


async def test_the_heartbeat_carries_the_devices_own_state(tmp_path):
    m, _, local, _ = device(tmp_path, [camera("detection")])
    await settle(m, local)
    system = m.stats()["system"]
    assert system["cpu"]["percent"] == 12.5 and system["memory"]["available"] == 8 * 2**30
    assert system["accelerators"][0]["kind"] == "npu" and system["temperature"] == 51.2


# ── the real engine, end to end ─────────────────────────────────────────────

def _server_pipeline(monkeypatch):
    sys.path.insert(0, str(ROOT / "inference-server"))
    try:
        from app import face_engine
        import app.ayonix_engine as ayonix_engine
    finally:
        sys.path.remove(str(ROOT / "inference-server"))
    monkeypatch.setattr(ayonix_engine, "active", lambda *a, **k: None)   # the server running ArcFace
    return face_engine


@pytest.fixture
def astronaut():
    skimage = pytest.importorskip("skimage.data")
    cv2 = pytest.importorskip("cv2")
    return cv2.cvtColor(skimage.astronaut(), cv2.COLOR_RGB2BGR)   # NASA, public domain


@pytest.mark.real_engine
@pytest.mark.skipif(not HAVE_MODELS, reason="set AYONIX_TEST_ARCFACE_MODELS to the buffalo_l models")
async def test_end_to_end_the_device_recognises_a_face_the_server_enrolled(tmp_path, astronaut, monkeypatch):
    import cv2

    pytest.importorskip("onnxruntime")
    face_engine = _server_pipeline(monkeypatch)
    files = {f: Path(MODELS, f).read_bytes() for f in arcface.MODEL_FILES}

    # The server enrols the photo with its own ArcFace: the gallery template.
    enrolled = face_engine.detect_faces_offline(astronaut, MODELS, False, 1, 0.5)[0]
    stranger = np.random.default_rng(7).standard_normal(512).astype(np.float32)

    # The camera later sees the same face: darker, smaller, framed by the
    # device's face crop (the best view of the track).
    x1, y1, x2, y2 = (int(v) for v in enrolled["bbox"])
    seen = cv2.convertScaleAbs(astronaut, alpha=0.7, beta=-10)
    crop = seen[max(0, y1 - 40):y2 + 40, max(0, x1 - 40):x2 + 40]
    crop = cv2.resize(crop, (crop.shape[1] * 2 // 3, crop.shape[0] * 2 // 3))
    jpeg = cv2.imencode(".jpg", crop, [cv2.IMWRITE_JPEG_QUALITY, 90])[1].tobytes()

    m, server, local, fetch = device(tmp_path, [camera("recognition")], files=files)
    await settle(m, local)
    assert m.local_engine["state"] == "ready", m.local_engine
    assert local.engine.backend == "onnxruntime"
    server.gallery_pages = [{
        "templates": [{"person_id": "p-astro", "embedding": matching.encode_template(enrolled["embedding"])},
                      {"person_id": "p-other", "embedding": matching.encode_template(stranger)}],
        "persons": [{"id": "p-astro", "display_name": "Astronaut"}, {"id": "p-other", "display_name": "Other"}],
        "next": None}]
    assert await m.refresh_gallery() is True and m.gallery.size == 2

    out = await m.handle(CAM, report(jpeg), 1_700_000_000.0)
    body = server.posted("/events")[-1][2]
    assert out["matched"] and body["person_id"] == "p-astro", body
    assert body["cosine"] > 0.6 and body["confidence"] == pytest.approx(body["cosine"], abs=1e-4)
    assert m.label_for(3)[:2] == ("match", "Astronaut")

    # Nobody in the gallery looks like them: no match, and still an event.
    m.gallery.load([("p-other", stranger)], {"p-other": "Other"}, "v2", "arcface-v1.0")
    out = await m.handle(CAM, report(jpeg, track=4), 1_700_000_001.0)
    body = server.posted("/events")[-1][2]
    assert not out["matched"] and body["person_id"] is None


@pytest.mark.real_engine
@pytest.mark.skipif(not HAVE_MODELS, reason="set AYONIX_TEST_ARCFACE_MODELS to the buffalo_l models")
async def test_end_to_end_extraction_sends_the_template_the_server_would_have_made(tmp_path, astronaut, monkeypatch):
    import cv2

    pytest.importorskip("onnxruntime")
    face_engine = _server_pipeline(monkeypatch)
    files = {f: Path(MODELS, f).read_bytes() for f in arcface.MODEL_FILES}
    jpeg = cv2.imencode(".jpg", astronaut[0:300, 100:400], [cv2.IMWRITE_JPEG_QUALITY, 90])[1].tobytes()
    m, server, local, _ = device(tmp_path, [camera("extraction")], files=files)
    await settle(m, local)
    await m.handle(CAM, report(jpeg), 1_700_000_000.0)
    (_, _, body, _), = server.posted("/embeddings")
    sent = matching.decode_template(body["embedding"])
    # What the server's own engine makes of the same picture (detection mode).
    img = cv2.imdecode(np.frombuffer(jpeg, np.uint8), cv2.IMREAD_COLOR)
    theirs = np.asarray(face_engine.detect_faces_offline(img, MODELS, False, 1, 0.5)[0]["embedding"], np.float32)
    assert float(sent @ theirs) > 0.9999
    assert base64.b64decode(body["image"]) == jpeg      # the face photo goes with it, for the event
