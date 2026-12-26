"""
Ayonix Inference Server — FastAPI application.
Provides face detection, recognition, and embedding extraction endpoints.

Supports both online (HuggingFace) and offline (local ONNX) modes.
"""
import asyncio
import logging
import os
import threading
import time
import json
import hashlib
from collections import OrderedDict
from contextlib import asynccontextmanager
from typing import Optional, Any

import httpx
import numpy as np
from fastapi import Body, FastAPI, File, Form, UploadFile, HTTPException, WebSocket, WebSocketDisconnect, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse, JSONResponse, FileResponse
from pydantic import BaseModel
from starlette.exceptions import HTTPException as StarletteHTTPException

from . import ayonix_engine, enrollment_files, fusion, reembed
from .face_boxes import asked_faces, clamp as clamp_box, parse_box, same_face
from .ayonix_engine import EngineUnavailable
from .auth import ApiKeyMiddleware
from . import licence
from .config import settings
from .face_engine import (
    add_closeup_margin,
    detect_faces,
    detect_faces_offline,
    detect_with_closeup_retry,
    image_from_bytes,
    image_from_base64,
    get_face_app,
    get_last_inference_debug,
    preload_offline_models,
    ImageDecodeError,
)

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

# ── Offline components (lazy-loaded) ──
_offline_db = None
_pipeline_task = None
_alert_dispatcher_task = None


def _get_offline_db():
    global _offline_db
    if _offline_db is None:
        from .offline_db import OfflineDB
        _offline_db = OfflineDB(settings.db_path)
    return _offline_db


def _detect(image, max_faces=20, threshold=None, prefer_box=None):
    """
    Unified detection — routes to offline or online engine. With
    `prefer_box` (where the caller's face is), only that face is read (see
    face_boxes): not a stronger one in the margin beside it.
    """
    thresh = threshold or settings.detection_threshold
    # The Ayonix engine always runs from local files, whatever OFFLINE_MODE
    # says, so it always takes the local pipeline.
    if settings.offline_mode or ayonix_engine.selected() == "ayonix":
        return detect_faces_offline(image, settings.models_dir, settings.gpu_enabled, max_faces, thresh,
                                    prefer_box=prefer_box)
    if prefer_box is None:
        return detect_faces(image, max_faces, thresh)
    faces = detect_faces(image, 20, thresh)
    return [faces[i] for i in asked_faces(prefer_box, [f["bbox"] for f in faces])][:max_faces]


async def _detect_async(image, max_faces=20, threshold=None):
    """
    _detect on a worker thread.

    The routes are `async def`, and calling the recogniser inline blocked the
    event loop for the whole inference — every health check, MJPEG frame and
    websocket message waited behind it. At ~100 ms per face that went
    unnoticed; the Ayonix engine takes ~1 s per face on CPU.
    """
    return await asyncio.to_thread(_detect, image, max_faces, threshold)


def _detect_enrolment_photo(image, prefer_box=None):
    """
    The main face of an enrolment photo. A close-up whose face runs off the
    photo's edges is looked at again with a margin (detect_with_closeup_retry).
    With `prefer_box`, the face there rather than the main one.
    """
    if prefer_box is None:
        return detect_with_closeup_retry(lambda im: _detect(im, max_faces=1), image)
    return detect_with_closeup_retry(lambda im, box: _detect(im, max_faces=1, prefer_box=box), image, prefer_box)


async def _detect_one_async(image, closeup_retry: bool = False, prefer_box=None):
    """
    The main face, on a worker thread; with the close-up retry if asked. With
    `prefer_box` (where the caller's face is in the image), that face, or none.
    """
    if closeup_retry:
        return await asyncio.to_thread(_detect_enrolment_photo, image, prefer_box)
    if prefer_box is None:
        return await _detect_async(image, max_faces=1)
    return await asyncio.to_thread(_detect, image, 1, None, prefer_box)


async def _detect_asked_async(image, closeup_retry: bool, face_box) -> list:
    """
    The face the caller asked about (`face_box`: x1 y1 x2 y2 in the image's
    pixels, or nothing for the main face). A box that is not one asks for the
    main face, as before the box was sent.
    """
    prefer = parse_box(face_box)
    if prefer is None:
        return await _detect_one_async(image, closeup_retry)
    return await _detect_one_async(image, closeup_retry, prefer_box=prefer)


def _model_version() -> str:
    """The template version the active engine writes."""
    return ayonix_engine.ENGINE_ID if ayonix_engine.selected() == "ayonix" else "arcface-v1.0"


def _engine_meta(embedding: Optional[list] = None) -> dict:
    """
    Which engine produced an embedding, plus — for Ayonix — the parameters
    that turn any raw cosine against it into the calibrated confidence. A
    matcher that only has cosines (the hosted Postgres identify_face) can use
    them to report the same confidence this server's own matcher does.
    """
    meta: dict = {"model_version": _model_version()}
    if embedding:
        meta["dim"] = len(embedding)
        eng = ayonix_engine.active()
        if eng is not None:
            meta["calibration"] = eng.calibration(embedding)
            segs = eng.segments()
            if segs:
                # How a template divides between the engine's networks: what
                # fusing templates (views, learned captures) goes by.
                meta["segments"] = [[size, weight] for size, weight in segs]
            q = eng.quality([embedding])
            if q is not None:
                # How usable the face is (the engine's frame-quality model).
                meta["quality"] = round(float(q[0]), 4)
            occ = eng.occlusion(embedding)
            if occ is not None:
                # How occluded the face looks (a mask, a visor or cap cutting
                # across the eyes): an occluded face is also matched against
                # masked and visor-cut versions of enrolment photos, at the
                # stricter `calibration.occ` gates (see /variants).
                meta["occlusion"] = occ
    return meta


def _warm_arcface() -> None:
    """Load the ArcFace models in the background (see lifespan). A failure is
    logged and the first request that needs them reports it."""
    t0 = time.time()
    try:
        preload_offline_models(settings.models_dir, settings.gpu_enabled)
        logger.info("[Engine] ArcFace models loaded in %.1fs", time.time() - t0)
    except Exception as e:
        logger.error("[Engine] ArcFace models did not load from %s: %s", settings.models_dir, e)


def _register_engine_scorer(db) -> None:
    """
    Score Ayonix templates with the engine's calibrated confidence.

    Registered at startup, before any request can arrive, and resolved per
    call: there is no window in which a calibrated threshold meets raw
    cosines, and a request that lands while the engine is still starting
    waits for it rather than being scored the wrong way.
    """
    db.set_scorer(
        ayonix_engine.DIM,
        lambda q, G: ayonix_engine.active().score(q, G),
        lambda q, G: ayonix_engine.active().score_1to1(q, G),
        gate=lambda q: ayonix_engine.active().gate(q),
    )


def _reembed_when_ready() -> None:
    try:
        if ayonix_engine.active(wait=600) is None:
            return
    except EngineUnavailable as e:
        logger.error(f"[Reembed] not started: {e}")
        return

    def embed(bgr):
        faces = _detect_enrolment_photo(bgr)
        return faces[0]["embedding"] if faces and faces[0].get("embedding") else None

    reembed.run(_get_offline_db(), embed, ayonix_engine.ENGINE_ID)


def _embedding_stats(embedding: Optional[list]) -> dict:
    """Small diagnostics block for validating FR output without logging vectors."""
    if not embedding:
        return {"length": 0, "norm": 0.0, "nanCount": 0, "allZero": True, "valid": False}
    arr = np.array(embedding, dtype=np.float32)
    nan_count = int(np.isnan(arr).sum())
    finite = arr[np.isfinite(arr)]
    norm = float(np.linalg.norm(finite)) if finite.size else 0.0
    all_zero = bool(finite.size == 0 or np.allclose(finite, 0.0))
    return {
        "length": int(arr.size),
        "norm": round(norm, 6),
        "nanCount": nan_count,
        "allZero": all_zero,
        "valid": bool(arr.size >= 64 and nan_count == 0 and not all_zero and norm > 0),
    }


def _normalize_bbox_for_debug(face: dict, frame_w: int, frame_h: int) -> dict:
    bbox = face.get("bbox") or []
    if len(bbox) < 4 or frame_w <= 0 or frame_h <= 0:
        return {}
    x1, y1, x2, y2 = [float(v) for v in bbox[:4]]
    return {
        "x": round(x1 / frame_w, 6),
        "y": round(y1 / frame_h, 6),
        "w": round((x2 - x1) / frame_w, 6),
        "h": round((y2 - y1) / frame_h, 6),
        "px": [round(x1, 1), round(y1, 1), round(x2, 1), round(y2, 1)],
    }


def _face_area(face: dict) -> float:
    bbox = face.get("bbox") or []
    if len(bbox) < 4:
        return 0.0
    x1, y1, x2, y2 = [float(v) for v in bbox[:4]]
    return max(0.0, x2 - x1) * max(0.0, y2 - y1)


def _face_box_match_score(face: dict, box: Optional[dict[str, Any]], frame_w: int, frame_h: int) -> float:
    """Score backend detections against the browser-selected normalized bbox."""
    bbox = face.get("bbox") or []
    if len(bbox) < 4 or not box or frame_w <= 0 or frame_h <= 0:
        return _face_area(face)
    try:
        rx1 = float(box.get("x") or 0.0) * frame_w
        ry1 = float(box.get("y") or 0.0) * frame_h
        rx2 = rx1 + float(box.get("w") or 0.0) * frame_w
        ry2 = ry1 + float(box.get("h") or 0.0) * frame_h
        fx1, fy1, fx2, fy2 = [float(v) for v in bbox[:4]]
        inter_w = max(0.0, min(fx2, rx2) - max(fx1, rx1))
        inter_h = max(0.0, min(fy2, ry2) - max(fy1, ry1))
        inter = inter_w * inter_h
        f_area = max(0.0, fx2 - fx1) * max(0.0, fy2 - fy1)
        r_area = max(0.0, rx2 - rx1) * max(0.0, ry2 - ry1)
        union = f_area + r_area - inter
        iou = inter / union if union > 0 else 0.0
        fc_x, fc_y = (fx1 + fx2) / 2.0, (fy1 + fy2) / 2.0
        rc_x, rc_y = (rx1 + rx2) / 2.0, (ry1 + ry2) / 2.0
        diag = max(1.0, (frame_w * frame_w + frame_h * frame_h) ** 0.5)
        center_score = max(0.0, 1.0 - (((fc_x - rc_x) ** 2 + (fc_y - rc_y) ** 2) ** 0.5 / diag))
        return iou * 1000.0 + center_score
    except Exception:
        return _face_area(face)


def _asked_frame_box(box: Optional[dict[str, Any]], frame_w: int, frame_h: int):
    """The browser's normalised face box ({x, y, w, h}) in the frame's pixels
    (x1, y1, x2, y2, cut to the frame), or None when it sent none."""
    if not box or frame_w <= 0 or frame_h <= 0 or not all(k in box for k in ("x", "y", "w", "h")):
        return None
    try:
        x, y = float(box.get("x") or 0.0) * frame_w, float(box.get("y") or 0.0) * frame_h
        w, h = float(box.get("w") or 0.0) * frame_w, float(box.get("h") or 0.0) * frame_h
    except (TypeError, ValueError):
        return None
    if w <= 0 or h <= 0:
        return None
    return clamp_box((x, y, x + w, y + h), frame_w, frame_h)


def _face_box_iou(face: dict, box: Optional[dict[str, Any]], frame_w: int, frame_h: int) -> float:
    bbox = face.get("bbox") or []
    if len(bbox) < 4 or not box or frame_w <= 0 or frame_h <= 0:
        return 0.0
    try:
        rx1 = float(box.get("x") or 0.0) * frame_w
        ry1 = float(box.get("y") or 0.0) * frame_h
        rx2 = rx1 + float(box.get("w") or 0.0) * frame_w
        ry2 = ry1 + float(box.get("h") or 0.0) * frame_h
        fx1, fy1, fx2, fy2 = [float(v) for v in bbox[:4]]
        inter_w = max(0.0, min(fx2, rx2) - max(fx1, rx1))
        inter_h = max(0.0, min(fy2, ry2) - max(fy1, ry1))
        inter = inter_w * inter_h
        f_area = max(0.0, fx2 - fx1) * max(0.0, fy2 - fy1)
        r_area = max(0.0, rx2 - rx1) * max(0.0, ry2 - ry1)
        union = f_area + r_area - inter
        return inter / union if union > 0 else 0.0
    except Exception:
        return 0.0


# ── App lifecycle ──

@asynccontextmanager
async def lifespan(app: FastAPI):
    global _pipeline_task
    logger.info(f"Ayonix Inference Server starting (offline_mode={settings.offline_mode})")

    # Bring the recogniser up first and in the background: the Ayonix engine
    # takes several seconds to load, and requests that arrive meanwhile wait
    # for it instead of failing or being answered by the wrong engine.
    engine_choice = ayonix_engine.start(settings)
    if engine_choice == "arcface" and settings.offline_mode:
        # The ArcFace models load on first use, which would make the first
        # face a camera shows wait for them. Load them now instead.
        threading.Thread(target=_warm_arcface, name="arcface-warmup", daemon=True).start()

    if settings.offline_mode:
        db = _get_offline_db()
        if engine_choice == "ayonix":
            _register_engine_scorer(db)
            if settings.ayonix_reembed_on_start:
                threading.Thread(target=_reembed_when_ready, name="reembed-wait", daemon=True).start()
        from .rtsp_stream import stream_manager
        from .offline_pipeline import run_pipeline
        from . import alerting

        # Auto-start streams for all ENABLED persisted cameras
        cameras = db.list_cameras("default")
        for cam in cameras:
            if cam.get("enabled") is not None and not cam.get("enabled"):
                logger.info(f"[Startup] Skipping disabled camera {cam['id']}")
                continue
            rtsp_url = cam.get("rtsp_url", "")
            if rtsp_url:
                from html import unescape
                rtsp_url = unescape(rtsp_url)
                fps = cam.get("fps") or 10
                stream_manager.start_stream(cam["id"], rtsp_url, fps)
                db.update_camera_status(cam["id"], "ONLINE")
                logger.info(f"[Startup] Auto-started stream for camera {cam['id']}")

        # Start pipeline
        global _alert_dispatcher_task
        _pipeline_task = asyncio.create_task(run_pipeline(db))
        _alert_dispatcher_task = asyncio.create_task(alerting.dispatcher_loop(db))
        logger.info("[Offline] Recognition pipeline started")
        logger.info("[Offline] Alert dispatcher started")

    yield

    if _pipeline_task:
        _pipeline_task.cancel()
    if _alert_dispatcher_task:
        _alert_dispatcher_task.cancel()
    if settings.offline_mode:
        from .rtsp_stream import stream_manager
        stream_manager.stop_all()
    ayonix_engine.stop()
    logger.info("Inference server stopped")


