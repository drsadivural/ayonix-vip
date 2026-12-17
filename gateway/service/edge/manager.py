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
    A role this device cannot do as configured (no local engine, an engine
    other than the server's, no gallery yet) falls back to the one below it,
    and says so in its stats: a camera keeps being recognised either way.
  * The gallery copy (recognition): re-read when its version changes, and
    hourly regardless.
  * The heartbeat carries `capabilities()` and `stats()`.
  * Live view (relay/control_ws.py): `preview_source(camera_id)` gives the
    camera's frames as its worker reads them, with the faces it follows and
    who each was recognised as (`label_for`, from the answers above).

The device's own engine is an Ayonix FRS engine (inference-server) at
`config.engine_url`: on Windows, the one deploy/windows/engine.ps1 installs.
"""
from __future__ import annotations

import asyncio
import base64
import logging
import platform
import socket
import time
from datetime import datetime, timezone
from typing import Any, Callable, Dict, List, Optional, Tuple

from . import matching
from .streams import resolve_stream_url
from .tracking import Report

logger = logging.getLogger("ayonix.edge")

CONFIG_INTERVAL = 15.0
ENGINE_INTERVAL = 30.0
GALLERY_INTERVAL = 60.0
GALLERY_FULL_RESYNC = 3600.0
QUEUE_MAX = 200
SENDERS = 4
DEFAULT_FPS = 5.0
# How long a face's result is kept for live view: longer than a track lasts.
LABEL_TTL = 300.0
# What a camera's stream address is made from (GET /config).
_STREAM_FIELDS = ("stream_url", "rtsp_url", "ip", "port", "xaddr", "vendor", "channel_number", "username", "password")


def _iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, tz=timezone.utc).isoformat()


class EdgeManager:
    def __init__(
        self,
        config,
        request: Callable[..., Any],
        engine_request: Optional[Callable[..., Any]] = None,
        worker_factory: Optional[Callable[..., Any]] = None,
        detector_status: Optional[Callable[[], Dict[str, Any]]] = None,
    ):
        """`request(method, path, json=None, params=None)` -> (status, body)
        reaches the server's gateway-api with this device's token;
        `engine_request(method, path, json=None)` -> (status, body) the
        device's own engine, or None when it has none."""
        self.config = config
        self._request = request
        self._engine_request = engine_request
        self._worker_factory = worker_factory or self._default_worker
        self._detector_status = detector_status or self._default_detector_status
        self._tasks: List[asyncio.Task] = []
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self._queue: Optional[asyncio.Queue] = None
        self.cameras: Dict[str, Dict[str, Any]] = {}
        self.workers: Dict[str, Tuple[Any, Tuple]] = {}
        self.server_engine: Dict[str, Any] = {}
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
        logger.info("Edge processing started")

    def stop(self) -> None:
        for t in self._tasks:
            t.cancel()
        self._tasks = []
        for worker, _sig in list(self.workers.values()):
            worker.stop()
        self.workers = {}
        self.cameras = {}

    # ── what the heartbeat reports ────────────────────────────
    def capabilities(self) -> Dict[str, Any]:
        det = self._detector_status()
        engine_ok = self.local_engine.get("state") == "ready"
        roles = ["detection"] if det.get("ok") else []
        if det.get("ok") and engine_ok:
            roles += ["extraction", "recognition"]
        return {
            "agent": "ayonix-edge",
            "roles": roles,
            "detector": det,
            "engine": {k: self.local_engine.get(k) for k in ("state", "name", "model_version", "dim", "detail")},
            "host": {"hostname": socket.gethostname(), "platform": platform.system(), "machine": platform.machine()},
        }

    def stats(self) -> Dict[str, Any]:
        cams: Dict[str, Any] = {}
        for cid, cam in self.cameras.items():
            w = self.workers.get(cid)
            s = dict(w[0].stats) if w else {"state": "waiting"}
            s.update(self.camera_stats.get(cid, {}))
            s["role"] = cam.get("role")
            cams[cid] = s
        return {
            "cameras": cams,
            "queue": self._queue.qsize() if self._queue else 0,
            "gallery": {"size": self.gallery.size, "model_version": self.gallery.model_version, "version": self.gallery.version},
            "counters": dict(self.counters),
            "config_error": self.last_config_error,
            "at": _iso(time.time()),
        }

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
            url = await resolve_stream_url(cam)
            if not url:
                self.camera_stats[cid] = {"state": "error", "last_error": "no stream address: add the camera's RTSP address or its credentials"}
                continue
            self.camera_stats.pop(cid, None)
            worker = self._worker_factory(cid, url, sig[1], cam.get("name") or cid)
            self.workers[cid] = (worker, sig)
            worker.start()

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

    async def refresh_engine(self) -> None:
        if not self._engine_request or not getattr(self.config, "engine_url", None):
            self.local_engine = {"state": "none"}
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

    def effective_role(self, role: str) -> Tuple[str, Optional[str]]:
        """The role this camera can have here now, and why it is lower if it is."""
        if role == "detection":
            return "detection", None
        if self.local_engine.get("state") != "ready":
            return "detection", "this device has no engine running; its faces go to the server instead"
        mine, theirs = self.local_engine.get("model_version"), self.server_engine.get("model_version")
        if theirs and mine != theirs:
            return "detection", f"this device's engine ({mine}) is not the server's ({theirs})"
        if role == "recognition":
            if self.gallery.size == 0 or self.gallery.model_version != mine:
                return "extraction", "the gallery copy is not loaded yet"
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
        image = base64.b64encode(crop.get("jpeg", b"")).decode("ascii")
        common = {
            "camera_id": camera_id,
            "track_id": report.track_id,
            "captured_at": _iso(captured_at),
            "landmarks": crop.get("landmarks"),
            "bbox": crop.get("bbox"),
            "score": round(float(report.det.score), 4) if report.det else None,
            "quality": round(float(report.quality), 4),
            "image": image,
        }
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

        extracted = await self._extract(image)
        if extracted is None:
            self.counters["no_face"] += 1
            return {"no_face": True}
        emb, cal, mv = extracted

        if role == "extraction":
            status, body = await self._request("POST", f"/gateways/{gid}/embeddings", json={
                **common,
                "embedding": matching.encode_template(emb),
                "model_version": mv,
                "calibration": cal,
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

    async def _extract(self, image_b64: str) -> Optional[Tuple[List[float], Any, Optional[str]]]:
        if not self._engine_request:
            return None
        status, body = await self._engine_request("POST", "/extract", json={
            "image": f"data:image/jpeg;base64,{image_b64}",
            "closeup_retry": True,
        })
        if status != 200 or not isinstance(body, dict) or not body.get("embedding"):
            return None
        return list(body["embedding"]), body.get("calibration"), body.get("model_version")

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
        mv = self.local_engine.get("model_version")
        if self.local_engine.get("state") != "ready" or not mv:
            return False
        gid = self.config.gateway_id
        status, body = await self._request("GET", f"/gateways/{gid}/gallery/version", params={"model_version": mv})
        if status != 200 or not isinstance(body, dict):
            raise RuntimeError(f"gallery version: HTTP {status}")
        version = body.get("version")
        stale = time.monotonic() - self._gallery_synced_at > GALLERY_FULL_RESYNC
        if not force and not stale and version == self.gallery.version and self.gallery.model_version == mv:
            return False
        templates: List[Tuple[str, Any]] = []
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
                templates.append((t["person_id"], matching.decode_template(t["embedding"])))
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

    def _default_worker(self, camera_id: str, url: str, fps: float, label: str):  # pragma: no cover - device
        from .vision import YuNet, crop_face, encode_preview, find_model
        from .worker import CameraWorker

        def detector():
            model = find_model()
            if not model:
                raise RuntimeError("face detector model not found (yunet.onnx)")
            return YuNet(model)

        return CameraWorker(camera_id, url, on_report=self.enqueue, detector_factory=detector,
                            crop=crop_face, fps=fps, label=label,
                            encode=encode_preview, label_for=self.label_for)
