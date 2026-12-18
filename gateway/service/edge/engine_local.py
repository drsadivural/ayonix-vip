"""
The device's built-in face engine (arcface.py), behind the same interface as
the engine client (engine_client.py): `await engine(method, path, json)` ->
(status, body), answering GET /health and POST /extract the way an Ayonix FRS
engine (inference-server) does. It is what a device uses when it has no
engine of its own set (`ayonix-gateway engine --url`): every AI box can make
face templates, and so run the feature extraction and face recognition modes.

Its two model files come from this device's server, never the internet: GET
/config offers them (`device_engine`: which engine, which files, where), and
each is downloaded from <server><path><file> and checked against the SHA-256
the server publishes beside it (<file>.sha256), as the agent and its face
detector are when they are installed. They are fetched only when a camera on
this device needs them, kept in the agent's own folder, and loaded once.
"""
from __future__ import annotations

import asyncio
import base64
import binascii
import hashlib
import logging
import os
import time
from pathlib import Path
from typing import Any, Awaitable, Callable, Dict, List, Optional, Tuple
from urllib.parse import urlsplit

from . import arcface

logger = logging.getLogger("ayonix.edge.engine")

# How often a ready engine asks whether the server has new model files.
RECHECK_SECONDS = 3600.0
CHUNK = 1 << 20

Fetch = Callable[..., Awaitable[Tuple[int, Optional[bytes]]]]


def server_origin(cloud_api_base: Optional[str]) -> Optional[str]:
    """"https://host:9443/functions/v1/gateway-api" -> "https://host:9443"."""
    if not cloud_api_base:
        return None
    parts = urlsplit(str(cloud_api_base))
    if parts.scheme not in ("http", "https") or not parts.netloc:
        return None
    return f"{parts.scheme}://{parts.netloc}"


def default_models_dir() -> Path:
    home = os.environ.get("AYONIX_GATEWAY_HOME", "").strip()
    base = Path(home) if home else Path.home() / ".ayonix-gateway"
    return base / "models" / "arcface"


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(CHUNK), b""):
            h.update(block)
    return h.hexdigest()


def _valid_offer(offer: Any) -> Optional[Dict[str, Any]]:
    """The server's offer, if it is one this engine can take."""
    if not isinstance(offer, dict):
        return None
    if offer.get("model_version") != arcface.MODEL_VERSION:
        return None
    path = offer.get("path")
    files = offer.get("files")
    if not isinstance(path, str) or not path.startswith("/") or ".." in path:
        return None
    if not isinstance(files, list) or set(files) != set(arcface.MODEL_FILES):
        return None
    return {"model_version": arcface.MODEL_VERSION, "path": path if path.endswith("/") else path + "/",
            "files": list(arcface.MODEL_FILES)}


