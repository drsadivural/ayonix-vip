"""
The device's face processing, as the server configures it.

  * Every CONFIG_INTERVAL seconds: GET /gateways/<id>/config - the cameras this
    device hosts, each with its role and stream credentials, the server's
    engine and its match settings. A worker thread runs per camera (worker.py);
    a changed address or role restarts it, a camera moved away stops it.
  * Each track's best view goes to `_handle`, by the camera's role:
      detection    POST /faces       the face, landmarks; the server matches
      extraction   POST /embeddings  the template from the device's engine
      recognition  POST /events      matched here against the gallery copy
    A role this device cannot do as configured (its engine still being
    fetched, an engine whose templates the server does not keep, the gallery
    not copied yet, or a gallery too big for the device) falls back to the
    one below it, and says so in its stats: a camera keeps being recognised
    either way.
  * The gallery copy (recognition): re-read when its version changes, and
    hourly regardless.
  * The heartbeat carries `capabilities()` and `stats()`.
  * Every THUMBNAIL_INTERVAL seconds: POST /gateways/<id>/thumbnails - each
    camera's last frame (taken by its worker), its thumbnail in the console.
  * Live view (relay/control_ws.py): `preview_source(camera_id)` gives the
    camera's frames as its worker reads them, with the faces it follows and
    who each was recognised as (`label_for`, from the answers above).

How a camera's stream is decoded depends on the device (hardware.py,
capture.py): a Raspberry Pi's, or any device with hardware video decoders,
decodes through FFmpeg, in hardware while its decoders have room
(DecodePlan), a few frames a second; a PC as before, with OpenCV. The
heartbeat says which (stats.cameras.*.decoder) and what the device has
(capabilities.hardware).

The device's own engine is an Ayonix FRS engine (inference-server) at
`config.engine_url` when its administrator set one (on Windows, the one
deploy/windows/engine.ps1 installs); otherwise the built-in ArcFace engine
(engine_local.py), whose model files the server offers. The heartbeat also
carries the device's own state (sysinfo.py): processor, memory, disk,
accelerators, temperature.
"""
from __future__ import annotations

import asyncio
import base64
import logging
import os
import platform
import socket
import time
from datetime import datetime, timezone
from typing import Any, Callable, Dict, List, Optional, Tuple

from . import capture, hardware, matching
from .streams import resolve_stream_url
from .sysinfo import SystemMonitor
from .tracking import FaceDet, Report, face_pose

logger = logging.getLogger("ayonix.edge")

CONFIG_INTERVAL = 15.0
ENGINE_INTERVAL = 30.0
GALLERY_INTERVAL = 60.0
GALLERY_FULL_RESYNC = 3600.0
QUEUE_MAX = 200
THUMBNAIL_INTERVAL = 60.0
# Thumbnails sent in one request, at most.
THUMBNAIL_BATCH = 8
# A server too old to keep thumbnails (404) is asked again after this long.
THUMBNAIL_RETRY = 600.0
SENDERS = 4
DEFAULT_FPS = 5.0
# How long a face's result is kept for live view: longer than a track lasts.
LABEL_TTL = 300.0
# The most faces a device keeps a copy of for the recognition mode; the
# server says its own (GET /config: gallery.recognition_limit).
RECOGNITION_LIMIT = 1_000_000
# A gallery copy may take at most this share of the memory the device has
# free (each face: its template's values as 4-byte floats, plus its id).
GALLERY_MEMORY_SHARE = 0.6
# Views of a face sent with each report, its photo first: the engine fuses
# them into one template (a blurred or turned face is read far more surely
# from several views than from its best one alone).
MAX_VIEWS = 4
# What a camera's stream address is made from (GET /config).
_STREAM_FIELDS = ("stream_url", "rtsp_url", "ip", "port", "xaddr", "vendor", "channel_number", "username", "password")


def _iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, tz=timezone.utc).isoformat()


def report_views(report: Report) -> List[Tuple[Dict[str, Any], Optional[FaceDet], float]]:
    """The views to send with a report: its photo, then the track's other best
    views (best first), at most MAX_VIEWS, each once."""
    out: List[Tuple[Dict[str, Any], Optional[FaceDet], float]] = []
    seen = set()
    for payload, det, quality in [(report.payload, report.det, report.quality)] + [
            (v.payload, v.det, v.quality) for v in report.views]:
        if len(out) >= MAX_VIEWS:
            break
        if not isinstance(payload, dict) or not payload.get("jpeg") or id(payload) in seen:
            continue
        seen.add(id(payload))
        out.append((payload, det, float(quality)))
    return out