app = FastAPI(
    title="Ayonix Inference Server",
    version="1.1.0",
    description="Face detection + recognition API (online/offline)",
    lifespan=lifespan,
)
# The offline UI is served by nginx, which proxies /api/ and /ws/ to this
# service, so every browser request is same-origin and needs no CORS grant at
# all. A wildcard here previously let any page the operator visited read the
# biometric gallery off this server. Set AYONIX_ALLOWED_ORIGINS (comma
# separated) if a genuinely separate origin has to reach it.
_allowed_origins = [
    origin.strip()
    for origin in os.environ.get("AYONIX_ALLOWED_ORIGINS", "").split(",")
    if origin.strip()
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=_allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# A customer build (app/edition.py) works only with a licence for this machine
# (app/licence.py): inside the API key's check, so an unauthenticated caller
# learns nothing of the licence.
app.add_middleware(licence.LicenceMiddleware)

# Added last so it wraps CORS: an unauthenticated caller is refused before any
# handler runs. Covers WebSockets as well as HTTP — see app/auth.py.
app.add_middleware(ApiKeyMiddleware)


@app.exception_handler(ImageDecodeError)
async def _image_decode_error(request: Request, exc: ImageDecodeError):
    # The caller sent something that is not an image: a 400 that says so,
    # not a 500 that reads as the engine failing.
    return JSONResponse(status_code=400, content={"detail": str(exc)})


@app.exception_handler(EngineUnavailable)
async def _engine_unavailable(_request: Request, exc: EngineUnavailable):
    # The engine was selected but is not running. Say why, as a 503 the caller
    # can retry, rather than a 500 or an empty "no face" that looks like a miss.
    return JSONResponse(status_code=503, content={"detail": str(exc), "recognition": ayonix_engine.status()})


async def request_logging_middleware(request: Request, call_next):
    start = time.perf_counter()
    body_keys = []
    try:
        if request.method in {"POST", "PUT", "PATCH"}:
            raw = await request.body()
            if raw:
                payload = json.loads(raw.decode("utf-8"))
                if isinstance(payload, dict):
                    body_keys = [
                        k for k in payload.keys()
                        if k.lower() not in {"password", "onvif_password"}
                    ]
            request._body = raw
    except Exception:
        body_keys = []

    response = await call_next(request)
    duration_ms = round((time.perf_counter() - start) * 1000, 1)
    logger.info(
        "[REQ] %s %s -> %s (%sms) body_keys=%s",
        request.method,
        request.url.path,
        response.status_code,
        duration_ms,
        body_keys,
    )
    return response


@app.exception_handler(StarletteHTTPException)
async def http_exception_handler(request: Request, exc: StarletteHTTPException):
    if exc.status_code == 404 and str(exc.detail).lower() in {"not found", "not_found"}:
        return JSONResponse(
            status_code=404,
            content={
                "error": "ROUTE_NOT_FOUND",
                "path": request.url.path,
                "method": request.method,
            },
        )
    return JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})


# ── Health ───────────────────────────────────────────────
@app.get("/health")
async def health():
    info = {
        "status": "ok",
        "offline_mode": settings.offline_mode,
        "gpu": settings.gpu_enabled,
        "det_threshold": settings.detection_threshold,
        "rec_threshold": settings.recognition_threshold,
        "recognition": ayonix_engine.status(),
    }
    if info["recognition"]["state"] == "failed":
        info["status"] = "error"
        info["detail"] = info["recognition"].get("error")
    if reembed.status().get("state") != "idle":
        info["reembed"] = reembed.status()
    if settings.offline_mode:
        info["models_dir"] = settings.models_dir
        info["db_path"] = settings.db_path
    elif ayonix_engine.selected() == "ayonix":
        pass  # the engine above is the model; loading InsightFace here would be wasted work
    else:
        try:
            get_face_app(settings.model_name, settings.gpu_enabled)
            info["model"] = settings.model_name
        except Exception as e:
            info["status"] = "error"
            info["detail"] = str(e)
    return info


# ── Licence (app/licence.py) ─────────────────────────────
# The functions ask here which machine this is, what time it is, and whether
# a company's licence key works on this machine; never the identifiers
# themselves, only their hashes.
@app.get("/licence/machine")
async def licence_machine():
    summary = await asyncio.to_thread(licence.machine_summary)
    return {**summary, "strict": licence.edition.STRICT}


@app.get("/licence/clock")
async def licence_clock():
    tick = licence.clock().tick()
    return {
        "trusted": licence._iso(tick["trusted"]), "behind": round(tick["behind"]), "ahead": tick["ahead"],
        "problem": tick["problem"], "code": await asyncio.to_thread(licence.clock_code),
    }


@app.post("/licence/check")
async def licence_check(body: dict = Body(...)):
    key = body.get("key")
    if not isinstance(key, str) or not key.strip():
        raise HTTPException(400, "key (a licence key) required")
    witness = licence.parse_time(body.get("witness"))
    verdict = await asyncio.to_thread(licence.check_key, key, witness=witness)
    return verdict.as_dict()


@app.post("/licence/clock-reset")
async def licence_clock_reset(body: dict = Body(...)):
    key = body.get("key")
    if not isinstance(key, str) or not key.strip():
        raise HTTPException(400, "key (a clock reset) required")
    ok, said = await asyncio.to_thread(licence.apply_clock_reset, key)
    return {"ok": ok, "message": said, "trusted": licence._iso(licence.clock().mark())}


@app.get("/api/health")
async def api_health():
    """Alias of /health reachable through the UI nginx proxy (which only
    forwards /api/ and /ws/ to the inference server)."""
    return await health()


# ── Detect ───────────────────────────────────────────────
@app.post("/detect")
async def detect(
    image: UploadFile = File(...),
    max_faces: int = Form(default=20),
    threshold: float = Form(default=0.5),
):
    t0 = time.time()
    data = await image.read()
    img = image_from_bytes(data)
    faces = await _detect_async(img, max_faces=max_faces, threshold=threshold)
    h, w = img.shape[:2]

    for face in faces:
        x1, y1, x2, y2 = face["bbox"]
        face["bbox_normalized"] = {
            "x": x1 / w, "y": y1 / h,
            "w": (x2 - x1) / w, "h": (y2 - y1) / h,
        }
        if face["landmarks"]:
            face["landmarks_normalized"] = [
                {"x": lm[0] / w, "y": lm[1] / h} for lm in face["landmarks"]
            ]

    return {
        "faces": faces,
        "image_size": {"width": w, "height": h},
        "processing_ms": round((time.time() - t0) * 1000, 1),
    }


# ── Register ─────────────────────────────────────────────
@app.post("/register")
async def register(
    image: UploadFile = File(...),
    tenant_id: str = Form(...),
    person_id: str = Form(...),
    model_version: str = Form(default="arcface-v1.0"),
):
    data = await image.read()
    img = image_from_bytes(data)
    faces = await _detect_one_async(img, closeup_retry=True)

    if not faces:
        raise HTTPException(400, "No face detected in image")
    if not faces[0]["embedding"]:
        raise HTTPException(400, "Failed to extract embedding")

    embedding = faces[0]["embedding"]

    if settings.offline_mode:
        db = _get_offline_db()
        result = db.add_embedding(tenant_id, person_id, embedding, model_version)
        return {"ok": True, "embedding_dims": len(embedding), "confidence": faces[0]["confidence"]}
    else:
        async with httpx.AsyncClient() as client:
            resp = await client.post(
                f"{settings.api_url}/register",
                json={"tenant_id": tenant_id, "person_id": person_id, "embedding": embedding, "model_version": model_version},
            )
            if resp.status_code != 200:
                raise HTTPException(500, f"Failed to register: {resp.text}")
        return {"ok": True, "embedding_dims": len(embedding), "confidence": faces[0]["confidence"]}


# ── Identify (1:N) ───────────────────────────────────────
@app.post("/identify")
async def identify(
    image: UploadFile = File(...),
    tenant_id: str = Form(...),
    threshold: float = Form(default=0.6),
    top_k: int = Form(default=5),
    camera_id: Optional[str] = Form(default=None),
):
    data = await image.read()
    img = image_from_bytes(data)
    faces = await _detect_async(img, max_faces=1)

    if not faces:
        raise HTTPException(400, "No face detected")
    if not faces[0]["embedding"]:
        raise HTTPException(400, "Failed to extract embedding")

    if settings.offline_mode:
        db = _get_offline_db()
        result = db.identify(tenant_id, faces[0]["embedding"], threshold, top_k)
    else:
        async with httpx.AsyncClient() as client:
            resp = await client.post(
                f"{settings.api_url}/identify",
                json={"tenant_id": tenant_id, "embedding": faces[0]["embedding"], "threshold": threshold, "limit": top_k, "camera_id": camera_id},
            )
            result = resp.json()

    return {
        "face": {"bbox": faces[0]["bbox"], "confidence": faces[0]["confidence"]},
        **result,
    }


# ── Verify (1:1) ─────────────────────────────────────────
@app.post("/verify")
async def verify(
    image: UploadFile = File(...),
    tenant_id: str = Form(...),
    person_id: str = Form(...),
    threshold: float = Form(default=0.6),
):
    data = await image.read()
    img = image_from_bytes(data)
    faces = await _detect_async(img, max_faces=1)

    if not faces:
        raise HTTPException(400, "No face detected")
    if not faces[0]["embedding"]:
        raise HTTPException(400, "Failed to extract embedding")

    if settings.offline_mode:
        db = _get_offline_db()
        result = db.verify(tenant_id, person_id, faces[0]["embedding"], threshold)
    else:
        async with httpx.AsyncClient() as client:
            resp = await client.post(
                f"{settings.api_url}/verify",
                json={"tenant_id": tenant_id, "person_id": person_id, "embedding": faces[0]["embedding"], "threshold": threshold},
            )
            result = resp.json()

    return {"face_confidence": faces[0]["confidence"], **result}


# ── Process Stream Batch ─────────────────────────────────
class StreamBatchRequest(BaseModel):
    camera_id: str
    tenant_id: str
    frames: list[str]


@app.post("/process-stream")
async def process_stream(req: StreamBatchRequest):
    results = []
    for i, frame_b64 in enumerate(req.frames[:10]):
        try:
            img = image_from_base64(frame_b64)
            faces = await _detect_async(img, max_faces=settings.max_faces)

            for face in faces:
                if face["embedding"]:
                    if settings.offline_mode:
                        db = _get_offline_db()
                        face["identification"] = db.identify(req.tenant_id, face["embedding"])
                    else:
                        async with httpx.AsyncClient() as client:
                            resp = await client.post(
                                f"{settings.api_url}/identify",
                                json={"tenant_id": req.tenant_id, "embedding": face["embedding"], "camera_id": req.camera_id},
                            )
                            face["identification"] = resp.json()

            results.append({"frame_index": i, "faces": faces})
        except Exception as e:
            logger.error(f"Frame {i} processing error: {e}")
            results.append({"frame_index": i, "error": str(e)})

    return {"camera_id": req.camera_id, "results": results}


# ═══════════════════════════════════════════════════════════
# OFFLINE-ONLY ENDPOINTS (cameras, MJPEG, WebSocket, persons)
# ═══════════════════════════════════════════════════════════

# ── MJPEG Stream ─────────────────────────────────────────
@app.get("/api/cameras/{camera_id}/mjpeg")
async def mjpeg_stream(camera_id: str):
    """MJPEG live preview — works in any browser, no plugins needed."""
    if not settings.offline_mode:
        raise HTTPException(404, "MJPEG only available in offline mode")

    from .rtsp_stream import stream_manager

    async def generate():
        while True:
            jpeg = stream_manager.get_jpeg_frame(camera_id, quality=70)
            if jpeg:
                yield (
                    b"--frame\r\n"
                    b"Content-Type: image/jpeg\r\n"
                    b"Content-Length: " + str(len(jpeg)).encode() + b"\r\n\r\n"
                    + jpeg + b"\r\n"
                )
            await asyncio.sleep(0.066)  # ~15 FPS

    return StreamingResponse(generate(), media_type="multipart/x-mixed-replace; boundary=frame")


# ── Camera thumbnail (latest decoded frame) ───────────────
@app.get("/api/cameras/{camera_id}/thumbnail")
async def camera_thumbnail(camera_id: str, q: int = 75, w: int = 0):
    """Return the latest decoded JPEG frame for a camera.

    Used by the cameras list to render live preview thumbnails. Reuses the
    existing FFmpeg-based RTSP pipeline (no extra ffmpeg processes) and
    returns the last good frame on transient stream errors so the UI does
    not flash to a black placeholder.
    """
    if not settings.offline_mode:
        raise HTTPException(404, "Thumbnails only available in offline mode")

    from .rtsp_stream import stream_manager
    import cv2
    import numpy as np

    # Ensure the stream is running for this camera (e.g. after restart, or
    # for a camera that was added without immediately receiving a frame).
    if stream_manager.get_frame(camera_id) is None and stream_manager.get_camera_health(camera_id) is None:
        try:
            db = _get_offline_db()
            cam = db.get_camera(camera_id) if hasattr(db, "get_camera") else None
            if cam and cam.get("rtsp_url"):
                from html import unescape
                stream_manager.start_stream(camera_id, unescape(cam["rtsp_url"]), int(cam.get("fps") or 10))
        except Exception as e:
            logger.debug(f"[thumbnail] could not auto-start stream for {camera_id}: {e}")

    # Prefer last_good_frame (sticky on disconnect); fall back to current.
    jpeg = stream_manager.get_snapshot_jpeg(camera_id, quality=max(40, min(95, q)))
    if jpeg is None:
        jpeg = stream_manager.get_jpeg_frame(camera_id, quality=max(40, min(95, q)))

    if jpeg is None:
        # No frame available yet — let the client keep polling.
        return JSONResponse({"ready": False}, status_code=503, headers={"Cache-Control": "no-store"})

    # Optional downscale for thumbnail size (keep aspect ratio).
    if w and w > 0:
        try:
            arr = np.frombuffer(jpeg, dtype=np.uint8)
            img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
            if img is not None and img.shape[1] > w:
                scale = w / float(img.shape[1])
                new_h = max(1, int(img.shape[0] * scale))
                img = cv2.resize(img, (w, new_h), interpolation=cv2.INTER_AREA)
                ok, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, max(40, min(95, q))])
                if ok:
                    jpeg = buf.tobytes()
        except Exception as e:
            logger.debug(f"[thumbnail] resize failed for {camera_id}: {e}")

    return StreamingResponse(
        iter([jpeg]),
        media_type="image/jpeg",
        headers={"Cache-Control": "no-store", "X-Frame-Source": "rtsp-pipeline"},
    )


# ── Camera management (offline) ──────────────────────────

class OfflineCameraRequest(BaseModel):
    name: str
    rtsp_url: str = ""
    type: str = "RTSP"
    ip: str = ""
    port: int = 554
    onvif_username: str = ""
    onvif_password: str = ""
    xaddr: str = ""
    fps: int = 10
    resolution: str = "1080p"
    status: str = "UNKNOWN"
    tenant_id: str = "default"


@app.post("/api/cameras", status_code=201)
async def add_camera_offline(req: OfflineCameraRequest):
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")

    # For ONVIF cameras, validate credentials BEFORE saving
    if req.type.upper() == "ONVIF":
        xaddr = req.xaddr or (f"http://{req.ip}:{req.port}/onvif/device_service" if req.ip else "")
        if not xaddr:
            raise HTTPException(400, detail={"code": "MISSING_XADDR", "message": "ONVIF camera requires ip or xaddr"})
        try:
            await _fetch_onvif_device_info(xaddr, req.onvif_username, req.onvif_password)
            logger.info(f"[API] ONVIF credentials confirmed for {req.ip}")
        except Exception as e:
            msg = str(e)
            if "401" in msg or "auth" in msg.lower() or "not authorized" in msg.lower():
                raise HTTPException(400, detail={
                    "code": "INVALID_CREDENTIALS",
                    "message": "Invalid ONVIF username or password",
                    "hint": "Check camera credentials"
                })
            raise HTTPException(400, detail={
                "code": "DEVICE_UNREACHABLE",
                "message": f"Cannot connect to ONVIF device: {msg}",
                "hint": "Check IP/port/network"
            })

    db = _get_offline_db()
    cam_data = {
        "name": req.name,
        "type": req.type,
        "ip": req.ip,
        "port": req.port,
        "onvif_username": req.onvif_username,
        "onvif_password": req.onvif_password,
        "rtsp_url": req.rtsp_url,
        "xaddr": req.xaddr,
        "fps": req.fps,
        "resolution": req.resolution,
        "status": req.status,
        "tenant_id": req.tenant_id,
    }
    result = db.add_camera(cam_data)

    if result.get("duplicate"):
        raise HTTPException(409, detail={"code": "DUPLICATE", "message": f"Camera already exists (id={result['id']})", "cameraId": result["id"]})

    camera_id = result["id"]

    # Start RTSP stream if URL is provided
    if req.rtsp_url and req.rtsp_url.strip():
        from .rtsp_stream import stream_manager
        stream_manager.start_stream(camera_id, req.rtsp_url, req.fps)
        db.update_camera_status(camera_id, "ONLINE")
        result["status"] = "ONLINE"

    logger.info(f"[API] Camera added: id={camera_id}, type={req.type}, ip={req.ip}")
    return {"cameraId": camera_id, "camera": result}