class LocalEngine:
    """The built-in ArcFace engine and its model files.

    `state` is what the heartbeat reports, as for a separate engine:
      none         the server offers no model files for it
      available    offered; fetched when a camera needs it
      downloading  being fetched (`progress`, 0-100)
      loading      fetched and checked; being loaded
      ready        making templates
      error        `detail` says why; tried again later
    """

    name = "arcface"

    def __init__(self, config, models_dir: Optional[Path] = None, fetch: Optional[Fetch] = None,
                 backend: Optional[str] = None):
        self.config = config
        self.models_dir = Path(models_dir) if models_dir else default_models_dir()
        self._fetch = fetch or self._http_fetch
        self.backend = backend or os.environ.get("AYONIX_EDGE_ENGINE_BACKEND", "auto")
        self.offer: Optional[Dict[str, Any]] = None
        self.engine: Optional[arcface.ArcFace] = None
        self.status: Dict[str, Any] = {"state": "none"}
        self._lock = asyncio.Lock()
        self._task: Optional[asyncio.Task] = None
        self._checked_at = 0.0
        self._retry_at = 0.0

    # ── what the server offers ───────────────────────────────
    def set_offer(self, offer: Any) -> None:
        valid = _valid_offer(offer)
        if valid != self.offer:
            self.offer = valid
            if valid is None and self.engine is None:
                self.status = {"state": "none"}
        if self.offer and self.status.get("state") == "none":
            self.status = {"state": "available"}

    def describe(self) -> Dict[str, Any]:
        """For the heartbeat: as an engine's /health would say it."""
        out = {"name": self.name, "model_version": arcface.MODEL_VERSION, "dim": arcface.DIM, "builtin": True}
        out.update(self.status)
        if self.engine is not None:
            out["backend"] = self.engine.backend
        return out

    # ── getting it ready ─────────────────────────────────────
    def ensure(self) -> None:
        """Start getting the engine ready, in the background, unless it is (or is on its way)."""
        if self.offer is None:
            return
        if self._task is not None and not self._task.done():
            return
        now = time.monotonic()
        state = self.status.get("state")
        if state == "ready" and now - self._checked_at < RECHECK_SECONDS:
            return
        if state == "error" and now < self._retry_at:
            return
        self._task = asyncio.create_task(self.prepare(), name="edge-engine-prepare")

    async def prepare(self) -> bool:
        """Fetch what is missing or changed, check it, load it. True when ready."""
        async with self._lock:
            offer = self.offer
            if offer is None:
                return False
            try:
                changed = await self._sync_files(offer)
                if changed or self.engine is None:
                    self.status = {"state": "loading"}
                    engine = await asyncio.to_thread(arcface.ArcFace, str(self.models_dir), self.backend)
                    # One template from a blank picture: the networks run here.
                    import numpy as np

                    await asyncio.to_thread(engine.detect, np.zeros((160, 160, 3), dtype=np.uint8))
                    self.engine = engine
                    logger.info("Face engine ready: ArcFace on %s (loaded in %.1fs)", engine.backend, engine.load_seconds)
                self.status = {"state": "ready"}
                self._checked_at = time.monotonic()
                return True
            except Exception as exc:  # the server restarting, a full disk, a broken file
                detail = str(exc) or exc.__class__.__name__
                logger.warning("Face engine not ready: %s", detail)
                if self.engine is not None:
                    # Still working with what it has; try the update again later.
                    self.status = {"state": "ready", "detail": f"update failed: {detail}"}
                    self._checked_at = time.monotonic()
                else:
                    self.status = {"state": "error", "detail": detail}
                self._retry_at = time.monotonic() + 60.0
                return self.engine is not None

    async def _sync_files(self, offer: Dict[str, Any]) -> bool:
        """Every file present and matching the server's checksum. True if one was fetched."""
        self.models_dir.mkdir(parents=True, exist_ok=True)
        wanted: Dict[str, str] = {}
        for name in offer["files"]:
            status, body = await self._fetch(f"{offer['path']}{name}.sha256")
            digest = (body or b"").decode("ascii", "replace").strip().split()[:1]
            if status != 200 or not digest or len(digest[0]) != 64:
                raise RuntimeError(f"the server did not give the checksum of {name} (HTTP {status})")
            wanted[name] = digest[0].lower()
        changed = False
        total = len(wanted)
        for i, (name, digest) in enumerate(wanted.items()):
            path = self.models_dir / name
            note = self.models_dir / f"{name}.sha256"
            have = (note.read_text().strip() if note.is_file() else None) if path.is_file() else None
            # The file itself is read through once per start; later checks
            # (hourly) compare the server's checksum with the one noted.
            if have == digest and (self.engine is not None or await asyncio.to_thread(_sha256_file, path) == digest):
                continue
            await self._download(offer, name, digest, i, total)
            note.write_text(digest + "\n")
            changed = True
        return changed

    async def _download(self, offer: Dict[str, Any], name: str, digest: str, index: int, total: int) -> None:
        part = self.models_dir / f"{name}.part"
        self.status = {"state": "downloading", "progress": round(100.0 * index / total), "detail": f"fetching {name}"}

        def progress(done: int, size: Optional[int]) -> None:
            frac = (done / size) if size else 0.0
            self.status = {"state": "downloading", "progress": round(100.0 * (index + min(frac, 1.0)) / total),
                           "detail": f"fetching {name}"}

        try:
            status, _ = await self._fetch(f"{offer['path']}{name}", dest=part, progress=progress)
            if status != 200:
                raise RuntimeError(f"the server did not give {name} (HTTP {status})")
            got = await asyncio.to_thread(_sha256_file, part)
            if got != digest:
                raise RuntimeError(f"{name} did not download intact")
            os.replace(part, self.models_dir / name)
        finally:
            if part.exists():
                part.unlink()

    async def _http_fetch(self, path: str, dest: Optional[Path] = None,
                          progress: Optional[Callable[[int, Optional[int]], None]] = None) -> Tuple[int, Optional[bytes]]:
        import httpx

        origin = server_origin(getattr(self.config, "cloud_api_base", None))
        if not origin:
            return 0, None
        verify = self.config.http_verify() if hasattr(self.config, "http_verify") else True
        async with httpx.AsyncClient(timeout=httpx.Timeout(60.0, connect=15.0), verify=verify) as client:
            if dest is None:
                resp = await client.get(f"{origin}{path}")
                return resp.status_code, resp.content if resp.status_code == 200 else None
            async with client.stream("GET", f"{origin}{path}") as resp:
                if resp.status_code != 200:
                    return resp.status_code, None
                size = int(resp.headers.get("content-length") or 0) or None
                done = 0
                with open(dest, "wb") as f:
                    async for chunk in resp.aiter_bytes(CHUNK):
                        f.write(chunk)
                        done += len(chunk)
                        if progress:
                            progress(done, size)
                return 200, None

    # ── the engine's two routes ──────────────────────────────
    async def __call__(self, method: str, path: str, json: Optional[Dict[str, Any]] = None) -> Tuple[int, Any]:
        if path == "/health" and method == "GET":
            state = self.status.get("state")
            return 200, {"status": "ok", "recognition": {
                "engine": self.name, "id": arcface.MODEL_VERSION, "dim": arcface.DIM,
                "state": "ready" if state == "ready" else state, "detail": self.status.get("detail"),
            }}
        if path == "/extract" and method == "POST":
            return await self.extract(json or {})
        return 404, None

    async def extract(self, body: Dict[str, Any]) -> Tuple[int, Any]:
        engine = self.engine
        if engine is None or self.status.get("state") != "ready":
            return 503, {"detail": "the face engine is not ready"}
        image = body.get("image")
        if not isinstance(image, str) or not image:
            return 400, {"detail": "image required"}
        b64 = image.split(",", 1)[1] if "," in image else image
        try:
            data = base64.b64decode(b64, validate=False)
        except (binascii.Error, ValueError):
            return 400, {"detail": "the image is not valid base64"}
        import cv2
        import numpy as np

        img = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR) if data else None
        if img is None:
            return 400, {"detail": "the image could not be read"}
        face = await asyncio.to_thread(engine.embed, img, bool(body.get("closeup_retry")))
        meta = {"model_version": arcface.MODEL_VERSION, "calibration": None}
        if face is None:
            return 200, {"embedding": None, "no_face": True, **meta}
        emb: List[float] = [float(v) for v in face["embedding"]]
        return 200, {"embedding": emb, "no_face": False, "confidence": face["confidence"], "bbox": face["bbox"],
                     "landmarks": face["landmarks"], "dim": len(emb), **meta}