def view_meta(det: Optional[FaceDet], quality: float) -> Dict[str, Any]:
    """How a view was judged, for the server's records: its quality, the
    detector's score, the head's turn and tilt, sharpness and light."""
    meta: Dict[str, Any] = {"quality": round(max(0.0, quality), 4)}
    if det is None:
        return meta
    meta["score"] = round(float(det.score), 4)
    pose = face_pose(det)
    if pose is not None:
        meta.update(yaw=round(pose[0], 3), pitch=round(pose[1], 3), eyes=round(pose[2], 1))
    for k in ("sharpness", "brightness", "clipped", "dark"):
        v = (det.metrics or {}).get(k)
        if isinstance(v, (int, float)):
            meta[k] = v
    return meta


class EdgeManager:
    def __init__(
        self,
        config,
        request: Callable[..., Any],
        engine_request: Optional[Callable[..., Any]] = None,
        worker_factory: Optional[Callable[..., Any]] = None,
        detector_status: Optional[Callable[[], Dict[str, Any]]] = None,
        builtin_engine: Optional[Any] = None,
        system_monitor: Optional[Any] = None,
        device: Optional[Any] = None,
    ):
        """`request(method, path, json=None, params=None)` -> (status, body)
        reaches the server's gateway-api with this device's token;
        `engine_request(method, path, json=None)` -> (status, body) the
        engine its administrator set (`ayonix-gateway engine --url`), if any;
        `builtin_engine` (engine_local.LocalEngine) the one it has otherwise."""
        self.config = config
        self._request = request
        self._engine_request = engine_request
        self.builtin = builtin_engine
        self.sysmon = system_monitor or SystemMonitor()
        self._worker_factory = worker_factory or self._default_worker
        self._detector_status = detector_status or self._default_detector_status
        self._tasks: List[asyncio.Task] = []
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self._queue: Optional[asyncio.Queue] = None
        self.cameras: Dict[str, Dict[str, Any]] = {}
        self.workers: Dict[str, Tuple[Any, Tuple]] = {}
        self.server_engine: Dict[str, Any] = {}
        # The gallery as the server keeps it (GET /config): how many faces,
        # which engines' templates, whether a device may hold a copy.
        self.server_gallery: Dict[str, Any] = {}
        self.match: Dict[str, float] = {"confidence": 0.48, "raw_threshold": 0.48}
        self.local_engine: Dict[str, Any] = {"state": "none"}
        self.gallery = matching.Gallery()
        self._gallery_synced_at = 0.0
        self.counters: Dict[str, int] = {"sent": 0, "failed": 0, "dropped": 0, "matched": 0, "no_face": 0}
        self.camera_stats: Dict[str, Dict[str, Any]] = {}
        self.last_config_error: Optional[str] = None
        # Track id -> (kind, name, confidence, when): what each face being
        # followed was recognised as, for live view. Read by worker threads.
        self.labels: Dict[int, Tuple[str, Optional[str], Optional[float], float]] = {}
        # When each camera's last thumbnail sent was taken.
        self._thumbs_sent: Dict[str, float] = {}
        self._thumbs_paused_until = 0.0
        # What the device has (hardware.Device, read once) and its hardware
        # decoders shared out between the cameras; why a camera has none.
        self._device = device
        self.decode_plan: Optional[capture.DecodePlan] = None
        self.decode_notes: Dict[str, str] = {}

    # ── lifecycle ─────────────────────────────────────────────
    def start(self) -> None:
        if self._tasks:
            return
        self._loop = asyncio.get_running_loop()
        self._queue = asyncio.Queue(maxsize=QUEUE_MAX)
        self._tasks = [asyncio.create_task(self._config_loop(), name="edge-config")]
        self._tasks += [asyncio.create_task(self._send_loop(), name=f"edge-send-{i}") for i in range(SENDERS)]
        self._tasks.append(asyncio.create_task(self._engine_loop(), name="edge-engine"))
        self._tasks.append(asyncio.create_task(self._gallery_loop(), name="edge-gallery"))
        self._tasks.append(asyncio.create_task(self._thumbnail_loop(), name="edge-thumbnails"))
        if self._device is None:
            self._tasks.append(asyncio.create_task(self._read_device(), name="edge-device"))
        logger.info("Edge processing started")

    async def _read_device(self) -> None:
        try:
            device = await asyncio.to_thread(hardware.Device.read)
        except Exception as exc:  # never in the way of the cameras
            logger.warning("Could not read what this device has: %s", exc)
            return
        if self._device is None:
            self._device = device
            logger.info("Device: %s", device.describe())

    @property
    def device(self) -> Any:
        """What this device has (read now if not yet)."""
        if self._device is None:
            self._device = hardware.Device.read()
        return self._device

    def stop(self) -> None:
        for t in self._tasks:
            t.cancel()
        self._tasks = []
        for cid, (worker, _sig) in list(self.workers.items()):
            worker.stop()
            self._released(cid)
        self.workers = {}
        self.cameras = {}

    def _released(self, camera_id: str) -> None:
        if self.decode_plan is not None:
            self.decode_plan.release(camera_id)
        self.decode_notes.pop(camera_id, None)

    # ── what the heartbeat reports ────────────────────────────
    def capabilities(self) -> Dict[str, Any]:
        det = self._detector_status()
        state = self._engine_state().get("state")
        # A separate engine counts once it answers; the built-in one as soon
        # as the server offers its files (it fetches them when a camera needs it).
        builtin = bool(self.local_engine.get("builtin"))
        engine_ok = state == "ready" or (builtin and state in ("available", "downloading", "loading"))
        roles = ["detection"] if det.get("ok") else []
        if det.get("ok") and engine_ok:
            roles += ["extraction", "recognition"]
        out = {
            "agent": "ayonix-edge",
            "roles": roles,
            "detector": det,
            "engine": {k: self.local_engine.get(k) for k in
                       ("state", "name", "model_version", "dim", "detail", "progress", "builtin", "backend")
                       if self.local_engine.get(k) is not None},
            "host": {"hostname": socket.gethostname(), "platform": platform.system(), "machine": platform.machine()},
        }
        if self._device is not None:
            try:
                hw = self._device.describe()
                if self.decode_plan is not None:
                    hw["decoding"] = self.decode_plan.usage()
                out["hardware"] = hw
            except Exception as exc:  # pragma: no cover - never in the way of the heartbeat
                out["hardware"] = {"error": str(exc)}
        return out

    def stats(self) -> Dict[str, Any]:
        cams: Dict[str, Any] = {}
        for cid, cam in self.cameras.items():
            w = self.workers.get(cid)
            s = dict(w[0].stats) if w else {"state": "waiting"}
            s.update(self.camera_stats.get(cid, {}))
            if cid in self.decode_notes:
                s["decode_note"] = self.decode_notes[cid]
            s["role"] = cam.get("role")
            cams[cid] = s
        return {
            "cameras": cams,
            "queue": self._queue.qsize() if self._queue else 0,
            "gallery": {"size": self.gallery.size, "model_version": self.gallery.model_version, "version": self.gallery.version},
            "counters": dict(self.counters),
            "config_error": self.last_config_error,
            "system": self._system(),
            "at": _iso(time.time()),
        }

    def _system(self) -> Dict[str, Any]:
        try:
            return self.sysmon.snapshot()
        except Exception as exc:  # never let it stop the heartbeat
            return {"error": str(exc)}

    # ── config ────────────────────────────────────────────────
    async def _config_loop(self) -> None:
        while True:
            try:
                await self.refresh_config()
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # keep going: the server may be restarting
                self.last_config_error = str(exc)
                logger.warning("Edge config refresh failed: %s", exc)
            await asyncio.sleep(CONFIG_INTERVAL)

    async def refresh_config(self) -> None:
        status, body = await self._request("GET", f"/gateways/{self.config.gateway_id}/config")
        if status != 200 or not isinstance(body, dict):
            raise RuntimeError(f"config: HTTP {status}")
        self.last_config_error = None
        self.server_engine = body.get("engine") or {}
        self.server_gallery = body.get("gallery") if isinstance(body.get("gallery"), dict) else {}
        if self.builtin is not None:
            self.builtin.set_offer(body.get("device_engine"))
        m = body.get("match") or {}
        self.match = {
            "confidence": float(m.get("confidence") or 0.48),
            "raw_threshold": float(m.get("raw_threshold") or 0.48),
        }
        wanted: Dict[str, Dict[str, Any]] = {}
        for cam in body.get("cameras") or []:
            if isinstance(cam, dict) and cam.get("id") and cam.get("role") in ("detection", "extraction", "recognition"):
                wanted[cam["id"]] = cam
        # Moved away or role removed: stop.
        for cid in [c for c in self.workers if c not in wanted]:
            self.workers.pop(cid)[0].stop()
            self.camera_stats.pop(cid, None)
            self._released(cid)
        self.cameras = wanted
        for cid, cam in wanted.items():
            # Changed stream settings restart the worker; a changed role does
            # not (each report reads the role when it is sent). The address is
            # worked out (over ONVIF, perhaps) only when a worker starts.
            sig = (tuple(cam.get(k) for k in _STREAM_FIELDS), DEFAULT_FPS)
            current = self.workers.get(cid)
            if current and current[1] == sig and current[0].is_alive():
                continue
            if current:
                self.workers.pop(cid)[0].stop()
                self._released(cid)
            url = await resolve_stream_url(cam)
            if not url:
                self.camera_stats[cid] = {"state": "error", "last_error": "no stream address: add the camera's RTSP address or its credentials"}
                continue
            self.camera_stats.pop(cid, None)
            worker = self._worker_factory(cid, url, sig[1], cam.get("name") or cid)
            self.workers[cid] = (worker, sig)
            worker.start()
        if self.builtin is not None and not self._engine_set() and self._wants_engine():
            self.builtin.ensure()
        self._share_threads()

    def _share_threads(self) -> None:
        """On a small board, OpenCV's threads shared out between the cameras:
        each camera's search runs in its own thread, and several searches each
        spreading over all the cores only take turns on them."""
        if self._device is None or not getattr(self._device, "small", False) or not self.workers:
            return
        try:
            import cv2

            cv2.setNumThreads(max(1, int(self._device.cores) // len(self.workers)))
        except Exception:  # pragma: no cover - no OpenCV
            pass

    # ── the device's own engine ───────────────────────────────
    async def _engine_loop(self) -> None:
        while True:
            try:
                await self.refresh_engine()
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                self.local_engine = {"state": "error", "detail": str(exc)}
            await asyncio.sleep(ENGINE_INTERVAL)

    def _wants_engine(self) -> bool:
        return any(c.get("role") in ("extraction", "recognition") for c in self.cameras.values())

    def _engine_set(self) -> bool:
        """Whether its administrator set an engine on this device (it comes first)."""
        return self._engine_request is not None and bool(getattr(self.config, "engine_url", None))

    def _engine(self) -> Optional[Callable[..., Any]]:
        """Who makes templates here: the engine set on the device, else the built-in one."""
        return self._engine_request if self._engine_set() else self.builtin

    def _engine_state(self) -> Dict[str, Any]:
        """The engine's state now: the built-in one's as it is this moment (a
        download finishing is seen at once), a set one's as last asked."""
        if not self._engine_set() and self.builtin is not None:
            self.local_engine = self.builtin.describe()
        return self.local_engine

    async def refresh_engine(self) -> None:
        if not self._engine_request or not getattr(self.config, "engine_url", None):
            if self.builtin is None:
                self.local_engine = {"state": "none"}
                return
            if self._wants_engine():
                self.builtin.ensure()
            self.local_engine = self.builtin.describe()
            return
        status, body = await self._engine_request("GET", "/health")
        if status == 0:
            self.local_engine = {"state": "unreachable", "detail": "the engine did not answer"}
            return
        rec = (body or {}).get("recognition") if isinstance(body, dict) else None
        if status != 200 or not isinstance(rec, dict):
            detail = "the engine refused its key" if status in (401, 403) else f"engine health: HTTP {status}"
            self.local_engine = {"state": "error", "detail": detail}
            return
        name = rec.get("engine")
        self.local_engine = {
            "state": "ready" if rec.get("state") == "ready" else str(rec.get("state") or "unknown"),
            "name": name,
            "model_version": rec.get("id") if name == "ayonix" else ("arcface-v1.0" if name == "arcface" else None),
            "dim": rec.get("dim"),
        }

    # ── live view ─────────────────────────────────────────────
    def preview_source(self, camera_id: str):
        """The camera's frames for live view, when this device hosts it; else None."""
        if camera_id not in self.cameras:
            return None
        from .preview import PreviewSource

        return PreviewSource(
            camera_id,
            worker_for=lambda cid: (self.workers.get(cid) or (None,))[0],
            hosted=lambda cid: cid in self.cameras,
        )

    def relinked(self, track_id: int, how: str) -> None:
        """A face that came back took its ended track's id again (FaceTracker
        relink_*). Back "near" where it was lost, it is that person: the name
        stays. Back only by what they wear ("look"), it is a lead: the name
        goes until the server recognises the face again."""
        if how == "look":
            self.labels.pop(track_id, None)

    def label_for(self, track_id: int) -> Optional[Tuple[str, Optional[str], Optional[float]]]:
        """What the face of this track was recognised as: ("match", name,
        confidence) or ("unknown", None, None); None while nobody has said."""
        label = self.labels.get(track_id)
        return label[:3] if label else None

    def _label(self, report: Report, matched: bool, name: Optional[str], confidence: Any,
               person_id: Optional[str] = None) -> None:
        """Remember what a track's face was recognised as. A track is one
        person, so once recognised it keeps that name: a later, poorer view
        that matched nobody does not undo it, and another person replaces it
        only with a surer answer."""
        now = time.monotonic()
        try:
            conf = float(confidence) if matched and confidence is not None else None
        except (TypeError, ValueError):
            conf = None
        # (kind, name, confidence, when, person id)
        label = ("match", name or None, conf, now, person_id) if matched else ("unknown", None, None, now, None)
        prev = self.labels.get(report.track_id)
        if prev is not None and prev[0] == "match":
            if not matched:
                label = (*prev[:3], now, prev[4])
            else:
                same = prev[4] == person_id if (prev[4] and person_id) else prev[1] == (name or None)
                if same:
                    surest = max((c for c in (conf, prev[2]) if c is not None), default=None)
                    label = ("match", name or prev[1], surest, now, prev[4] or person_id)
                elif (conf or 0.0) <= (prev[2] or 0.0):
                    label = (*prev[:3], now, prev[4])
        self.labels[report.track_id] = label
        if len(self.labels) > 2000:
            for tid in [t for t, v in self.labels.items() if now - v[3] > LABEL_TTL]:
                self.labels.pop(tid, None)

    def _server_keeps(self, model_version: Optional[str]) -> bool:
        """Whether the server keeps a template of every face for this engine."""
        engines = self.server_gallery.get("engines")
        if isinstance(engines, list):
            return model_version in engines
        theirs = self.server_engine.get("model_version")   # servers from before device engines
        return not theirs or model_version == theirs

    def recognition_off(self) -> Optional[str]:
        """Why this device may not keep a copy of the gallery, or None."""
        g = self.server_gallery
        if g.get("recognition_allowed") is False:
            return str(g.get("recognition_reason") or "the server keeps face recognition on the server")
        faces = int(g.get("faces") or 0)
        limit = int(g.get("recognition_limit") or RECOGNITION_LIMIT)
        if faces > limit:
            return (f"the face database has {faces:,} faces, more than the {limit:,} a device can hold; "
                    "the server matches them instead")
        dim = int(self._engine_state().get("dim") or 512)
        need = faces * (dim * 4 + 64)
        mem = (self._system_cached() or {}).get("memory") or {}
        free = int(mem.get("available") or 0) + self.gallery.size * (dim * 4 + 64)
        if faces and free and need > free * GALLERY_MEMORY_SHARE:
            return (f"a copy of the face database ({faces:,} faces) needs about {need / 2**30:.1f} GB of memory, "
                    f"more than this device can spare ({free / 2**30:.1f} GB free)")
        return None

    def _system_cached(self) -> Optional[Dict[str, Any]]:
        now = time.monotonic()
        cached = getattr(self, "_sys_cache", None)
        if cached is None or now - cached[0] > 30.0:
            try:
                cached = (now, {"memory": self.sysmon.memory()})
            except Exception:
                cached = (now, {})
            self._sys_cache = cached
        return cached[1]

    def effective_role(self, role: str) -> Tuple[str, Optional[str]]:
        """The role this camera can have here now, and why it is lower if it is."""
        if role == "detection":
            return "detection", None
        eng = self._engine_state()
        state = eng.get("state")
        if state != "ready":
            if state == "downloading":
                why = f"the face engine is being fetched from the server ({eng.get('progress', 0)}%)"
            elif state in ("available", "loading"):
                why = "the face engine is starting on this device"
            elif state == "error":
                why = f"the face engine could not start: {eng.get('detail') or 'unknown error'}"
            else:
                why = "this device has no face engine; its faces go to the server instead"
            return "detection", why
        mine = eng.get("model_version")
        if not self._server_keeps(mine):
            return "detection", f"the server keeps no templates of this device's engine ({mine})"
        if role == "recognition":
            off = self.recognition_off()
            if off:
                return "extraction", off
            if self.gallery.size == 0 or self.gallery.model_version != mine:
                return "extraction", "the face database is still being copied to this device"
            return "recognition", None
        return "extraction", None

    # ── reports from the workers ──────────────────────────────
    def enqueue(self, camera_id: str, report: Report, captured_at: float) -> None:
        """From a worker thread: hand a report to the event loop (dropping the oldest if behind)."""
        if not self._loop or not self._queue:
            return

        def put() -> None:
            if self._queue.full():
                try:
                    self._queue.get_nowait()
                    self.counters["dropped"] += 1
                except asyncio.QueueEmpty:
                    pass
            self._queue.put_nowait((camera_id, report, captured_at))

        self._loop.call_soon_threadsafe(put)

    async def _send_loop(self) -> None:
        assert self._queue is not None
        while True:
            camera_id, report, captured_at = await self._queue.get()
            try:
                await self.handle(camera_id, report, captured_at)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                self.counters["failed"] += 1
                self.camera_stats.setdefault(camera_id, {})["send_error"] = str(exc)
                logger.warning("Could not send a face from camera %s: %s", camera_id, exc)

    async def handle(self, camera_id: str, report: Report, captured_at: float) -> Dict[str, Any]:
        cam = self.cameras.get(camera_id)
        if not cam:
            return {"skipped": "camera no longer hosted here"}
        crop = report.payload or {}
        views = report_views(report)
        images = [base64.b64encode(p["jpeg"]).decode("ascii") for p, _d, _q in views]
        image = images[0] if images else base64.b64encode(crop.get("jpeg", b"")).decode("ascii")
        common = {
            "camera_id": camera_id,
            "track_id": report.track_id,
            "captured_at": _iso(captured_at),
            "landmarks": crop.get("landmarks"),
            "bbox": crop.get("bbox"),
            "score": round(float(report.det.score), 4) if report.det else None,
            "quality": round(float(report.quality), 4),
            # The photo; then the track's other views, which a server that fuses
            # views reads too (one that does not ignores them).
            "image": image,
            "more_images": images[1:],
            "views": [view_meta(d, q) for _p, d, q in views],
        }
        weights = [max(0.05, q) for _p, _d, q in views] or [1.0]
        role, why = self.effective_role(cam.get("role") or "detection")
        st = self.camera_stats.setdefault(camera_id, {})
        st["effective_role"] = role
        st["fallback"] = why
        gid = self.config.gateway_id

        if role == "detection":
            status, body = await self._request("POST", f"/gateways/{gid}/faces", json=common)
            out = self._after(camera_id, status, body)
            self._label_from_server(report, status, body)
            return out

        extracted = await self._extract(images or [image], weights)
        if extracted is None:
            self.counters["no_face"] += 1
            return {"no_face": True}
        emb, cal, mv, fused, segments = extracted

        if role == "extraction":
            status, body = await self._request("POST", f"/gateways/{gid}/embeddings", json={
                **common,
                # The device's engine fused the views already: the photo is enough.
                "more_images": [],
                "fused": fused,
                "embedding": matching.encode_template(emb),
                "model_version": mv,
                "calibration": cal,
                # How its template divides between the engine's networks: what
                # the server goes by to learn the face into a template.
                "segments": segments,
            })
            out = self._after(camera_id, status, body)
            self._label_from_server(report, status, body)
            return out

        person, cosine = self.gallery.best(emb)
        floor = matching.match_floor(cal, self.match["confidence"], self.match["raw_threshold"])
        matched = person is not None and cosine >= floor
        self._label(report, matched, self.gallery.names.get(person) if matched else None,
                    matching.reported_confidence(cal, cosine) if matched else None,
                    person if matched else None)
        status, body = await self._request("POST", f"/gateways/{gid}/events", json={
            **common,
            "more_images": [],
            "fused": fused,
            "person_id": person if matched else None,
            "confidence": matching.reported_confidence(cal, cosine) if matched else 0.0,
            "cosine": round(cosine, 5),
            "model_version": mv,
        })
        out = self._after(camera_id, status, body)
        out.update({"matched": matched, "person_id": person if matched else None})
        return out

    def _label_from_server(self, report: Report, status: int, body: Any) -> None:
        """The server matched it (/faces, /embeddings): remember the answer for live view."""
        if status == 200 and isinstance(body, dict) and "matched" in body:
            self._label(report, bool(body.get("matched")), body.get("display_name"), body.get("confidence"),
                        body.get("person_id"))

    def _after(self, camera_id: str, status: int, body: Any) -> Dict[str, Any]:
        st = self.camera_stats.setdefault(camera_id, {})
        if status == 200:
            self.counters["sent"] += 1
            st["last_sent_at"] = _iso(time.time())
            st.pop("send_error", None)
            if isinstance(body, dict) and body.get("matched"):
                self.counters["matched"] += 1
            return body if isinstance(body, dict) else {}
        self.counters["failed"] += 1
        detail = body.get("error") if isinstance(body, dict) else None
        st["send_error"] = f"HTTP {status}" + (f": {detail}" if detail else "")
        return {"error": st["send_error"]}

    async def _extract(self, images_b64: List[str], weights: List[float]
                       ) -> Optional[Tuple[List[float], Any, Optional[str], Optional[Dict[str, Any]], Any]]:
        """The template of a face from its views: (embedding, calibration, engine,
        what was fused, the engine's networks). An engine that fuses views makes
        one template of them all (`images`); one that does not reads the first
        (`image`)."""
        engine = self._engine()
        if engine is None or not images_b64:
            return None
        urls = [f"data:image/jpeg;base64,{b}" for b in images_b64]
        body_out: Dict[str, Any] = {"image": urls[0], "closeup_retry": True}
        if len(urls) > 1:
            body_out.update(images=urls, weights=[round(float(w), 4) for w in weights[:len(urls)]])
        status, body = await engine("POST", "/extract", json=body_out)
        if status != 200 or not isinstance(body, dict) or not body.get("embedding"):
            return None
        fused = body.get("fused") if isinstance(body.get("fused"), dict) else None
        segments = body.get("segments") if isinstance(body.get("segments"), list) else None
        return list(body["embedding"]), body.get("calibration"), body.get("model_version"), fused, segments

    # ── thumbnails ────────────────────────────────────────────
    async def _thumbnail_loop(self) -> None:
        while True:
            await asyncio.sleep(THUMBNAIL_INTERVAL)
            try:
                await self.send_thumbnails()
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.debug("Thumbnails not sent: %s", exc)

    async def send_thumbnails(self) -> int:
        """Send each camera's last frame not sent yet; how many the server kept."""
        if time.monotonic() < self._thumbs_paused_until or not self.config.gateway_id:
            return 0
        fresh = []
        for cid in list(self.cameras):
            worker = (self.workers.get(cid) or (None,))[0]
            at, jpeg = getattr(worker, "thumbnail", None) or (0.0, None)
            if jpeg and at > self._thumbs_sent.get(cid, 0.0):
                fresh.append((cid, at, jpeg))
        stored = 0
        for i in range(0, len(fresh), THUMBNAIL_BATCH):
            batch = fresh[i:i + THUMBNAIL_BATCH]
            body = {"thumbnails": [
                {"camera_id": cid, "image": base64.b64encode(jpeg).decode("ascii"), "taken_at": _iso(at)}
                for cid, at, jpeg in batch
            ]}
            status, reply = await self._request("POST", f"/gateways/{self.config.gateway_id}/thumbnails", json=body)
            if status == 404:
                # A server from before thumbnails: ask again later, not every minute.
                self._thumbs_paused_until = time.monotonic() + THUMBNAIL_RETRY
                return stored
            if status != 200:
                return stored
            for cid, at, _jpeg in batch:
                self._thumbs_sent[cid] = at
            stored += int((reply or {}).get("stored") or 0)
        return stored

    # ── the gallery copy ──────────────────────────────────────
    async def _gallery_loop(self) -> None:
        while True:
            try:
                await self.refresh_gallery()
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.warning("Gallery sync failed: %s", exc)
            await asyncio.sleep(GALLERY_INTERVAL)

    async def refresh_gallery(self, force: bool = False) -> bool:
        """Re-read the gallery when a recognition camera needs it and it changed."""
        if not any(c.get("role") == "recognition" for c in self.cameras.values()):
            return False
        eng = self._engine_state()
        mv = eng.get("model_version")
        if eng.get("state") != "ready" or not mv:
            return False
        if self.recognition_off():
            if self.gallery.size:
                self.gallery.load([], {}, None, None)   # let the memory go
            return False
        gid = self.config.gateway_id
        status, body = await self._request("GET", f"/gateways/{gid}/gallery/version", params={"model_version": mv})
        if status != 200 or not isinstance(body, dict):
            raise RuntimeError(f"gallery version: HTTP {status}")
        version = body.get("version")
        stale = time.monotonic() - self._gallery_synced_at > GALLERY_FULL_RESYNC
        if not force and not stale and version == self.gallery.version and self.gallery.model_version == mv:
            return False
        templates: List[Tuple[str, Any, float]] = []
        names: Dict[str, str] = {}
        after: Optional[str] = None
        while True:
            params = {"model_version": mv, "limit": "500"}
            if after:
                params["after"] = after
            status, page = await self._request("GET", f"/gateways/{gid}/gallery", params=params)
            if status != 200 or not isinstance(page, dict):
                raise RuntimeError(f"gallery: HTTP {status}")
            for t in page.get("templates") or []:
                templates.append((t["person_id"], matching.decode_template(t["embedding"]),
                                  float(t.get("shift") or 0.0)))
            for p in page.get("persons") or []:
                names[p["id"]] = p.get("display_name") or ""
            after = page.get("next")
            if not after:
                break
        self.gallery.load(templates, names, version, mv)
        self._gallery_synced_at = time.monotonic()
        logger.info("Gallery copy: %d templates of %d people (%s)", self.gallery.size, len(names), mv)
        return True

    # ── defaults (real device) ────────────────────────────────
    @staticmethod
    def _default_detector_status() -> Dict[str, Any]:
        from .vision import detector_status

        return detector_status()

    def source_for(self, camera_id: str, url: str) -> Optional[Callable[[float], Any]]:
        """How the camera's stream is decoded: `open(rate)` -> a started
        capture.FfmpegSource, or None for OpenCV's own reading (a PC with no
        hardware decoder, no FFmpeg, AYONIX_EDGE_DECODER=opencv)."""
        mode = os.environ.get("AYONIX_EDGE_DECODER", "auto").strip().lower()
        if mode == "opencv":
            return None
        ffmpeg = capture.ffmpeg_path()
        if not ffmpeg:
            return None
        device = self.device
        codecs = device.hardware_codecs()
        if mode != "ffmpeg" and not codecs and not device.small:
            return None
        if self.decode_plan is None:
            self.decode_plan = capture.DecodePlan(codecs)
        plan = self.decode_plan
        major = capture.major_version((device.ffmpeg or {}).get("version"))
        ffprobe = (device.ffmpeg or {}).get("ffprobe")
        # The stream as last probed, and a hardware decoder that gave it no picture.
        known: Dict[str, Any] = {}

        def open_source(rate: float):
            # What the stream carries, at each connection (the camera's settings
            # may have changed): its codec and size decide the decoder.
            info = capture.probe(url, ffprobe, major=major) or known.get("info")
            if info is not None:
                known["info"] = info
            stream = (info.codec, info.width, info.height) if info is not None else None
            failed = known.get("failed")
            if info is None:
                # Unknown codec: software, for now; asked again at the next connection.
                plan.release(camera_id)
                ways, note = [], None
            elif failed and failed[0] == stream:
                plan.release(camera_id)
                ways, note = [], failed[1]
            else:
                ways, note = plan.claim(camera_id, info)
            if note:
                self.decode_notes[camera_id] = note
            else:
                self.decode_notes.pop(camera_id, None)

            def gave_up(why: str) -> None:
                # The hardware gave this stream no picture: software from now on,
                # for this stream, and its share of the decoder for other cameras.
                text = (f"the hardware {capture.codec_name(info.codec)} decoder gave this camera no picture "
                        f"({why[:120]}): it decodes in software")
                known["failed"] = (stream, text)
                plan.release(camera_id)
                self.decode_notes[camera_id] = text

            # Software decoding: two threads a stream while the cores go round.
            threads = max(1, min(capture.SOFTWARE_THREADS, int(device.cores) // max(1, len(self.cameras))))
            src = capture.FfmpegSource(url, ffmpeg, rate, ways, info, threads=threads, major=major,
                                       on_software=gave_up if ways else None)
            src.start()
            return src

        return open_source

    def _default_worker(self, camera_id: str, url: str, fps: float, label: str):  # pragma: no cover - device
        from .vision import YuNet, crop_face, detect_side, detector_source, encode_preview, face_metrics, person_look
        from .worker import CameraWorker

        device = self.device
        side = detect_side(device.small)

        def detector():
            # The container's bytes (decrypted in memory) when present, else a
            # plaintext model path.
            source = detector_source()
            if source is None:
                raise RuntimeError("face detector model not found (yunet.onnx or models.AyonixMLW)")
            return YuNet(source, max_side=side)

        source = self.source_for(camera_id, url)
        # A small board's live view: 15 frames a second (each is converted and
        # encoded on its processor), unless AYONIX_EDGE_PREVIEW_FPS says.
        preview_fps = 15.0 if device.small and not os.environ.get("AYONIX_EDGE_PREVIEW_FPS") else None
        return CameraWorker(camera_id, url, on_report=self.enqueue, detector_factory=detector,
                            crop=crop_face, fps=fps, label=label,
                            encode=encode_preview, label_for=self.label_for, measure=face_metrics,
                            look=person_look, relinked=self.relinked,
                            source=source, preview_fps=preview_fps,
                            gate=capture.MotionGate() if source is not None else None)