@app.delete("/api/cameras/{camera_id}")
async def remove_camera_offline(camera_id: str):
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")

    db = _get_offline_db()
    deleted = db.delete_camera(camera_id)
    if not deleted:
        raise HTTPException(404, detail={"code": "NOT_FOUND", "message": f"Camera {camera_id} not found"})

    from .rtsp_stream import stream_manager
    stream_manager.stop_stream(camera_id)
    logger.info(f"[API] Camera deleted: {camera_id}")
    return {"ok": True}


@app.get("/api/cameras/status")
async def cameras_status(tenant_id: str = "default"):
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")

    db = _get_offline_db()
    cameras = db.list_cameras(tenant_id)

    # Merge live stream status
    from .rtsp_stream import stream_manager
    stream_status = stream_manager.get_status()
    for cam in cameras:
        if cam["id"] in stream_status:
            s = stream_status[cam["id"]]
            cam["stream_alive"] = s.get("alive", False)
            if s.get("alive"):
                cam["status"] = "ONLINE"
            elif s.get("error"):
                cam["status"] = "ERROR"

    logger.info(f"[API] GET /api/cameras/status tenant_id={tenant_id}; returned {len(cameras)} cameras")
    return cameras


@app.get("/api/cameras/nx-config")
async def nx_config_status():
    """Report whether Nx Witness import is configured (never returns the password)."""
    from .nx_witness import load_config
    cfg = load_config()
    return {"configured": bool(cfg.get("nx_user")), "nx_url": cfg.get("nx_url", ""), "nx_user": cfg.get("nx_user", "")}


@app.post("/api/cameras/import-nx")
async def import_nx_cameras(req: Request):
    """Import/refresh cameras from an Nx Witness server. Credentials come from the request
    body on first use and are then persisted (mounted /data volume) for subsequent syncs."""
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")
    from .nx_witness import sync, load_config, save_config
    from .rtsp_stream import stream_manager

    try:
        body = await req.json()
    except Exception:
        body = {}
    cfg = load_config()
    base = (body.get("nx_url") or cfg.get("nx_url") or "https://127.0.0.1:7001").strip()
    user = (body.get("nx_user") or cfg.get("nx_user") or "").strip()
    password = body.get("nx_password") or cfg.get("nx_password") or ""
    if not user or not password:
        raise HTTPException(400, "Nx credentials required (nx_url, nx_user, nx_password)")

    if body.get("test"):
        # Only check the login and count the cameras: save and add nothing.
        from .nx_witness import _login, _devices
        try:
            devices = _devices(base.rstrip("/"), _login(base.rstrip("/"), user, password))
        except httpx.HTTPStatusError as e:
            raise HTTPException(502, f"Nx server error: {e.response.status_code}")
        except Exception as e:
            raise HTTPException(502, f"Could not reach the Nx server: {e}")
        return {"ok": True, "cameras": len(devices)}

    save_config({"nx_url": base, "nx_user": user, "nx_password": password})

    db = _get_offline_db()
    try:
        result = sync(db, stream_manager, base, user, password)
    except httpx.HTTPStatusError as e:
        raise HTTPException(502, f"Nx server error: {e.response.status_code}")
    except Exception as e:
        raise HTTPException(502, f"Nx import failed: {e}")
    logger.info("[API] POST /api/cameras/import-nx -> %s", result)
    return result


@app.post("/api/cameras/{camera_id}/start")
async def start_camera_stream(camera_id: str, rtsp_url: str = "", fps: int = 10):
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")

    db = _get_offline_db()
    cam = db.get_camera(camera_id)
    if not cam:
        raise HTTPException(404, "Camera not found")

    url = rtsp_url or cam.get("rtsp_url", "")
    if not url:
        raise HTTPException(400, "rtsp_url required")

    from .rtsp_stream import stream_manager
    stream_manager.start_stream(camera_id, url, fps)
    db.update_camera_status(camera_id, "ONLINE")
    return {"ok": True}


# ── ONVIF Profile / Stream URI endpoints ─────────────────

class OnvifServiceError(Exception):
    def __init__(
        self,
        error: str,
        message: str,
        status_code: int = 502,
        *,
        soap_fault: str | None = None,
        http_status: int | None = None,
        details: str | None = None,
        tried_urls: list[str] | None = None,
        last_soap_action: str | None = None,
    ):
        super().__init__(message)
        self.error = error
        self.message = message
        self.status_code = status_code
        self.soap_fault = soap_fault
        self.http_status = http_status
        self.details = details
        self.tried_urls = tried_urls or []
        self.last_soap_action = last_soap_action


class OnvifConfirmRequest(BaseModel):
    ip: str = ""
    port: int = 80
    xaddr: str = ""
    xaddrs: list[str] = []
    username: str = ""
    password: str = ""


class OnvifProfilesRequest(BaseModel):
    xaddr: str
    username: str = ""
    password: str = ""


class OnvifStreamUriRequest(BaseModel):
    xaddr: str
    username: str = ""
    password: str = ""
    profileToken: str = ""


class OnvifGetDeviceInfoRequest(BaseModel):
    ip: str = ""
    port: int = 80
    xaddr: str = ""
    xaddrs: list[str] = []
    username: str = ""
    password: str = ""


class OnvifGetProfilesRequest(BaseModel):
    deviceServiceUrl: str
    username: str = ""
    password: str = ""


class OnvifGetStreamUriRequest(BaseModel):
    mediaServiceUrl: str = ""
    deviceServiceUrl: str = ""
    username: str = ""
    password: str = ""
    profileToken: str


class AddFromOnvifRequest(BaseModel):
    name: str
    deviceServiceUrl: str
    mediaServiceUrl: str = ""
    profileToken: str = ""
    rtspUrl: str = ""
    username: str = ""
    password: str = ""
    ip: str = ""


class CameraStreamQualityRequest(BaseModel):
    mode: str = "auto"  # auto | main | sub | custom
    profileToken: str = ""


def _onvif_error_payload(err: OnvifServiceError) -> dict:
    payload = {
        "error": err.error,
        "message": err.message,
    }
    if err.soap_fault:
        payload["soapFault"] = err.soap_fault
    if err.http_status:
        payload["httpStatus"] = err.http_status
    if err.details:
        payload["details"] = err.details
    if err.tried_urls:
        payload["triedUrls"] = err.tried_urls
    if err.last_soap_action:
        payload["lastSoapAction"] = err.last_soap_action
    return payload


def _extract_soap_fault(body: str) -> str:
    import re

    fault_patterns = [
        r"<[^>]*faultstring[^>]*>([^<]+)</[^>]*faultstring>",
        r"<[^>]*Reason[^>]*>\s*<[^>]*Text[^>]*>([^<]+)</[^>]*Text>",
    ]
    for pattern in fault_patterns:
        m = re.search(pattern, body or "", re.IGNORECASE | re.DOTALL)
        if m:
            return m.group(1).strip()
    return ""


def _classify_onvif_error(status_code: int, body: str, original_error: Exception | None = None) -> dict:
    msg = str(original_error) if original_error else ""
    body_lower = (body or "").lower()
    soap_fault = _extract_soap_fault(body)

    if status_code in (401, 403) or "notauthorized" in body_lower or "not authorized" in body_lower:
        return {
            "error": "AUTH_FAILED",
            "status": 401,
            "message": "Authentication failed — wrong username or password",
            "soap_fault": soap_fault or None,
        }
    if status_code == 404:
        return {
            "error": "ONVIF_ENDPOINT_NOT_FOUND",
            "status": 502,
            "message": "ONVIF endpoint not found on device",
            "soap_fault": soap_fault or None,
        }
    if "timeout" in msg.lower() or "timed out" in msg.lower():
        return {
            "error": "DEVICE_UNREACHABLE",
            "status": 504,
            "message": "Connection timed out while reaching camera",
            "soap_fault": soap_fault or None,
        }
    if soap_fault:
        return {
            "error": "SOAP_FAULT",
            "status": 502,
            "message": f"SOAP fault: {soap_fault}",
            "soap_fault": soap_fault,
        }
    if status_code >= 400:
        return {
            "error": "HTTP_ERROR",
            "status": 502,
            "message": f"Camera returned HTTP {status_code}",
            "soap_fault": soap_fault or None,
        }

    return {
        "error": "ONVIF_ERROR",
        "status": 502,
        "message": msg or "Unknown ONVIF error",
        "soap_fault": soap_fault or None,
    }


def _build_wsse_header(username: str, password: str, time_offset_ms: int = 0) -> str:
    import base64
    import hashlib
    import uuid
    from datetime import datetime, timedelta

    if not username:
        return ""

    nonce_raw = uuid.uuid4().bytes
    nonce_b64 = base64.b64encode(nonce_raw).decode()
    created = (datetime.utcnow() + timedelta(milliseconds=time_offset_ms)).strftime("%Y-%m-%dT%H:%M:%SZ")
    digest = hashlib.sha1(nonce_raw + created.encode() + password.encode()).digest()
    digest_b64 = base64.b64encode(digest).decode()

    return f"""
    <wsse:Security xmlns:wsse=\"http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd\"
                   xmlns:wsu=\"http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd\">
      <wsse:UsernameToken>
        <wsse:Username>{username}</wsse:Username>
        <wsse:Password Type=\"http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest\">{digest_b64}</wsse:Password>
        <wsse:Nonce EncodingType=\"http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary\">{nonce_b64}</wsse:Nonce>
        <wsu:Created>{created}</wsu:Created>
      </wsse:UsernameToken>
    </wsse:Security>"""


async def _onvif_soap_request(
    url: str,
    soap_body: str,
    *,
    soap_action: str,
    username: str = "",
    password: str = "",
    time_offset_ms: int = 0,
    timeout: float = 10.0,
) -> tuple[int, str]:
    security_header = _build_wsse_header(username, password, time_offset_ms)

    envelope = f"""<?xml version=\"1.0\" encoding=\"utf-8\"?>
    <soap:Envelope xmlns:soap=\"http://www.w3.org/2003/05/soap-envelope\"
                   xmlns:tds=\"http://www.onvif.org/ver10/device/wsdl\"
                   xmlns:trt=\"http://www.onvif.org/ver10/media/wsdl\"
                   xmlns:tr2=\"http://www.onvif.org/ver20/media/wsdl\"
                   xmlns:tt=\"http://www.onvif.org/ver10/schema\">
      <soap:Header>{security_header}</soap:Header>
      <soap:Body>{soap_body}</soap:Body>
    </soap:Envelope>"""

    try:
        async with httpx.AsyncClient(timeout=timeout, verify=False) as client:
            resp = await client.post(
                url,
                content=envelope.encode(),
                headers={"Content-Type": "application/soap+xml; charset=utf-8"},
            )
            return resp.status_code, resp.text
    except httpx.TimeoutException as e:
        raise OnvifServiceError(
            "DEVICE_UNREACHABLE",
            f"Connection timed out for {url}",
            504,
            details=str(e),
            last_soap_action=soap_action,
        )
    except httpx.ConnectError as e:
        raise OnvifServiceError(
            "DEVICE_UNREACHABLE",
            f"Cannot connect to {url}",
            502,
            details=str(e),
            last_soap_action=soap_action,
        )


async def _get_device_time_offset(device_url: str) -> int:
    from datetime import datetime
    import re

    status, body = await _onvif_soap_request(
        device_url,
        "<tds:GetSystemDateAndTime/>",
        soap_action="GetSystemDateAndTime",
        timeout=5.0,
    )
    if status >= 400:
        return 0

    hour = re.search(r"<[^>]*Hour[^>]*>(\d+)", body)
    minute = re.search(r"<[^>]*Minute[^>]*>(\d+)", body)
    second = re.search(r"<[^>]*Second[^>]*>(\d+)", body)
    year = re.search(r"<[^>]*Year[^>]*>(\d+)", body)
    month = re.search(r"<[^>]*Month[^>]*>(\d+)", body)
    day = re.search(r"<[^>]*Day[^>]*>(\d+)", body)
    if not all([hour, minute, second, year, month, day]):
        return 0

    cam_time = datetime(
        int(year.group(1)),
        int(month.group(1)),
        int(day.group(1)),
        int(hour.group(1)),
        int(minute.group(1)),
        int(second.group(1)),
    )
    offset = int((cam_time - datetime.utcnow()).total_seconds() * 1000)
    logger.info("[ONVIF] Camera time offset %sms for %s", offset, device_url)
    return offset


async def _resolve_device_service_url(ip: str, port: int = 80, xaddr: str = "", xaddrs: list[str] | None = None) -> tuple[str, list[str]]:
    candidates: list[str] = []

    if xaddrs:
        for xa in xaddrs:
            if xa and xa not in candidates:
                candidates.append(xa)

    if xaddr and xaddr not in candidates:
        candidates.append(xaddr)

    fallback = [
        f"http://{ip}:80/onvif/device_service" if ip else "",
        f"http://{ip}:8080/onvif/device_service" if ip else "",
        f"http://{ip}:8899/onvif/device_service" if ip else "",
    ]
    for candidate in fallback:
        if candidate and candidate not in candidates:
            candidates.append(candidate)

    if ip and port:
        explicit = f"http://{ip}:{port}/onvif/device_service"
        if explicit not in candidates:
            candidates.insert(0, explicit)

    for candidate in candidates:
        try:
            status, body = await _onvif_soap_request(
                candidate,
                "<tds:GetSystemDateAndTime/>",
                soap_action="GetSystemDateAndTime",
                timeout=3.0,
            )
            if status < 500 or "Envelope" in body:
                return candidate, candidates
        except OnvifServiceError:
            continue

    raise OnvifServiceError(
        "ONVIF_ENDPOINT_NOT_FOUND",
        "Could not resolve ONVIF Device Service URL",
        502,
        details="None of the candidate URLs responded to ONVIF probe",
        tried_urls=candidates,
        last_soap_action="GetSystemDateAndTime",
    )


async def _fetch_onvif_device_info(xaddr: str, username: str, password: str, time_offset_ms: int = 0) -> dict:
    import re

    status, body = await _onvif_soap_request(
        xaddr,
        "<tds:GetDeviceInformation/>",
        soap_action="GetDeviceInformation",
        username=username,
        password=password,
        time_offset_ms=time_offset_ms,
    )

    err = _classify_onvif_error(status, body)
    if err["error"] == "AUTH_FAILED" and time_offset_ms == 0:
        offset = await _get_device_time_offset(xaddr)
        if abs(offset) > 1000:
            return await _fetch_onvif_device_info(xaddr, username, password, offset)

    if status >= 400 or err["error"] in {"AUTH_FAILED", "SOAP_FAULT", "ONVIF_ENDPOINT_NOT_FOUND"}:
        raise OnvifServiceError(
            err["error"],
            err["message"],
            err["status"],
            soap_fault=err.get("soap_fault"),
            http_status=status,
            last_soap_action="GetDeviceInformation",
        )

    def _extract(tag: str) -> str:
        m = re.search(rf"<[^>]*{tag}[^>]*>([^<]*)</[^>]*{tag}>", body)
        return m.group(1).strip() if m else ""

    return {
        "manufacturer": _extract("Manufacturer"),
        "model": _extract("Model"),
        "firmware": _extract("FirmwareVersion"),
        "serial": _extract("SerialNumber"),
    }


async def _get_capabilities(device_url: str, username: str, password: str, time_offset_ms: int = 0) -> dict:
    import re

    status, body = await _onvif_soap_request(
        device_url,
        "<tds:GetCapabilities><tds:Category>All</tds:Category></tds:GetCapabilities>",
        soap_action="GetCapabilities",
        username=username,
        password=password,
        time_offset_ms=time_offset_ms,
    )

    err = _classify_onvif_error(status, body)
    if err["error"] == "AUTH_FAILED" and time_offset_ms == 0:
        offset = await _get_device_time_offset(device_url)
        if abs(offset) > 1000:
            return await _get_capabilities(device_url, username, password, offset)

    if status >= 400 or err["error"] in {"AUTH_FAILED", "SOAP_FAULT"}:
        raise OnvifServiceError(
            err["error"],
            err["message"],
            err["status"],
            soap_fault=err.get("soap_fault"),
            http_status=status,
            last_soap_action="GetCapabilities",
        )

    caps = {"media1": None, "media2": None, "events": None}
    media1_match = re.search(r"<[^>]*Media[^>]*>.*?<[^>]*XAddr[^>]*>([^<]+)", body, re.DOTALL)
    media2_match = re.search(r"<[^>]*Media2[^>]*>.*?<[^>]*XAddr[^>]*>([^<]+)", body, re.DOTALL)
    events_match = re.search(r"<[^>]*Events[^>]*>.*?<[^>]*XAddr[^>]*>([^<]+)", body, re.DOTALL)

    if media1_match:
        caps["media1"] = media1_match.group(1).strip()
    if media2_match:
        caps["media2"] = media2_match.group(1).strip()
    if events_match:
        caps["events"] = events_match.group(1).strip()

    if not caps["media1"]:
        caps["media1"] = device_url.replace("/device_service", "/media_service")

    return caps


async def _fetch_profiles_from_media(media_url: str, username: str, password: str, media_ns: str, time_offset_ms: int) -> list:
    import re

    if media_ns == "media2":
        soap_body = "<tr2:GetProfiles/>"
        action = "Media2.GetProfiles"
    else:
        soap_body = "<trt:GetProfiles/>"
        action = "Media1.GetProfiles"

    status, body = await _onvif_soap_request(
        media_url,
        soap_body,
        soap_action=action,
        username=username,
        password=password,
        time_offset_ms=time_offset_ms,
    )

    err = _classify_onvif_error(status, body)
    if err["error"] == "AUTH_FAILED" and time_offset_ms == 0:
        raise OnvifServiceError("AUTH_FAILED", err["message"], 401, soap_fault=err.get("soap_fault"), http_status=status, last_soap_action=action)
    if status >= 400 or err["error"] in {"AUTH_FAILED", "SOAP_FAULT", "ONVIF_ENDPOINT_NOT_FOUND"}:
        raise OnvifServiceError(err["error"], err["message"], err["status"], soap_fault=err.get("soap_fault"), http_status=status, last_soap_action=action)

    profile_blocks = re.finditer(r"<[^>]*Profiles[^>]*token=\"([^\"]*)\"[^>]*>(.*?)</[^>]*Profiles>", body, re.DOTALL)
    profiles = []
    for m in profile_blocks:
        token = m.group(1)
        block = m.group(2)
        name_match = re.search(r"<[^>]*Name[^>]*>([^<]*)</[^>]*Name>", block)
        # Restrict resolution lookup to the VideoEncoderConfiguration block when present —
        # otherwise we may pick up the VideoSourceConfiguration's sensor resolution which
        # bears no relation to the encoded stream the camera will actually deliver.
        enc_block = block
        enc_scope = re.search(
            r"<[^>]*VideoEncoder(?:2)?Configuration[^>]*>(.*?)</[^>]*VideoEncoder(?:2)?Configuration>",
            block,
            re.DOTALL,
        )
        if enc_scope:
            enc_block = enc_scope.group(1)

        width_match = re.search(r"<[^>]*Width[^>]*>(\d+)", enc_block)
        height_match = re.search(r"<[^>]*Height[^>]*>(\d+)", enc_block)
        # FrameRateLimit (Media1) or FrameRate (Media2). Media2 may also expose float values.
        fps_match = re.search(r"<[^>]*FrameRate(?:Limit)?[^>]*>([\d.]+)", enc_block)
        bitrate_match = re.search(r"<[^>]*BitrateLimit[^>]*>(\d+)", enc_block)
        if not bitrate_match:
            bitrate_match = re.search(r"<[^>]*Bitrate[^>]*>(\d+)", enc_block)
        encoding_match = re.search(r"<[^>]*Encoding[^>]*>([^<]+)", enc_block)

        video: dict = {}
        if width_match:
            video["width"] = int(width_match.group(1))
        if height_match:
            video["height"] = int(height_match.group(1))
        if fps_match:
            try:
                video["fps"] = int(float(fps_match.group(1)))
            except ValueError:
                pass
        if bitrate_match:
            video["bitrate_kbps"] = int(bitrate_match.group(1))

        codec_raw = encoding_match.group(1).strip() if encoding_match else ""
        # Normalise vendor-specific encoding names: "H264", "H.264", "JPEG", "MJPEG", "H265", "HEVC".
        codec_norm = codec_raw.upper().replace(".", "").replace("-", "")
        if codec_norm in {"HEVC", "H265"}:
            codec = "H265"
        elif codec_norm == "H264":
            codec = "H264"
        elif codec_norm in {"JPEG", "MJPEG"}:
            codec = "MJPEG"
        else:
            codec = codec_raw or None

        profile_name = name_match.group(1).strip() if name_match else token
        profiles.append({
            "token": token,
            "name": profile_name,
            "video": video,
            "encoding": codec,
            "source": media_ns,
        })

    if not profiles:
        raise OnvifServiceError(
            "NO_PROFILES",
            f"No profiles returned from {media_ns}",
            502,
            last_soap_action=action,
        )

    return profiles


async def _fetch_onvif_profiles(device_url: str, username: str, password: str, media_url: str = None, time_offset_ms: int = 0) -> tuple[str, list]:
    caps = await _get_capabilities(device_url, username, password, time_offset_ms)
    media2_url = caps.get("media2")
    media1_url = media_url or caps.get("media1") or device_url.replace("/device_service", "/media_service")

    attempts: list[tuple[str, str]] = []
    if media2_url:
        attempts.append(("media2", media2_url))
    attempts.append(("media1", media1_url))

    last_error: OnvifServiceError | None = None
    for media_ns, url in attempts:
        try:
            profiles = await _fetch_profiles_from_media(url, username, password, media_ns, time_offset_ms)
            # Some firmwares return profiles without inline VideoEncoderConfiguration data.
            # Backfill missing width/height from GetVideoEncoderConfigurations so ranking is accurate.
            if any(not (p.get("video") or {}).get("width") for p in profiles):
                try:
                    encoders = await _fetch_video_encoder_configs(url, username, password, media_ns, time_offset_ms)
                    if encoders:
                        # Best-effort: assign encoders in document order to profiles missing data.
                        encoder_iter = iter(encoders)
                        for p in profiles:
                            if (p.get("video") or {}).get("width"):
                                continue
                            try:
                                enc = next(encoder_iter)
                            except StopIteration:
                                break
                            p_video = p.setdefault("video", {})
                            for k in ("width", "height", "fps", "bitrate_kbps"):
                                if k in enc and k not in p_video:
                                    p_video[k] = enc[k]
                            if not p.get("encoding") and enc.get("codec"):
                                p["encoding"] = enc["codec"]
                except Exception as exc:  # pragma: no cover — diagnostic only
                    logger.warning(f"[ONVIF] GetVideoEncoderConfigurations backfill failed: {exc}")
            logger.info(
                "[ONVIF] Discovered %d profiles via %s: %s",
                len(profiles), media_ns,
                [
                    f"{p['name']}({(p.get('video') or {}).get('width', '?')}x"
                    f"{(p.get('video') or {}).get('height', '?')}@"
                    f"{(p.get('video') or {}).get('fps', '?')}fps,{p.get('encoding') or '?'})"
                    for p in profiles
                ],
            )
            return url, profiles
        except OnvifServiceError as e:
            last_error = e
            continue

    raise last_error or OnvifServiceError("MEDIA_SERVICE_NOT_SUPPORTED", "Unable to load profiles from Media1/Media2 service", 502)


async def _fetch_video_encoder_configs(media_url: str, username: str, password: str, media_ns: str, time_offset_ms: int) -> list[dict]:
    """Fetch encoder configurations as a fallback for cameras that omit
    width/height inside <Profiles>. Returns [{width,height,fps,bitrate_kbps,codec}]."""
    import re

    if media_ns == "media2":
        soap_body = "<tr2:GetVideoEncoderConfigurations/>"
        action = "Media2.GetVideoEncoderConfigurations"
    else:
        soap_body = "<trt:GetVideoEncoderConfigurations/>"
        action = "Media1.GetVideoEncoderConfigurations"

    status, body = await _onvif_soap_request(
        media_url, soap_body, soap_action=action,
        username=username, password=password, time_offset_ms=time_offset_ms,
    )
    if status >= 400:
        return []

    out: list[dict] = []
    for m in re.finditer(
        r"<[^>]*Configurations[^>]*>(.*?)</[^>]*Configurations>", body, re.DOTALL
    ):
        block = m.group(1)
        w = re.search(r"<[^>]*Width[^>]*>(\d+)", block)
        h = re.search(r"<[^>]*Height[^>]*>(\d+)", block)
        f = re.search(r"<[^>]*FrameRate(?:Limit)?[^>]*>([\d.]+)", block)
        b = re.search(r"<[^>]*BitrateLimit[^>]*>(\d+)", block) or re.search(r"<[^>]*Bitrate[^>]*>(\d+)", block)
        e = re.search(r"<[^>]*Encoding[^>]*>([^<]+)", block)
        item: dict = {}
        if w: item["width"] = int(w.group(1))
        if h: item["height"] = int(h.group(1))
        if f:
            try: item["fps"] = int(float(f.group(1)))
            except ValueError: pass
        if b: item["bitrate_kbps"] = int(b.group(1))
        if e:
            raw = e.group(1).strip().upper().replace(".", "").replace("-", "")
            item["codec"] = "H265" if raw in {"HEVC", "H265"} else ("H264" if raw == "H264" else ("MJPEG" if raw in {"JPEG", "MJPEG"} else e.group(1).strip()))
        if item:
            out.append(item)
    return out


_SUB_HINT_KEYS = ("sub", "secondary", "extra", "low", "third", "minor")
_MAIN_HINT_KEYS = ("main", "primary", "high", "first")
_CODEC_RANK = {"H265": 3, "HEVC": 3, "H264": 2, "MJPEG": 1}


def _profile_score(p: dict) -> tuple:
    """Score a profile so the highest-quality stream wins.
    Sort key (descending): area, fps, bitrate, codec preference, main-hint, name."""
    name = (p.get("name") or "").lower()
    video = p.get("video") or {}
    area = int(video.get("width") or 0) * int(video.get("height") or 0)
    fps = int(video.get("fps") or 0)
    bitrate = int(video.get("bitrate_kbps") or 0)
    codec = (p.get("encoding") or "").upper().replace(".", "").replace("-", "")
    codec_pref = _CODEC_RANK.get(codec, 0)
    main_hint = 1 if any(k in name for k in _MAIN_HINT_KEYS) else 0
    sub_hint = 1 if any(k in name for k in _SUB_HINT_KEYS) else 0
    # Higher tuple sorts first when reverse=True.
    return (area, fps, bitrate, codec_pref, main_hint, -sub_hint)


def pick_best_profile(profiles: list[dict], mode: str = "auto", token: str | None = None) -> dict | None:
    """Select a profile according to the requested quality mode.
    mode: 'auto' | 'main' | 'sub' | 'custom'."""
    if not profiles:
        return None
    if mode == "custom" and token:
        for p in profiles:
            if p.get("token") == token:
                return p
    ranked = sorted(profiles, key=_profile_score, reverse=True)
    if mode == "main":
        return ranked[0]
    if mode == "sub":
        return ranked[-1]
    # auto / fallback
    return ranked[0]


async def _fetch_stream_uri_from_media(media_url: str, username: str, password: str, profile_token: str, media_ns: str, time_offset_ms: int) -> str:
    import re

    if media_ns == "media2":
        soap_body = f"""
        <tr2:GetStreamUri>
          <tr2:Protocol>RTSP</tr2:Protocol>
          <tr2:ProfileToken>{profile_token}</tr2:ProfileToken>
        </tr2:GetStreamUri>"""
        action = "Media2.GetStreamUri"
    else:
        soap_body = f"""
        <trt:GetStreamUri>
          <trt:StreamSetup>
            <tt:Stream>RTP-Unicast</tt:Stream>
            <tt:Transport><tt:Protocol>RTSP</tt:Protocol></tt:Transport>
          </trt:StreamSetup>
          <trt:ProfileToken>{profile_token}</trt:ProfileToken>
        </trt:GetStreamUri>"""
        action = "Media1.GetStreamUri"

    status, body = await _onvif_soap_request(
        media_url,
        soap_body,
        soap_action=action,
        username=username,
        password=password,
        time_offset_ms=time_offset_ms,
    )

    err = _classify_onvif_error(status, body)
    if status >= 400 or err["error"] in {"AUTH_FAILED", "SOAP_FAULT", "ONVIF_ENDPOINT_NOT_FOUND"}:
        raise OnvifServiceError(err["error"], err["message"], err["status"], soap_fault=err.get("soap_fault"), http_status=status, last_soap_action=action)

    uri_match = re.search(r"<[^>]*Uri[^>]*>(rtsp://[^<]+)</[^>]*Uri>", body)
    if not uri_match:
        raise OnvifServiceError("PARSE_ERROR", "Could not extract RTSP URL from stream URI response", 502, last_soap_action=action)
    return uri_match.group(1)


async def _fetch_onvif_stream_uri(device_url: str, username: str, password: str, profile_token: str, media_url: str = None, time_offset_ms: int = 0) -> str:
    caps = await _get_capabilities(device_url, username, password, time_offset_ms)

    attempts: list[tuple[str, str]] = []
    if media_url:
        attempts.append(("media2", media_url))
        attempts.append(("media1", media_url))
    else:
        if caps.get("media2"):
            attempts.append(("media2", caps["media2"]))
        if caps.get("media1"):
            attempts.append(("media1", caps["media1"]))

    last_error: OnvifServiceError | None = None
    for media_ns, uri in attempts:
        try:
            return await _fetch_stream_uri_from_media(uri, username, password, profile_token, media_ns, time_offset_ms)
        except OnvifServiceError as e:
            last_error = e
            continue

    raise last_error or OnvifServiceError("MEDIA_SERVICE_NOT_SUPPORTED", "Unable to resolve stream URI from Media1/Media2 service", 502)



def _inject_rtsp_credentials(rtsp_url: str, username: str, password: str) -> str:
    """Embed username:password into an RTSP URL if not already present.
    Also fixes XML-encoded ampersands (&amp; → &) from ONVIF SOAP responses."""
    from html import unescape
    rtsp_url = unescape(rtsp_url)  # &amp; → &
    if not username:
        return rtsp_url
    from urllib.parse import urlparse, urlunparse, quote
    parsed = urlparse(rtsp_url)
    if parsed.username:  # already has credentials
        return rtsp_url
    netloc = f"{quote(username, safe='')}:{quote(password, safe='')}@{parsed.hostname}"
    if parsed.port:
        netloc += f":{parsed.port}"
    return urlunparse(parsed._replace(netloc=netloc))


async def _probe_rtsp_with_ffprobe(rtsp_url: str, timeout_sec: int = 8) -> dict:
    import asyncio as _asyncio
    import json as _json

    proc = await _asyncio.create_subprocess_exec(
        "ffprobe",
        "-v", "error",
        "-select_streams", "v:0",
        "-show_entries", "stream=codec_name,width,height,r_frame_rate",
        "-of", "json",
        "-rtsp_transport", "tcp",
        rtsp_url,
        stdout=_asyncio.subprocess.PIPE,
        stderr=_asyncio.subprocess.PIPE,
    )

    try:
        stdout, stderr = await _asyncio.wait_for(proc.communicate(), timeout=float(timeout_sec))
    except _asyncio.TimeoutError:
        proc.kill()
        await proc.communicate()
        return {"ok": False, "error": f"ffprobe timeout after {timeout_sec}s"}

    if proc.returncode != 0:
        return {"ok": False, "error": (stderr.decode("utf-8", errors="ignore") or "ffprobe failed").strip()[:500]}

    raw = stdout.decode("utf-8", errors="ignore")
    try:
        data = _json.loads(raw or "{}")
        stream = (data.get("streams") or [{}])[0]
        width = int(stream.get("width") or 0)
        height = int(stream.get("height") or 0)
        return {
            "ok": True,
            "raw": raw[:500],
            "width": width,
            "height": height,
            "resolution": f"{width}x{height}" if width and height else "",
            "codec": stream.get("codec_name") or "unknown",
            "fps": stream.get("r_frame_rate") or "",
        }
    except Exception:
        return {"ok": True, "raw": raw[:500]}


@app.post("/api/onvif/device-info")
@app.post("/api/onvif/getDeviceInfo")
async def onvif_get_device_info(req: OnvifGetDeviceInfoRequest):
    try:
        device_url, tried_urls = await _resolve_device_service_url(req.ip, req.port, req.xaddr, req.xaddrs)
        time_offset = await _get_device_time_offset(device_url)
        device_info = await _fetch_onvif_device_info(device_url, req.username, req.password, time_offset)
        caps = await _get_capabilities(device_url, req.username, req.password, time_offset)

        return {
            "deviceServiceUrl": device_url,
            "manufacturer": device_info.get("manufacturer", ""),
            "model": device_info.get("model", ""),
            "firmware": device_info.get("firmware", ""),
            "serial": device_info.get("serial", ""),
            "capabilities": {
                "media1": bool(caps.get("media1")),
                "media2": bool(caps.get("media2")),
                "events": bool(caps.get("events")),
            },
            "mediaServiceUrl": caps.get("media2") or caps.get("media1") or "",
            "timeOffsetMs": time_offset,
            "diagnostics": {
                "triedUrls": tried_urls,
                "lastSoapAction": "GetCapabilities",
            },
        }
    except OnvifServiceError as e:
        raise HTTPException(status_code=e.status_code, detail=_onvif_error_payload(e))


@app.post("/api/onvif/profiles")
@app.post("/api/onvif/getProfiles")
async def onvif_get_profiles(req: OnvifGetProfilesRequest):
    try:
        time_offset = await _get_device_time_offset(req.deviceServiceUrl)
        media_service_url, profiles = await _fetch_onvif_profiles(req.deviceServiceUrl, req.username, req.password, time_offset_ms=time_offset)

        profiles = sorted(profiles, key=_profile_score, reverse=True)
        best = pick_best_profile(profiles, "auto")
        default_profile_token = best.get("token") if best else None
        if best:
            v = best.get("video") or {}
            logger.info(
                "[ONVIF] Auto-selected best profile token=%s name=%s %sx%s@%sfps codec=%s",
                best.get("token"), best.get("name"),
                v.get("width"), v.get("height"), v.get("fps"), best.get("encoding"),
            )

        return {
            "mediaServiceUrl": media_service_url,
            "profiles": profiles,
            "defaultProfileToken": default_profile_token,
            "diagnostics": {
                "lastSoapAction": "Media.GetProfiles",
            },
        }
    except OnvifServiceError as e:
        raise HTTPException(status_code=e.status_code, detail=_onvif_error_payload(e))


@app.post("/api/onvif/stream-uri")
@app.post("/api/onvif/getStreamUri")
async def onvif_get_stream_uri(req: OnvifGetStreamUriRequest):
    try:
        base_device_url = req.deviceServiceUrl or req.mediaServiceUrl.replace("/media_service", "/device_service")
        time_offset = await _get_device_time_offset(base_device_url)
        rtsp_url = await _fetch_onvif_stream_uri(
            base_device_url,
            req.username,
            req.password,
            req.profileToken,
            req.mediaServiceUrl or None,
            time_offset,
        )
        return {
            "rtspUrl": rtsp_url,
            "diagnostics": {
                "lastSoapAction": "Media.GetStreamUri",
            },
        }
    except OnvifServiceError as e:
        raise HTTPException(status_code=e.status_code, detail=_onvif_error_payload(e))


@app.post("/api/cameras/add-from-onvif", status_code=201)
@app.post("/api/cameras/addFromOnvif", status_code=201)
async def add_camera_from_onvif(req: AddFromOnvifRequest):
    try:
        device_info = await onvif_get_device_info(
            OnvifGetDeviceInfoRequest(
                ip=req.ip,
                xaddr=req.deviceServiceUrl,
                username=req.username,
                password=req.password,
            )
        )
        resolved_device_url = device_info["deviceServiceUrl"]
        resolved_media_url = req.mediaServiceUrl or device_info.get("mediaServiceUrl", "")

        # Always discover profiles so we can persist canonical metadata and
        # auto-select the best stream when the caller did not pin one.
        profiles_result = await onvif_get_profiles(
            OnvifGetProfilesRequest(
                deviceServiceUrl=resolved_device_url,
                username=req.username,
                password=req.password,
            )
        )
        all_profiles: list[dict] = profiles_result.get("profiles") or []
        chosen_token = req.profileToken or profiles_result.get("defaultProfileToken") or ""
        chosen = pick_best_profile(
            all_profiles,
            mode="custom" if req.profileToken else "auto",
            token=req.profileToken or None,
        )
        if not chosen and all_profiles:
            chosen = all_profiles[0]
        if chosen:
            chosen_token = chosen.get("token") or chosen_token

        rtsp_url = req.rtspUrl
        if not rtsp_url and chosen_token:
            stream_result = await onvif_get_stream_uri(
                OnvifGetStreamUriRequest(
                    mediaServiceUrl=resolved_media_url,
                    deviceServiceUrl=resolved_device_url,
                    username=req.username,
                    password=req.password,
                    profileToken=chosen_token,
                )
            )
            rtsp_url = stream_result["rtspUrl"]

        probe = {}
        # Embed credentials into RTSP URL for probe (cameras require auth)
        if rtsp_url:
            probe_url = _inject_rtsp_credentials(rtsp_url, req.username, req.password)
            probe = await _probe_rtsp_with_ffprobe(probe_url, timeout_sec=8)
            if not probe.get("ok"):
                raise HTTPException(
                    status_code=400,
                    detail={
                        "error": "RTSP_PROBE_FAILED",
                        "details": probe.get("error", "RTSP probe failed"),
                    },
                )
            logger.info(
                "[ONVIF] Selected RTSP profile %s for %s resolves to %s",
                chosen_token or "default",
                req.ip or resolved_device_url,
                probe.get("resolution") or "unknown",
            )

        from urllib.parse import urlparse

        parsed = urlparse(resolved_device_url)
        db = _get_offline_db()
        chosen_video = (chosen or {}).get("video") or {}
        # Probe results are authoritative when present (they reflect the actual
        # encoded stream the camera will deliver, not the advertised config).
        stream_w = int(probe.get("width") or chosen_video.get("width") or 0)
        stream_h = int(probe.get("height") or chosen_video.get("height") or 0)
        stream_codec = (probe.get("codec") or (chosen or {}).get("encoding") or "").upper() or None
        stream_fps_val = int(chosen_video.get("fps") or 0) or 30
        cam_data = {
            "name": req.name,
            "type": "ONVIF",
            "ip": req.ip or (parsed.hostname or ""),
            "port": parsed.port or 80,
            "onvif_username": req.username,
            "onvif_password": req.password,
            "rtsp_url": _inject_rtsp_credentials(rtsp_url, req.username, req.password) if rtsp_url else "",
            "xaddr": resolved_device_url,
            "fps": 10,
            "resolution": (f"{stream_w}x{stream_h}" if stream_w and stream_h else (probe.get("resolution") or "native")),
            "status": "UNKNOWN",
            "tenant_id": "default",
            # Canonical stream metadata so the UI can show "Main Stream • 2688×1520 • H.265 • 25 FPS"
            # without re-querying the camera, and so the operator can switch quality later.
            "onvif_profile_token": chosen_token,
            "stream_uri": rtsp_url or "",
            "stream_width": stream_w,
            "stream_height": stream_h,
            "stream_fps": stream_fps_val,
            "stream_bitrate": int(chosen_video.get("bitrate_kbps") or 0),
            "stream_codec": stream_codec or "",
            "stream_quality_mode": "custom" if req.profileToken else "auto",
        }

        result = db.add_camera(cam_data)
        if result.get("duplicate"):
            raise HTTPException(status_code=409, detail={"error": "DUPLICATE", "details": f"Camera already exists (id={result['id']})"})

        camera_id = result["id"]
        # Use the credential-injected, &amp;-decoded URL for streaming
        final_rtsp_url = _inject_rtsp_credentials(rtsp_url, req.username, req.password) if rtsp_url else ""
        if final_rtsp_url:
            from .rtsp_stream import stream_manager

            stream_manager.start_stream(camera_id, final_rtsp_url, 10)
            db.update_camera_status(camera_id, "ONLINE")
            result["status"] = "ONLINE"

        return {
            "cameraId": camera_id,
            "camera": result,
            "diagnostics": {
                "deviceServiceUrl": resolved_device_url,
                "mediaServiceUrl": resolved_media_url,
                "rtspUrl": rtsp_url,
                "lastSoapAction": "GetDeviceInformation",
            },
        }
    except HTTPException:
        raise
    except OnvifServiceError as e:
        payload = _onvif_error_payload(e)
        if payload.get("error") == "AUTH_FAILED":
            raise HTTPException(status_code=401, detail=payload)
        raise HTTPException(status_code=e.status_code, detail=payload)


@app.post("/api/onvif/confirm")
async def onvif_confirm_connection(req: OnvifConfirmRequest):
    try:
        result = await onvif_get_device_info(
            OnvifGetDeviceInfoRequest(
                ip=req.ip,
                port=req.port,
                xaddr=req.xaddr,
                xaddrs=req.xaddrs,
                username=req.username,
                password=req.password,
            )
        )
        return {"ok": True, **result}
    except HTTPException as e:
        raise e


@app.get("/api/cameras/{camera_id}/onvif/profiles")
async def camera_onvif_profiles(camera_id: str):
    db = _get_offline_db()
    cam = db.get_camera(camera_id)
    if not cam:
        raise HTTPException(404, detail={"error": "NOT_FOUND", "details": f"Camera {camera_id} not found"})

    if cam.get("type") != "ONVIF":
        raise HTTPException(400, detail={"error": "NOT_ONVIF", "details": "Camera is not an ONVIF device"})

    xaddr = cam.get("xaddr", "")
    if not xaddr:
        raise HTTPException(400, detail={"error": "NO_XADDR", "details": "Camera has no ONVIF xaddr configured"})

    try:
        result = await onvif_get_profiles(
            OnvifGetProfilesRequest(
                deviceServiceUrl=xaddr,
                username=cam.get("onvif_username", ""),
                password=cam.get("onvif_password", ""),
            )
        )
        return {"profiles": result.get("profiles", []), "cameraId": camera_id}
    except HTTPException as e:
        raise e


@app.post("/api/cameras/{camera_id}/stream-quality")
async def camera_set_stream_quality(camera_id: str, req: CameraStreamQualityRequest):
    """Re-discover ONVIF profiles for a camera, re-select the requested
    quality profile, persist the chosen stream URI + metadata, and restart
    the ingest worker so the new resolution is delivered immediately."""
    db = _get_offline_db()
    cam = db.get_camera(camera_id)
    if not cam:
        raise HTTPException(404, detail={"error": "NOT_FOUND", "details": f"Camera {camera_id} not found"})
    if cam.get("type") != "ONVIF":
        raise HTTPException(400, detail={"error": "NOT_ONVIF", "details": "Stream quality selection requires ONVIF"})
    xaddr = cam.get("xaddr") or ""
    if not xaddr:
        raise HTTPException(400, detail={"error": "NO_XADDR", "details": "Camera has no ONVIF xaddr configured"})

    mode = (req.mode or "auto").lower()
    if mode not in {"auto", "main", "sub", "custom"}:
        raise HTTPException(400, detail={"error": "INVALID_MODE", "details": f"Unknown mode: {req.mode}"})
    if mode == "custom" and not req.profileToken:
        raise HTTPException(400, detail={"error": "MISSING_PROFILE", "details": "profileToken is required for custom mode"})

    username = cam.get("onvif_username") or ""
    password = cam.get("onvif_password") or ""

    try:
        profiles_result = await onvif_get_profiles(
            OnvifGetProfilesRequest(deviceServiceUrl=xaddr, username=username, password=password)
        )
        all_profiles = profiles_result.get("profiles") or []
        chosen = pick_best_profile(all_profiles, mode=mode, token=req.profileToken or None)
        if not chosen:
            raise HTTPException(404, detail={"error": "NO_PROFILE", "details": "No matching ONVIF profile available"})

        stream_result = await onvif_get_stream_uri(
            OnvifGetStreamUriRequest(
                mediaServiceUrl=profiles_result.get("mediaServiceUrl", ""),
                deviceServiceUrl=xaddr,
                username=username,
                password=password,
                profileToken=chosen["token"],
            )
        )
        rtsp_url = _inject_rtsp_credentials(stream_result["rtspUrl"], username, password)

        probe = await _probe_rtsp_with_ffprobe(rtsp_url, timeout_sec=8)
        if not probe.get("ok"):
            raise HTTPException(400, detail={"error": "RTSP_PROBE_FAILED", "details": probe.get("error", "ffprobe failed")})

        chosen_video = chosen.get("video") or {}
        stream_w = int(probe.get("width") or chosen_video.get("width") or 0)
        stream_h = int(probe.get("height") or chosen_video.get("height") or 0)
        stream_codec = (probe.get("codec") or chosen.get("encoding") or "").upper() or ""

        updated = db.update_camera_stream(camera_id, {
            "rtsp_url": rtsp_url,
            "stream_uri": stream_result["rtspUrl"],
            "onvif_profile_token": chosen["token"],
            "stream_width": stream_w,
            "stream_height": stream_h,
            "stream_fps": int(chosen_video.get("fps") or 0),
            "stream_bitrate": int(chosen_video.get("bitrate_kbps") or 0),
            "stream_codec": stream_codec,
            "stream_quality_mode": mode,
            "resolution": f"{stream_w}x{stream_h}" if stream_w and stream_h else (probe.get("resolution") or "native"),
            "stream_degraded": 0,
            "stream_degraded_reason": "",
        })

        # Restart the live worker so the new resolution is delivered immediately.
        try:
            from .rtsp_stream import stream_manager
            stream_manager.stop_stream(camera_id)
            stream_manager.start_stream(camera_id, rtsp_url, int(cam.get("fps") or 10))
        except Exception as exc:  # pragma: no cover — best-effort
            logger.warning(f"[ONVIF] Could not restart stream for {camera_id}: {exc}")

        logger.info(
            "[ONVIF] Stream quality changed for %s: mode=%s token=%s %sx%s codec=%s",
            camera_id, mode, chosen["token"], stream_w, stream_h, stream_codec,
        )
        return {"ok": True, "camera": updated, "selectedProfile": chosen}
    except HTTPException:
        raise
    except OnvifServiceError as e:
        raise HTTPException(status_code=e.status_code, detail=_onvif_error_payload(e))



# ── WebSocket for realtime results (stays open during reconnects) ──
@app.websocket("/ws/recognition/{camera_id}")
async def ws_recognition(websocket: WebSocket, camera_id: str):
    """
    WebSocket endpoint for realtime recognition results.
    Stays open during RTSP reconnects — sends status heartbeats.
    Auto-starts camera stream/inference registration on connect.
    """
    await websocket.accept()
    from .offline_pipeline import register_ws, unregister_ws
    from .rtsp_stream import stream_manager

    # Auto-start stream for camera if needed
    if settings.offline_mode:
        db = _get_offline_db()
        cam = db.get_camera(camera_id)
        if cam and cam.get("rtsp_url"):
            fps = int(cam.get("fps") or 10)
            if camera_id not in stream_manager.all_managed_camera_ids() or stream_manager.get_camera_state(camera_id).value == "OFFLINE":
                stream_manager.start_stream(camera_id, cam["rtsp_url"], fps)
                logger.info(f"[WS] Auto-started stream for camera {camera_id} on websocket connect")

    # Send initial status immediately
    health = stream_manager.get_camera_health(camera_id)
    state = stream_manager.get_camera_state(camera_id)
    try:
        await websocket.send_json({
            "type": "status",
            "camera_id": camera_id,
            "state": state.value if hasattr(state, "value") else str(state),
            "health": health,
        })
    except Exception:
        return

    register_ws(camera_id, websocket)
    try:
        while True:
            data = await websocket.receive_text()
            if data == "ping":
                h = stream_manager.get_camera_health(camera_id)
                s = stream_manager.get_camera_state(camera_id)
                await websocket.send_json({
                    "type": "pong",
                    "camera_id": camera_id,
                    "state": s.value if hasattr(s, "value") else str(s),
                    "health": h,
                })
    except WebSocketDisconnect:
        logger.info(f"[WS] Client disconnected from camera {camera_id}")
    except Exception as e:
        logger.warning(f"[WS] Error for camera {camera_id}: {e}")
    finally:
        unregister_ws(camera_id, websocket)


# ── Camera health + snapshot + stats endpoints ───────────
@app.get("/api/cameras/{camera_id}/health")
async def camera_health(camera_id: str):
    """Per-camera stream health: state, FPS, errors, reconnect count."""
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")
    from .rtsp_stream import stream_manager
    health = stream_manager.get_camera_health(camera_id)
    if health is None:
        raise HTTPException(404, f"Camera {camera_id} not managed")
    return health


@app.get("/api/cameras/{camera_id}/stats")
async def camera_stats(camera_id: str):
    """Frame-proof diagnostics for decode/delivery path."""
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")
    from .rtsp_stream import stream_manager
    from .offline_pipeline import get_ws_stats
    stats = stream_manager.get_camera_stats(camera_id)
    if stats is None:
        raise HTTPException(404, f"Camera {camera_id} not managed")
    ws_stats = await get_ws_stats(camera_id)
    stats.update(ws_stats)
    return stats


@app.get("/api/cameras/{camera_id}/snapshot")
async def camera_snapshot(camera_id: str):
    """Returns latest decoded frame as JPEG, or 503 with diagnostics if unavailable."""
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")

    from fastapi.responses import Response
    from .rtsp_stream import stream_manager

    jpeg = stream_manager.get_snapshot_jpeg(camera_id)
    if jpeg is not None:
        return Response(content=jpeg, media_type="image/jpeg")

    stats = stream_manager.get_camera_stats(camera_id)
    if stats is None:
        raise HTTPException(404, f"Camera {camera_id} not managed")

    return JSONResponse(
        status_code=503,
        content={
            "error": "NO_FRAMES_DECODED",
            "lastError": stats.get("lastError") or stats.get("lastDecodeError"),
            "transport": stats.get("transport", "unknown"),
            "lastFrameAgeMs": stats.get("lastFrameAgeMs"),
        },
    )


@app.get("/api/cameras/{camera_id}/debug/last-frame-info")
async def camera_last_frame_info(camera_id: str):
    """Inference-proof diagnostics for latest frame/tensor fed to FD."""
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")

    from .rtsp_stream import stream_manager

    stats = stream_manager.get_camera_stats(camera_id)
    if stats is None:
        raise HTTPException(404, f"Camera {camera_id} not managed")

    info = stream_manager.get_last_frame_info(camera_id) or {}
    return {
        "shape": info.get("shape"),
        "dtype": info.get("dtype"),
        "min": info.get("min"),
        "max": info.get("max"),
        "isContiguous": info.get("isContiguous"),
        "colorSpaceAssumed": info.get("colorSpaceAssumed", "BGR"),
        "tensorShapeSentToFD": info.get("tensorShapeSentToFD"),
        "normalization": info.get("normalization"),
        "lastFacesCount": stats.get("lastFacesCount", 0),
        "lastInferenceError": stats.get("lastInferenceError"),
        "tensorMin": info.get("tensorMin"),
        "tensorMax": info.get("tensorMax"),
    }


@app.get("/api/cameras/{camera_id}/debug/streams")
async def camera_streams_debug(camera_id: str):
    """Returns ffprobe stream map and selected ffmpeg mapping for this camera."""
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")

    from .rtsp_stream import stream_manager

    stream_info = stream_manager.get_camera_streams_debug(camera_id)
    if stream_info is None:
        raise HTTPException(404, f"Camera {camera_id} not managed")

    return {
        "streams": stream_info.get("streams", []),
        "selectedMap": stream_info.get("selectedMap", "0:v:0"),
        "audioDisabled": bool(stream_info.get("audioDisabled", True)),
    }


@app.get("/api/cameras/{camera_id}/debug/ffmpeg")
async def camera_ffmpeg_debug(camera_id: str):
    """Returns ffmpeg process state and last stderr lines for debugging startup failures."""
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")

    from .rtsp_stream import stream_manager

    debug = stream_manager.get_ffmpeg_debug(camera_id)
    if debug is None:
        return JSONResponse(status_code=404, content={
            "error": "CAMERA_NOT_FOUND",
            "cameraId": camera_id,
            "running": False,
            "pid": None,
            "startedAtUtc": None,
            "lastCmd": None,
            "lastStderrLines": [],
            "exitCode": None,
            "restartCount": 0,
        })

    return {
        "cameraId": camera_id,
        "running": debug.get("running", False),
        "pid": debug.get("pid"),
        "startedAtUtc": debug.get("startedAtUtc"),
        "lastCmd": debug.get("lastCmd", ""),
        "lastStderrLines": debug.get("lastStderrLines", []),
        "exitCode": debug.get("exitCode"),
        "restartCount": debug.get("restartCount", 0),
    }


class FdOnceRequest(BaseModel):
    cameraId: Optional[str] = None
    imageBase64: Optional[str] = None
    threshold: float = 0.35
    maxFaces: int = 20


@app.post("/api/debug/run_fd_once")
async def run_fd_once(req: FdOnceRequest):
    """Runs one offline FD/FR pass against a live camera frame or provided image."""
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")

    img = None
    source = "debug"

    if req.cameraId:
        from .rtsp_stream import stream_manager
        img = stream_manager.get_frame(req.cameraId)
        if img is None:
            raise HTTPException(503, {
                "error": "NO_FRAMES_DECODED",
                "cameraId": req.cameraId,
            })
        source = f"rtsp:{req.cameraId}"
    elif req.imageBase64:
        img = image_from_base64(req.imageBase64)
        source = "debug:image"
    else:
        raise HTTPException(400, "Provide cameraId or imageBase64")

    try:
        faces = detect_faces_offline(
            img,
            models_dir=settings.models_dir,
            gpu=settings.gpu_enabled,
            max_faces=req.maxFaces,
            threshold=req.threshold,
            source=source,
        )
    except Exception as e:
        raise HTTPException(500, {"error": "FD_RUN_FAILED", "detail": str(e)})

    debug = get_last_inference_debug(source)
    return {
        "faces": [f.get("bbox", []) for f in faces],
        "debug": {
            "inputShape": debug.get("tensorShapeSentToFD"),
            "min": debug.get("tensorMin"),
            "max": debug.get("tensorMax"),
            "normalization": debug.get("normalization"),
            "colorSpaceAssumed": debug.get("colorSpaceAssumed", "BGR"),
            "lastFacesCount": debug.get("lastFacesCount", len(faces)),
            "lastInferenceError": debug.get("lastInferenceError"),
            "lastModelStage": debug.get("lastModelStage", "NONE"),
        },
    }


@app.get("/api/streams/health")
async def all_streams_health():
    """Health summary for all managed streams."""
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")
    from .rtsp_stream import stream_manager
    return stream_manager.get_all_health()


# ── Offline person management ────────────────────────────

class PersonRequest(BaseModel):
    tenant_id: str = "default"
    display_name: str
    surname: str = ""
    email: Optional[str] = None
    phone: Optional[str] = None
    notes: Optional[str] = None
    external_id: Optional[str] = None
    status: str = "active"
    tags: list = []


class PersonUpdateRequest(BaseModel):
    tenant_id: str = "default"
    display_name: Optional[str] = None
    surname: Optional[str] = None
    email: Optional[str] = None
    phone: Optional[str] = None
    notes: Optional[str] = None
    external_id: Optional[str] = None
    status: Optional[str] = None
    tags: Optional[list] = None


class EmbeddingRequest(BaseModel):
    image: str
    # An enrolment photo: if no face is found, look again with a margin added
    # (see detect_with_closeup_retry). Off for live frames.
    closeup_retry: bool = False
    # Where in `image` the caller's face is (x1, y1, x2, y2, its pixels): that
    # face is read, not a stronger one in the margin beside it; with no face
    # there, none (see face_boxes).
    face_box: Optional[list[float]] = None
    # Several views of one face (a camera track's best few, the first being
    # `image` again), and how good each is: fused into one template.
    images: Optional[list[str]] = None
    weights: Optional[list[float]] = None


class RegisterEmbeddingRequest(BaseModel):
    tenant_id: str = "default"
    person_id: str
    embedding: list
    model_version: Optional[str] = None  # defaults to the active engine's
    # The enrolment photo the template was made from: deleting the photo
    # deletes the template (OfflineDB.delete_enrollment_image).
    enrollment_image_id: Optional[str] = None


@app.get("/api/persons")
async def list_persons(tenant_id: str = "default"):
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")
    db = _get_offline_db()
    return db.list_persons(tenant_id)


@app.post("/api/persons")
async def create_person(req: PersonRequest):
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")
    db = _get_offline_db()
    return db.create_person(req.model_dump())


@app.patch("/api/persons/{person_id}")
async def update_person(person_id: str, req: PersonUpdateRequest):
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")
    db = _get_offline_db()
    data = {k: v for k, v in req.model_dump().items() if k != "tenant_id" and v is not None}
    updated = db.update_person(person_id, data)
    if not updated:
        raise HTTPException(404, "Person not found")
    return updated


@app.delete("/api/persons/{person_id}")
async def delete_person(person_id: str):
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")
    db = _get_offline_db()
    if not db.delete_person(person_id):
        raise HTTPException(404, "Person not found")
    return {"ok": True}


@app.post("/api/extract-embedding")
async def extract_embedding_offline(req: EmbeddingRequest):
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")
    img = image_from_base64(req.image)
    faces = await _detect_asked_async(img, req.closeup_retry, req.face_box)
    if not faces:
        return {"embedding": None, "no_face": True}
    embedding = faces[0].get("embedding")
    if not embedding:
        raise HTTPException(400, "Failed to extract embedding")
    return {"embedding": embedding, "no_face": False, "confidence": faces[0].get("confidence", 0),
            "bbox": faces[0].get("bbox"), "closeup_margin": bool(faces[0].get("closeup_margin")),
            **_engine_meta(embedding)}


@app.post("/extract")
async def extract(req: EmbeddingRequest):
    """
    Embedding of the main face in a base64 image, as JSON.

    This is the route verification-api's "fastapi" provider calls for every
    embedding and for its warm-up (`POST {INFERENCE_SERVER_URL}/extract` with
    `{image}`), and forwards to the browser as-is. It did not exist, so that
    provider failed every extraction with a 404 relayed as a 502.
    """
    sources = [x for x in (req.images or []) if isinstance(x, str) and x][:EXTRACT_MAX_VIEWS]
    if len(sources) > 1:
        return await _extract_views(sources, req.weights or [], req.closeup_retry, req.face_box)
    img = image_from_base64(req.image)
    faces = await _detect_asked_async(img, req.closeup_retry, req.face_box)
    embedding = faces[0].get("embedding") if faces else None
    if not embedding:
        return {"embedding": None, "no_face": True, **_engine_meta()}
    return {"embedding": embedding, "no_face": False, "confidence": faces[0].get("confidence", 0),
            "bbox": faces[0].get("bbox"), "closeup_margin": bool(faces[0].get("closeup_margin")),
            **_engine_meta(embedding)}


@app.post("/variants")
async def variants(req: EmbeddingRequest):
    """
    Templates of a masked and a visor-cut version of the main face in an
    enrolment photo (the Ayonix SDK's occlusion variants, README "First
    visits"), for matching faces that wear a mask or have a visor, cap or
    window edge cutting across the eyes: such a face is compared with the
    photo and these versions of it, at the stricter `calibration.occ` gates.

    The face is found as /extract finds it (with the close-up retry when
    asked), and the versions are made from the very crop its template comes
    from: `template` is that crop's own template, for the caller to check
    that the versions belong to the template it stores them with.

    `supported: false` when the engine or its profile has no occlusion rule
    (ArcFace, or an SDK before 1.6.0): then there is nothing to store, and
    matching works as it did.
    """
    eng = ayonix_engine.active()
    if eng is None or eng.occlusion_rule() is None:
        return {"supported": False, "variants": [], **_engine_meta()}
    img = image_from_base64(req.image)
    faces = await _detect_async(img, max_faces=1)
    if not faces and req.closeup_retry:
        # As detect_with_closeup_retry does, but keeping the padded photo:
        # the versions must come from the crop the template came from.
        img, _pad = add_closeup_margin(img)
        faces = await _detect_async(img, max_faces=1)
    if not faces:
        return {"supported": True, "no_face": True, "variants": [], **_engine_meta()}
    crop = eng.face_crop(img, faces[0]["bbox"])
    base, versions = await asyncio.to_thread(eng.variants, crop)
    out = [{"kind": kind, "embedding": [float(v) for v in vec]} for kind, vec in versions.items()]
    template = None if base is None else [float(v) for v in base]
    return {"supported": True, "no_face": base is None, "variants": out, "template": template,
            "bbox": faces[0].get("bbox"), **_engine_meta()}


# Of a track's views that agree, the best this many by the engine's frame
# quality are fused (the SDK's track_embedding: best 3 of a track, FNMR on
# held-out video 7.5% -> 4.8% against one frame).
BEST_VIEWS = 3

# Several views of one face, fused (/extract with `images`): at most this many;
# the faces found in the last few hundred images are remembered, since a
# camera track's best views come again with each of its reports.
EXTRACT_MAX_VIEWS = 6
VIEW_CACHE_SIZE = 256
_view_faces: "OrderedDict[str, Optional[dict]]" = OrderedDict()


async def _view_face(source: str, closeup: bool, face_box=None) -> Optional[dict]:
    """The main face of one view (its template and where it is), or None; with
    `face_box`, the face there (see face_boxes)."""
    asked = parse_box(face_box)
    key = hashlib.sha1(f"{_model_version()}|{int(closeup)}|{asked}|{source}".encode("utf-8", "ignore")).hexdigest()
    if key in _view_faces:
        _view_faces.move_to_end(key)
        return _view_faces[key]
    try:
        img = image_from_base64(source)
    except ImageDecodeError:
        return None
    faces = await _detect_asked_async(img, closeup, asked)
    face = faces[0] if faces and faces[0].get("embedding") else None
    found = None if face is None else {
        "embedding": face["embedding"], "confidence": face.get("confidence", 0),
        "bbox": face.get("bbox"), "closeup_margin": bool(face.get("closeup_margin")),
    }
    _view_faces[key] = found
    while len(_view_faces) > VIEW_CACHE_SIZE:
        _view_faces.popitem(last=False)
    return found


async def _extract_views(sources: list, weights: list, closeup: bool, face_box=None) -> dict:
    """
    One template from several views of a face: each view's own, those that
    agree with the others fused (fusion.py: per network), and the calibration
    of the fused template, so it is matched exactly as a single view's would
    be. With the engine's frame-quality model, the best BEST_VIEWS of the
    agreeing views by that quality are fused, equally (the SDK's
    track_embedding): a turned or blurred view the caller sent among them
    is left out rather than averaged in. Without it, all agreeing views are
    fused, weighted by the caller's quality. `views` says, per view, whether
    a face was found, its engine quality, whether it was fused, and how alike
    it is with the fused template.

    `face_box` is where the face is in the first view (the photo): that face
    is read there, and the box returned is the photo's own face, or none when
    no face was read in the photo. With a box and no face there, there is no
    face at all: the other views, whose boxes are not known, would be read for
    their main face, which for a box on a pattern beside someone is that
    someone.
    """
    faces = [await _view_face(src, closeup, face_box if i == 0 else None) for i, src in enumerate(sources)]
    found = [(i, f) for i, f in enumerate(faces) if f is not None]
    summary = {"views": len(sources), "faces": len(found), "used": 0}
    if not found or (parse_box(face_box) is not None and faces[0] is None):
        return {"embedding": None, "no_face": True, "fused": summary, **_engine_meta()}
    eng = ayonix_engine.active()
    segments = eng.segments() if eng is not None else None
    same_person = eng.same_person_cosine() if eng is not None else 0.2

    def weight(i: int) -> float:
        # The device's quality tilts the mean (a view counts half to fully),
        # it does not decide it: the views were chosen for being good already,
        # and the SDK fuses its own captures equally.
        try:
            w = float(weights[i])
        except (IndexError, TypeError, ValueError):
            return 1.0
        return 0.5 + 0.5 * min(1.0, w) if np.isfinite(w) and w > 0 else 1.0

    vecs = [f["embedding"] for _i, f in found]
    ws = [weight(i) for i, _f in found]
    keep = fusion.agreeing(vecs, ws, min_cosine=same_person, segments=segments)
    quality = eng.quality(vecs) if eng is not None else None
    if quality is not None:
        agreeing = [k for k, ok in enumerate(keep) if ok]
        best = sorted(agreeing, key=lambda k: -quality[k])[:BEST_VIEWS]
        keep = [k in best for k in range(len(vecs))]
        used = sorted(best, key=lambda k: -quality[k])
        fused = fusion.fuse([vecs[k] for k in used], None, segments)
        summary["best_of"] = BEST_VIEWS
    else:
        used = [k for k, ok in enumerate(keep) if ok]
        fused = fusion.fuse([vecs[k] for k in used], [ws[k] for k in used], segments)
    embedding = [float(v) for v in fused]
    summary["used"] = len(used)
    per_view: list = [{"face": False, "used": False} for _ in sources]
    for k, (i, _f) in enumerate(found):
        per_view[i] = {"face": True, "used": keep[k], "cosine": round(fusion.cosine(vecs[k], fused), 4)}
        if quality is not None:
            per_view[i]["quality"] = round(float(quality[k]), 4)
    first = found[0][1]
    # The photo's own face (the first view) gives the box. When the photo had
    # none, there is no box: another view's is in that view's pixels, and a
    # caller would take it for where the face is in the photo.
    photo = faces[0]
    return {"embedding": embedding, "no_face": False, "confidence": first["confidence"],
            "bbox": photo["bbox"] if photo is not None else None,
            "closeup_margin": first["closeup_margin"], "fused": summary, "views": per_view,
            **_engine_meta(embedding)}


@app.post("/api/register")
async def register_embedding_offline(req: RegisterEmbeddingRequest):
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")
    if ayonix_engine.selected() == "ayonix" and len(req.embedding) != ayonix_engine.DIM:
        # Stored, it would never be compared with anything — identify() only
        # scores templates of the probe's length — so the person would look
        # enrolled and silently never match. Refuse it instead.
        raise HTTPException(
            409,
            f"embedding has {len(req.embedding)} values but the active engine "
            f"({ayonix_engine.ENGINE_ID}) produces {ayonix_engine.DIM}; re-extract it with /api/extract-embedding",
        )
    db = _get_offline_db()
    try:
        result = db.add_embedding(req.tenant_id, req.person_id, req.embedding, req.model_version or _model_version(),
                                  enrollment_image_id=req.enrollment_image_id)
    except ValueError as exc:
        raise HTTPException(400, str(exc))
    return {"ok": True, **result}


@app.get("/api/enrollment-images")
async def list_enrollment_images(tenant_id: str = "default", person_id: str = ""):
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")
    db = _get_offline_db()
    rows = db.list_enrollment_images(tenant_id, person_id)
    for row in rows:
        row["image_url"] = f"/api/enrollment-images/{row['id']}/file"
    return rows


@app.post("/api/enrollment-images")
async def add_enrollment_image(
    image: UploadFile = File(...),
    tenant_id: str = Form(default="default"),
    person_id: str = Form(...),
    image_path: str = Form(default=""),
):
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")
    # `image_path` is the name the console proposes; only its extension is kept.
    try:
        target = enrollment_files.new_image_path(
            settings.enrollment_dir, tenant_id, person_id, image_path or image.filename or ""
        )
    except enrollment_files.UnsafePath as exc:
        raise HTTPException(400, str(exc))
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(await image.read())
    db = _get_offline_db()
    row = db.add_enrollment_image(tenant_id, person_id, str(target), 100, "UPLOAD")
    row["image_url"] = f"/api/enrollment-images/{row['id']}/file"
    return row


@app.get("/api/enrollment-images/{image_id}/file")
async def get_enrollment_image_file(image_id: str):
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")
    db = _get_offline_db()
    matches = [r for r in db.list_enrollment_images("default") if r["id"] == image_id]
    path = enrollment_files.contained(settings.enrollment_dir, matches[0]["image_path"]) if matches else None
    if path is None or not path.is_file():
        raise HTTPException(404, "Enrollment image not found")
    return FileResponse(path, media_type="image/jpeg")


@app.delete("/api/enrollment-images/{image_id}")
async def delete_enrollment_image(image_id: str):
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")
    db = _get_offline_db()
    row = db.delete_enrollment_image(image_id)
    if not row:
        raise HTTPException(404, "Enrollment image not found")
    templates_removed = int(row.get("templates_removed", 0))
    # A row pointing outside the enrollment folder (written before uploads were
    # confined) is dropped, but its path is never handed to os.remove.
    path = enrollment_files.contained(settings.enrollment_dir, row["image_path"])
    if path is not None:
        try:
            path.unlink()
        except OSError:
            pass
    return {"ok": True, "templates_removed": templates_removed}


# ── Offline matching API (JSON body) ─────────────────────

class IdentifyRequest(BaseModel):
    tenant_id: str = "default"
    embedding: list
    threshold: float = 0.48
    limit: int = 5
    camera_id: Optional[str] = None


@app.post("/api/identify")
async def identify_offline(req: IdentifyRequest):
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")
    db = _get_offline_db()
    return db.identify(req.tenant_id, req.embedding, req.threshold, req.limit)


class FrameIdentifyRequest(BaseModel):
    sourceType: str = "WEB_CAMERA"
    tenant_id: str = "default"
    branch_id: Optional[str] = None
    camera_id: Optional[str] = None
    frameImage: str
    threshold: Optional[float] = None
    isMirrored: bool = False
    mirrorPreviewOnly: bool = True
    displaySize: Optional[dict[str, Any]] = None
    originalFrameSize: Optional[dict[str, Any]] = None
    detectedFaceBox: Optional[dict[str, Any]] = None


@app.post("/api/identify-frame")
async def identify_frame_offline(req: FrameIdentifyRequest):
    """Production source-agnostic identify path for browser-captured frames.

    This intentionally reuses the same detect_faces_offline -> ArcFace embedding
    -> OfflineDB.identify pipeline as the ONVIF/RTSP loop instead of accepting a
    frontend-generated embedding or webcam-only crop.
    """
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")

    frame = image_from_base64(req.frameImage)
    frame_h, frame_w = frame.shape[:2]
    threshold = req.threshold if req.threshold is not None else settings.recognition_threshold
    source_key = f"frame:{req.sourceType.lower()}"

    def _detect_uploaded_frame(img, source_suffix: str = ""):
      return detect_faces_offline(
          img,
          models_dir=settings.models_dir,
          gpu=settings.gpu_enabled,
          max_faces=settings.max_faces,
          threshold=settings.detection_threshold,
          source=f"{source_key}{source_suffix}",
          include_debug_images=req.sourceType == "WEB_CAMERA",
      )

    crop_meta = None
    debug_source_key = source_key
    try:
      faces = []

      # Prefer the exact production FD→LM→FR pipeline on a generous server-side
      # crop around the browser-selected bbox. Full-frame det_10g may detect a
      # different/larger face first in multi-face webcam frames; crop-first also
      # avoids re-running full-frame inference once for every frontend face.
      box = req.detectedFaceBox or {}
      if all(k in box for k in ("x", "y", "w", "h")):
          try:
              bx = float(box.get("x") or 0.0)
              by = float(box.get("y") or 0.0)
              bw = float(box.get("w") or 0.0)
              bh = float(box.get("h") or 0.0)
              pad = 1.5
              x1 = max(0, int(round((bx - bw * pad) * frame_w)))
              y1 = max(0, int(round((by - bh * pad) * frame_h)))
              x2 = min(frame_w, int(round((bx + bw * (1 + pad)) * frame_w)))
              y2 = min(frame_h, int(round((by + bh * (1 + pad)) * frame_h)))
              if x2 - x1 >= 80 and y2 - y1 >= 80:
                  crop = frame[y1:y2, x1:x2]
                  crop_faces = await asyncio.to_thread(_detect_uploaded_frame, crop, ":crop")
                  for f in crop_faces:
                      if len(f.get("bbox") or []) >= 4:
                          f["bbox"] = [
                              float(f["bbox"][0] + x1), float(f["bbox"][1] + y1),
                              float(f["bbox"][2] + x1), float(f["bbox"][3] + y1),
                          ]
                      if f.get("landmarks"):
                          f["landmarks"] = [[float(p[0] + x1), float(p[1] + y1)] for p in f["landmarks"]]
                  if crop_faces:
                      faces = crop_faces
                      crop_meta = {"x": x1, "y": y1, "w": x2 - x1, "h": y2 - y1}
                      debug_source_key = f"{source_key}:crop"
          except Exception:
              logger.exception("[identify-frame] crop retry failed")

      if not faces:
          faces = await asyncio.to_thread(_detect_uploaded_frame, frame)
    except Exception as exc:
      logger.exception("[identify-frame] production pipeline failed")
      raise HTTPException(500, {"error": "Recognition service error", "detail": str(exc)})

    debug = get_last_inference_debug(debug_source_key)
    enrollment_count = 0
    candidate_count = 0
    match_result = {"matches": [], "top_match": None}
    selected_face = None
    embedding_stats = _embedding_stats(None)

    db = _get_offline_db()
    match_tenant_id = req.tenant_id or "default"
    try:
        enrollment_count = db.enrolled_count(match_tenant_id)
        if enrollment_count == 0 and req.sourceType == "WEB_CAMERA" and match_tenant_id != "default":
            default_count = db.enrolled_count("default")
            if default_count > 0:
                logger.warning(
                    "[identify-frame] WEB_CAMERA tenant %s has no embeddings; falling back to default gallery (%s)",
                    match_tenant_id,
                    default_count,
                )
                match_tenant_id = "default"
                enrollment_count = default_count
        gallery = db._get_cached_embeddings(match_tenant_id) if hasattr(db, "_get_cached_embeddings") else []
        candidate_count = len(gallery)
    except Exception:
        logger.exception("[identify-frame] enrollment diagnostics failed")

    # Of the faces found, the browser's: only one that is the face in its box
    # (see face_boxes). The nearest face beside the box is not that face: a
    # box the browser put on a pattern next to someone's head took their name.
    candidates = faces
    asked = _asked_frame_box(req.detectedFaceBox, frame_w, frame_h)
    if faces and asked is not None:
        candidates = [f for f in faces if len(f.get("bbox") or []) >= 4 and same_face(asked, f["bbox"])]
    if candidates:
        selected_face = max(
            candidates,
            key=lambda f: _face_box_match_score(f, req.detectedFaceBox, frame_w, frame_h),
        )
        embedding = selected_face.get("embedding") or []
        embedding_stats = _embedding_stats(embedding)
        if embedding_stats["valid"]:
            match_result = db.identify(match_tenant_id, embedding, threshold, 5)

    top_match = match_result.get("top_match")
    final_decision = (
        "Match found" if top_match else
        "No valid face detected" if not faces else
        "No face where the browser's box is" if not candidates else
        "Face detected, but embedding failed" if not embedding_stats["valid"] else
        "No enrollments loaded" if enrollment_count == 0 else
        "No match above threshold"
    )

    diagnostics = {
        "sourceType": req.sourceType,
        "tenantId": req.tenant_id,
        "matchTenantId": match_tenant_id,
        "branchId": req.branch_id,
        "cameraId": req.camera_id,
        "enrollmentCount": enrollment_count,
        "detectionCount": len(faces),
        "selectedFaceBox": _normalize_bbox_for_debug(selected_face, frame_w, frame_h) if selected_face else None,
        "detectedFaceBox": req.detectedFaceBox,
        "serverCropRetry": crop_meta,
        "landmarksCount": len(selected_face.get("landmarks") or []) if selected_face else 0,
        "isMirrored": req.isMirrored,
        "mirrorPreviewOnly": req.mirrorPreviewOnly,
        "originalFrameSize": req.originalFrameSize or {"width": frame_w, "height": frame_h},
        "canvasFrameSize": {"width": frame_w, "height": frame_h},
        "displaySize": req.displaySize,
        "cropSize": None,
        "alignedFaceSize": "112x112",
        "embeddingLength": embedding_stats["length"],
        "embeddingNorm": embedding_stats["norm"],
        "embeddingNaNCount": embedding_stats["nanCount"],
        "matcherCandidateCount": candidate_count,
        "bestMatchName": top_match.get("display_name") if top_match else None,
        "bestMatchScore": top_match.get("confidence") if top_match else None,
        "threshold": threshold,
        "detectionThreshold": settings.detection_threshold,
        "recognitionThreshold": settings.recognition_threshold,
        "verificationThreshold": threshold,
        "modelName": "offline-onnx:w600k_r50",
        "finalDecision": final_decision,
        "lastVerificationError": None if top_match or faces else "No valid face detected",
        "pipelineStage": debug.get("lastModelStage"),
    }

    debug_images = selected_face.get("debugImages", {}) if selected_face else {}
    debug_images["capturedFrame"] = req.frameImage

    safe_faces = [
        {
            "bbox": f.get("bbox", []),
            "confidence": f.get("confidence", 0),
            "landmarks": f.get("landmarks", []),
            "embeddingLength": len(f.get("embedding") or []),
            "boxMatchScore": round(_face_box_match_score(f, req.detectedFaceBox, frame_w, frame_h), 6),
            "boxIou": round(_face_box_iou(f, req.detectedFaceBox, frame_w, frame_h), 6),
        }
        for f in faces
    ]

    return {
        "matches": match_result.get("matches", []),
        "top_match": top_match,
        "faces": safe_faces,
        "face": {
            "bbox": selected_face.get("bbox") if selected_face else None,
            "confidence": selected_face.get("confidence", 0) if selected_face else 0,
            "landmarks": selected_face.get("landmarks", []) if selected_face else [],
        },
        "enrollment_count": enrollment_count,
        "candidate_count": candidate_count,
        "diagnostics": diagnostics,
        "debugImages": debug_images,
    }


class VerifyRequest(BaseModel):
    tenant_id: str = "default"
    person_id: str
    embedding: list
    threshold: float = 0.48


@app.post("/api/verify")
async def verify_offline(req: VerifyRequest):
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")
    db = _get_offline_db()
    return db.verify(req.tenant_id, req.person_id, req.embedding, req.threshold)


# ── Event history ────────────────────────────────────────

@app.get("/api/events")
async def get_events(tenant_id: str = "default", limit: int = 100):
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")
    db = _get_offline_db()
    return db.get_events(tenant_id, limit)


@app.get("/api/verification-logs")
async def get_verification_logs(tenant_id: str = "default", limit: int = 100, offset: int = 0):
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")
    db = _get_offline_db()
    logs = db.get_verification_logs(tenant_id, limit)

    # Enrich with person display_name and map thumbnail_path → thumbnail_url
    for log in logs:
        if log.get("person_id"):
            person = db.get_person(log["person_id"])
            if person:
                log["person_name"] = person["display_name"]
                log["person_tags"] = json.loads(person.get("tags", "[]")) if isinstance(person.get("tags"), str) else (person.get("tags") or [])
        # Map thumbnail_path to thumbnail_url for frontend consumption
        tp = log.get("thumbnail_path")
        if tp:
            log["thumbnail_url"] = tp
        else:
            log["thumbnail_url"] = None
        # Expose tracking fields
        log["track_id"] = log.get("track_id")
        log["first_seen"] = log.get("first_seen")
        log["last_seen"] = log.get("last_seen")
        log["duration_seconds"] = log.get("duration_seconds", 0)
        log["frame_count"] = log.get("frame_count", 1)
        log["is_static"] = bool(log.get("is_static", 0))
    logger.info(f"[API] GET /api/verification-logs: {len(logs)} logs, with_thumbnails={sum(1 for l in logs if l.get('thumbnail_url'))}")
    return logs


@app.get("/api/events/{event_id}/thumbnail")
async def get_event_thumbnail(event_id: str):
    """Serve a persisted face thumbnail JPEG."""
    import os
    from fastapi.responses import FileResponse

    events_dir = os.environ.get("EVENTS_DIR", "/data/events")

    # Search for the file across tenant/camera dirs
    for root, dirs, files in os.walk(events_dir):
        fname = f"{event_id}.jpg"
        if fname in files:
            fpath = os.path.join(root, fname)
            return FileResponse(fpath, media_type="image/jpeg")

    raise HTTPException(404, "Thumbnail not found")


@app.get("/api/events/latest")
async def get_latest_events(camera_id: str = "", tenant_id: str = "default", limit: int = 10):
    """QA endpoint: returns last N events with thumbnail URLs."""
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")
    db = _get_offline_db()
    logs = db.get_verification_logs(tenant_id, limit)
    if camera_id:
        logs = [l for l in logs if l.get("camera_id") == camera_id]
    for log in logs:
        if log.get("thumbnail_path"):
            log["thumbnail_url"] = log["thumbnail_path"]
    return logs[:limit]


# ── Export / Import ──────────────────────────────────────

@app.get("/api/export")
async def export_data(tenant_id: str = "default"):
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")
    db = _get_offline_db()
    return db.export_persons(tenant_id)


@app.post("/api/import")
async def import_data(data: dict):
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")
    db = _get_offline_db()
    count = db.import_persons(data)
    return {"imported": count}


# ── Enrolled count ───────────────────────────────────────

@app.get("/api/enrolled-count")
async def enrolled_count(tenant_id: str = "default"):
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")
    db = _get_offline_db()
    return {"count": db.enrolled_count(tenant_id)}


# ── RTSP Test ────────────────────────────────────────────

class RtspTestRequest(BaseModel):
    rtsp_url: str
    timeout: int = 8


@app.post("/api/rtsp/test")
async def rtsp_test(req: RtspTestRequest):
    """Test an RTSP URL by attempting to open it with OpenCV."""
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")

    import cv2
    loop = asyncio.get_event_loop()

    def _test():
        cap = cv2.VideoCapture(req.rtsp_url, cv2.CAP_FFMPEG)
        cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
        if not cap.isOpened():
            return {"ok": False, "error": "Cannot open RTSP stream"}
        ret, frame = cap.read()
        if not ret:
            cap.release()
            return {"ok": False, "error": "Connected but failed to read frame"}
        h, w = frame.shape[:2]
        fps_val = cap.get(cv2.CAP_PROP_FPS)
        cap.release()
        return {"ok": True, "details": {"resolution": f"{w}x{h}", "fps": round(fps_val), "codec": "H.264"}}

    try:
        result = await asyncio.wait_for(
            loop.run_in_executor(None, _test),
            timeout=float(req.timeout)
        )
        return result
    except asyncio.TimeoutError:
        return {"ok": False, "error": f"Connection timed out after {req.timeout}s"}
    except Exception as e:
        return {"ok": False, "error": str(e)}


# ── ONVIF Scanner (direct, no gateway needed) ───────────

class OnvifScanRequest(BaseModel):
    mode: str = "fast"  # "fast" or "deep"


@app.post("/api/onvif/scan")
async def onvif_scan(req: OnvifScanRequest = OnvifScanRequest()):
    """Scan for ONVIF cameras directly from the inference server."""
    from .onvif_scanner import scan_onvif
    try:
        result = await asyncio.wait_for(scan_onvif(mode=req.mode), timeout=25.0)
        return result
    except asyncio.TimeoutError:
        logger.warning("[ONVIF] Scan endpoint timed out after 25s")
        return {"found": [], "interfaces": [], "elapsed_sec": 25, "mode": req.mode, "error": "scan_timeout"}


# ═══════════════════════════════════════════════════════════
# CAMERA WORKER LIFECYCLE + ALERTS (offline only)
# ═══════════════════════════════════════════════════════════

def _require_offline():
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")


def _camera_worker_status(cam: dict, stream_status: dict) -> dict:
    cid = cam["id"]
    s = stream_status.get(cid, {}) if stream_status else {}
    enabled = bool(cam.get("enabled", 1))
    alive = bool(s.get("alive"))
    if not enabled:
        worker_state = "DISABLED"
    elif alive:
        worker_state = "RUNNING"
    elif s.get("error"):
        worker_state = "ERROR"
    else:
        worker_state = "STOPPED"
    return {
        "camera_id": cid,
        "name": cam.get("name"),
        "enabled": enabled,
        "worker_state": worker_state,
        "stream_alive": alive,
        "last_frame_at": s.get("last_frame_at"),
        "fps": s.get("fps"),
        "last_error": s.get("error"),
        "restart_count": s.get("restart_count"),
    }


@app.get("/api/camera-workers/status")
async def camera_workers_status(tenant_id: str = "default"):
    _require_offline()
    db = _get_offline_db()
    from .rtsp_stream import stream_manager
    cams = db.list_cameras(tenant_id)
    stream_status = stream_manager.get_status()
    workers = [_camera_worker_status(c, stream_status) for c in cams]
    return {
        "workers": workers,
        "summary": {
            "total": len(workers),
            "enabled": sum(1 for w in workers if w["enabled"]),
            "running": sum(1 for w in workers if w["worker_state"] == "RUNNING"),
            "error": sum(1 for w in workers if w["worker_state"] == "ERROR"),
        },
    }


@app.post("/api/cameras/{camera_id}/enable")
async def enable_camera_worker(camera_id: str):
    _require_offline()
    db = _get_offline_db()
    cam = db.set_camera_enabled(camera_id, True)
    if not cam:
        raise HTTPException(404, "Camera not found")
    rtsp_url = cam.get("rtsp_url") or ""
    if rtsp_url:
        from html import unescape
        from .rtsp_stream import stream_manager
        stream_manager.start_stream(camera_id, unescape(rtsp_url), int(cam.get("fps") or 10))
        db.update_camera_status(camera_id, "ONLINE")
    logger.info(f"[Worker] Enabled camera {camera_id}")
    return {"ok": True, "camera": cam}


@app.post("/api/cameras/{camera_id}/disable")
async def disable_camera_worker(camera_id: str):
    _require_offline()
    db = _get_offline_db()
    cam = db.set_camera_enabled(camera_id, False)
    if not cam:
        raise HTTPException(404, "Camera not found")
    from .rtsp_stream import stream_manager
    stream_manager.stop_stream(camera_id)
    db.update_camera_status(camera_id, "OFFLINE")
    logger.info(f"[Worker] Disabled camera {camera_id}")
    return {"ok": True, "camera": cam}


@app.post("/api/cameras/{camera_id}/restart-worker")
async def restart_camera_worker(camera_id: str):
    _require_offline()
    db = _get_offline_db()
    cam = db.get_camera(camera_id)
    if not cam:
        raise HTTPException(404, "Camera not found")
    rtsp_url = cam.get("rtsp_url") or ""
    if not rtsp_url:
        raise HTTPException(400, "Camera has no rtsp_url")
    from html import unescape
    from .rtsp_stream import stream_manager
    stream_manager.stop_stream(camera_id)
    await asyncio.sleep(0.5)
    stream_manager.start_stream(camera_id, unescape(rtsp_url), int(cam.get("fps") or 10))
    db.update_camera_status(camera_id, "ONLINE")
    logger.info(f"[Worker] Restarted camera {camera_id}")
    return {"ok": True}


# ── Recognition events (alias view over verification_logs) ──
@app.get("/api/recognition-events")
async def list_recognition_events(tenant_id: str = "default", limit: int = 100):
    _require_offline()
    db = _get_offline_db()
    rows = db.get_verification_logs(tenant_id, limit=limit)
    out = []
    for r in rows:
        meta = {}
        try:
            meta = json.loads(r.get("metadata") or "{}")
        except Exception:
            pass
        out.append({
            "id": r["id"],
            "tenant_id": r["tenant_id"],
            "camera_id": r.get("camera_id"),
            "person_id": r.get("person_id"),
            "confidence": r.get("confidence"),
            "matched": bool(r.get("matched")),
            "track_id": r.get("track_id"),
            "thumbnail_url": r.get("thumbnail_path"),
            "first_seen": r.get("first_seen"),
            "last_seen": r.get("last_seen"),
            "duration_seconds": r.get("duration_seconds"),
            "frame_count": r.get("frame_count"),
            "is_static": bool(r.get("is_static")),
            "created_at": r.get("created_at"),
            "metadata": meta,
        })
    return {"events": out, "count": len(out)}


@app.get("/api/recognition-events/{event_id}")
async def get_recognition_event(event_id: str):
    _require_offline()
    db = _get_offline_db()
    conn = db._connect()
    try:
        row = conn.execute("SELECT * FROM verification_logs WHERE id = ?", (event_id,)).fetchone()
    finally:
        conn.close()
    if not row:
        raise HTTPException(404, "Event not found")
    return dict(row)


# ── Alert rules ─────────────────────────────────────────

class AlertRulesRequest(BaseModel):
    enabled: bool = True
    camera_ids: list[str] = []
    categories: list[str] = ["employee", "customer", "vip", "shoplifter", "unknown", "watchlist"]
    min_confidence: float = 0.6
    cooldown_seconds: int = 300
    quiet_hours_start: str = ""
    quiet_hours_end: str = ""
    channels: dict = {}


@app.get("/api/alert-rules")
async def get_alert_rules(tenant_id: str = "default"):
    _require_offline()
    db = _get_offline_db()
    rules = db.get_alert_rules(tenant_id)
    # Mask secret-looking fields when returning
    channels = rules.get("channels") or {}
    masked = {}
    for k, v in channels.items():
        if isinstance(v, dict):
            masked[k] = {kk: ("***" if kk in {"smtp_password", "meta_token"} and vv else vv)
                         for kk, vv in v.items()}
        else:
            masked[k] = v
    rules["channels"] = masked
    return rules


@app.put("/api/alert-rules")
async def put_alert_rules(req: AlertRulesRequest, tenant_id: str = "default"):
    _require_offline()
    db = _get_offline_db()
    # Preserve existing secret values when caller sent the masked placeholder
    existing = db.get_alert_rules(tenant_id)
    existing_ch = existing.get("channels") or {}
    incoming_ch = req.channels or {}
    for ch_name, cfg in incoming_ch.items():
        if not isinstance(cfg, dict):
            continue
        ex = existing_ch.get(ch_name) or {}
        for secret_key in ("smtp_password", "meta_token"):
            if cfg.get(secret_key) in (None, "", "***") and ex.get(secret_key):
                cfg[secret_key] = ex[secret_key]
    saved = db.upsert_alert_rules(tenant_id, {
        "enabled": req.enabled,
        "camera_ids": req.camera_ids,
        "categories": req.categories,
        "min_confidence": req.min_confidence,
        "cooldown_seconds": req.cooldown_seconds,
        "quiet_hours_start": req.quiet_hours_start,
        "quiet_hours_end": req.quiet_hours_end,
        "channels": incoming_ch,
    })
    # Re-mask before returning
    ch = saved.get("channels") or {}
    saved["channels"] = {
        k: ({kk: ("***" if kk in {"smtp_password", "meta_token"} and vv else vv) for kk, vv in v.items()} if isinstance(v, dict) else v)
        for k, v in ch.items()
    }
    return saved


class AlertTestRequest(BaseModel):
    channel: str
    tenant_id: str = "default"


@app.post("/api/alerts/test")
async def test_alert(req: AlertTestRequest):
    _require_offline()
    if req.channel not in {"email", "discord", "whatsapp"}:
        raise HTTPException(400, "channel must be one of email|discord|whatsapp")
    db = _get_offline_db()
    from . import alerting as _alerting
    try:
        return await _alerting.send_test_alert(db, req.channel, req.tenant_id)
    except Exception as e:
        logger.exception("[Alerts] test send failed")
        raise HTTPException(400, f"Test failed: {e}")


@app.get("/api/alerts/logs")
async def alerts_logs(tenant_id: str = "default", limit: int = 100):
    _require_offline()
    db = _get_offline_db()
    return {
        "jobs": db.list_alert_jobs(tenant_id, limit=limit),
        "deliveries": db.list_alert_delivery_logs(tenant_id, limit=limit),
    }


@app.get("/api/health/full")
async def health_full():
    """Aggregate health: pipeline, alert dispatcher, workers."""
    info = await health()
    info["pipeline_running"] = bool(_pipeline_task and not _pipeline_task.done())
    info["alert_dispatcher_running"] = bool(_alert_dispatcher_task and not _alert_dispatcher_task.done())
    if settings.offline_mode:
        try:
            info["workers"] = (await camera_workers_status())["summary"]
        except Exception:
            info["workers"] = {}
    return info


@app.get("/api/onvif/scan")
async def onvif_scan_get(mode: str = "fast"):
    """GET version for easy testing."""
    from .onvif_scanner import scan_onvif
    try:
        result = await asyncio.wait_for(scan_onvif(mode=mode), timeout=25.0)
        return result
    except asyncio.TimeoutError:
        logger.warning("[ONVIF] Scan endpoint timed out after 25s")
        return {"found": [], "interfaces": [], "elapsed_sec": 25, "mode": mode, "error": "scan_timeout"}
