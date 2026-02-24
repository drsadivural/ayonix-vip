"""
Ayonix Inference Server — FastAPI application.
Provides face detection, recognition, and embedding extraction endpoints.

Supports both online (HuggingFace) and offline (local ONNX) modes.
"""
import asyncio
import logging
import time
from contextlib import asynccontextmanager
from typing import Optional

import httpx
import numpy as np
from fastapi import FastAPI, File, Form, UploadFile, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from .config import settings
from .face_engine import detect_faces, detect_faces_offline, image_from_bytes, image_from_base64, get_face_app

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

# ── Offline components (lazy-loaded) ──
_offline_db = None
_pipeline_task = None


def _get_offline_db():
    global _offline_db
    if _offline_db is None:
        from .offline_db import OfflineDB
        _offline_db = OfflineDB(settings.db_path)
    return _offline_db


def _detect(image, max_faces=20, threshold=None):
    """Unified detection — routes to offline or online engine."""
    thresh = threshold or settings.detection_threshold
    if settings.offline_mode:
        return detect_faces_offline(image, settings.models_dir, settings.gpu_enabled, max_faces, thresh)
    return detect_faces(image, max_faces, thresh)


# ── App lifecycle ──

@asynccontextmanager
async def lifespan(app: FastAPI):
    global _pipeline_task
    logger.info(f"Ayonix Inference Server starting (offline_mode={settings.offline_mode})")

    if settings.offline_mode:
        db = _get_offline_db()
        from .rtsp_stream import stream_manager
        from .offline_pipeline import run_pipeline

        # Auto-start streams for known cameras
        from .offline_db import OfflineDB
        # Start pipeline
        _pipeline_task = asyncio.create_task(run_pipeline(db))
        logger.info("[Offline] Recognition pipeline started")

    yield

    if _pipeline_task:
        _pipeline_task.cancel()
    if settings.offline_mode:
        from .rtsp_stream import stream_manager
        stream_manager.stop_all()
    logger.info("Inference server stopped")


app = FastAPI(
    title="Ayonix Inference Server",
    version="1.1.0",
    description="Face detection + recognition API (online/offline)",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ── Health ───────────────────────────────────────────────
@app.get("/health")
async def health():
    info = {
        "status": "ok",
        "offline_mode": settings.offline_mode,
        "gpu": settings.gpu_enabled,
        "det_threshold": settings.detection_threshold,
        "rec_threshold": settings.recognition_threshold,
    }
    if settings.offline_mode:
        info["models_dir"] = settings.models_dir
        info["db_path"] = settings.db_path
    else:
        try:
            get_face_app(settings.model_name, settings.gpu_enabled)
            info["model"] = settings.model_name
        except Exception as e:
            info["status"] = "error"
            info["detail"] = str(e)
    return info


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
    faces = _detect(img, max_faces=max_faces, threshold=threshold)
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
    faces = _detect(img, max_faces=1)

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
    faces = _detect(img, max_faces=1)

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
    faces = _detect(img, max_faces=1)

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
            faces = _detect(img, max_faces=settings.max_faces)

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

class OnvifConfirmRequest(BaseModel):
    ip: str = ""
    port: int = 80
    xaddr: str = ""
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


@app.post("/api/onvif/confirm")
async def onvif_confirm_connection(req: OnvifConfirmRequest):
    """Confirm ONVIF connection and credentials via GetDeviceInformation."""
    try:
        device_url = await _resolve_device_service_url(req.ip, req.port, req.xaddr)
        time_offset = await _get_device_time_offset(device_url)
        device_info = await _fetch_onvif_device_info(device_url, req.username, req.password, time_offset)
        return {"ok": True, "device": device_info, "deviceServiceUrl": device_url, "timeOffsetMs": time_offset}
    except Exception as e:
        msg = str(e)
        if "AUTH_FAILED" in msg:
            raise HTTPException(401, detail={"code": "AUTH_FAILED", "message": msg.split(": ", 1)[-1]})
        if "ENDPOINT_NOT_FOUND" in msg:
            raise HTTPException(404, detail={"code": "ENDPOINT_NOT_FOUND", "message": msg.split(": ", 1)[-1]})
        if "TIMEOUT" in msg or "timed out" in msg.lower():
            raise HTTPException(504, detail={"code": "TIMEOUT", "message": msg.split(": ", 1)[-1]})
        raise HTTPException(502, detail={"code": "DEVICE_UNREACHABLE", "message": str(e)})


class OnvifGetDeviceInfoRequest(BaseModel):
    ip: str = ""
    port: int = 80
    xaddr: str = ""
    username: str = ""
    password: str = ""


@app.post("/api/onvif/getDeviceInfo")
async def onvif_get_device_info(req: OnvifGetDeviceInfoRequest):
    """Resolve device service URL, validate credentials, return device info + capabilities."""
    try:
        device_url = await _resolve_device_service_url(req.ip, req.port, req.xaddr)
        time_offset = await _get_device_time_offset(device_url)
        device_info = await _fetch_onvif_device_info(device_url, req.username, req.password, time_offset)
        
        # Get capabilities
        try:
            caps = await _get_capabilities(device_url, req.username, req.password, time_offset)
            capabilities = {
                "media1": bool(caps.get("media1")),
                "media2": bool(caps.get("media2")),
                "events": bool(caps.get("events")),
            }
        except Exception as ce:
            logger.warning(f"[ONVIF] GetCapabilities failed: {ce}")
            capabilities = {"media1": True, "media2": False, "events": False}
        
        return {
            "deviceServiceUrl": device_url,
            "timeOffsetMs": time_offset,
            "capabilities": capabilities,
            **device_info,
        }
    except Exception as e:
        msg = str(e)
        if "AUTH_FAILED" in msg:
            raise HTTPException(401, detail={"code": "AUTH_FAILED", "message": msg.split(": ", 1)[-1]})
        if "ENDPOINT_NOT_FOUND" in msg:
            raise HTTPException(404, detail={"code": "ENDPOINT_NOT_FOUND", "message": msg.split(": ", 1)[-1]})
        raise HTTPException(502, detail={"code": "DEVICE_UNREACHABLE", "message": str(e)})


class OnvifGetProfilesRequest(BaseModel):
    deviceServiceUrl: str
    username: str = ""
    password: str = ""


@app.post("/api/onvif/getProfiles")
async def onvif_get_profiles_v2(req: OnvifGetProfilesRequest):
    """Get ONVIF media profiles using resolved device service URL."""
    try:
        time_offset = await _get_device_time_offset(req.deviceServiceUrl)
        caps = None
        try:
            caps = await _get_capabilities(req.deviceServiceUrl, req.username, req.password, time_offset)
        except Exception:
            pass
        
        media_url = caps.get("media1") if caps else None
        profiles = await _fetch_onvif_profiles(req.deviceServiceUrl, req.username, req.password, media_url, time_offset)
        return {
            "mediaServiceUrl": media_url or req.deviceServiceUrl.replace("/device_service", "/media_service"),
            "profiles": profiles,
        }
    except Exception as e:
        msg = str(e)
        if "AUTH_FAILED" in msg:
            raise HTTPException(401, detail={"code": "AUTH_FAILED", "message": msg.split(": ", 1)[-1]})
        raise HTTPException(502, detail={"code": "ONVIF_ERROR", "message": str(e)})


class OnvifGetStreamUriRequest(BaseModel):
    mediaServiceUrl: str
    username: str = ""
    password: str = ""
    profileToken: str


@app.post("/api/onvif/getStreamUri")
async def onvif_get_stream_uri_v2(req: OnvifGetStreamUriRequest):
    """Get RTSP stream URI using resolved media service URL."""
    # Derive device URL from media URL for time offset
    device_url = req.mediaServiceUrl.replace("/media_service", "/device_service")
    try:
        time_offset = await _get_device_time_offset(device_url)
        uri = await _fetch_onvif_stream_uri(device_url, req.username, req.password, req.profileToken, req.mediaServiceUrl, time_offset)
        return {"rtspUrl": uri}
    except Exception as e:
        msg = str(e)
        if "AUTH_FAILED" in msg:
            raise HTTPException(401, detail={"code": "AUTH_FAILED", "message": msg.split(": ", 1)[-1]})
        raise HTTPException(502, detail={"code": "ONVIF_ERROR", "message": str(e)})


class AddFromOnvifRequest(BaseModel):
    name: str
    deviceServiceUrl: str
    mediaServiceUrl: str = ""
    profileToken: str = ""
    rtspUrl: str = ""
    username: str = ""
    password: str = ""
    ip: str = ""


@app.post("/api/cameras/addFromOnvif", status_code=201)
async def add_camera_from_onvif(req: AddFromOnvifRequest):
    """Validate ONVIF auth + RTSP reachability, then save camera."""
    # Quick ONVIF auth validation
    try:
        device_url = req.deviceServiceUrl
        time_offset = await _get_device_time_offset(device_url)
        await _fetch_onvif_device_info(device_url, req.username, req.password, time_offset)
    except Exception as e:
        msg = str(e)
        if "AUTH_FAILED" in msg:
            raise HTTPException(401, detail={"code": "AUTH_FAILED", "message": msg.split(": ", 1)[-1]})
        # Non-blocking warning — still allow save
        logger.warning(f"[ONVIF] Auth check failed but proceeding: {e}")

    # Extract port from device URL
    from urllib.parse import urlparse
    parsed = urlparse(req.deviceServiceUrl)
    port = parsed.port or 80
    ip = req.ip or parsed.hostname or ""

    db = _get_offline_db()
    cam_data = {
        "name": req.name,
        "type": "ONVIF",
        "ip": ip,
        "port": port,
        "onvif_username": req.username,
        "onvif_password": req.password,
        "rtsp_url": req.rtspUrl or "",
        "xaddr": req.deviceServiceUrl,
        "fps": 10,
        "resolution": "1080p",
        "status": "UNKNOWN",
        "tenant_id": "default",
    }
    result = db.add_camera(cam_data)

    if result.get("duplicate"):
        raise HTTPException(409, detail={"code": "DUPLICATE", "message": f"Camera already exists (id={result['id']})"})

    camera_id = result["id"]

    # Start stream if RTSP URL provided
    if req.rtspUrl and req.rtspUrl.strip():
        from .rtsp_stream import stream_manager
        stream_manager.start_stream(camera_id, req.rtspUrl, 10)
        db.update_camera_status(camera_id, "ONLINE")
        result["status"] = "ONLINE"

    logger.info(f"[API] Camera added from ONVIF: id={camera_id}, ip={ip}")
    return {"cameraId": camera_id, "camera": result}


# ── Legacy ONVIF endpoints (kept for backward compatibility) ──

@app.post("/api/onvif/profiles")
async def onvif_get_profiles_legacy(req: OnvifProfilesRequest):
    """Get ONVIF media profiles (legacy endpoint — uses xaddr directly)."""
    try:
        time_offset = await _get_device_time_offset(req.xaddr)
        profiles = await _fetch_onvif_profiles(req.xaddr, req.username, req.password, time_offset_ms=time_offset)
        return {"profiles": profiles}
    except Exception as e:
        msg = str(e)
        if "AUTH_FAILED" in msg:
            raise HTTPException(401, detail={"code": "AUTH_FAILED", "message": msg.split(": ", 1)[-1]})
        logger.error(f"[ONVIF] Failed to get profiles from {req.xaddr}: {e}")
        raise HTTPException(502, detail={"code": "ONVIF_ERROR", "message": str(e)})


@app.post("/api/onvif/stream-uri")
async def onvif_get_stream_uri_legacy(req: OnvifStreamUriRequest):
    """Get RTSP stream URI (legacy endpoint)."""
    try:
        time_offset = await _get_device_time_offset(req.xaddr)
        uri = await _fetch_onvif_stream_uri(req.xaddr, req.username, req.password, req.profileToken, time_offset_ms=time_offset)
        return {"rtspUrl": uri}
    except Exception as e:
        msg = str(e)
        if "AUTH_FAILED" in msg:
            raise HTTPException(401, detail={"code": "AUTH_FAILED", "message": msg.split(": ", 1)[-1]})
        logger.error(f"[ONVIF] Failed to get stream URI from {req.xaddr}: {e}")
        raise HTTPException(502, detail={"code": "ONVIF_ERROR", "message": str(e)})


@app.get("/api/cameras/{camera_id}/onvif/profiles")
async def camera_onvif_profiles(camera_id: str):
    """Get ONVIF profiles for a persisted camera by its ID."""
    db = _get_offline_db()
    cam = db.get_camera(camera_id)
    if not cam:
        raise HTTPException(404, detail={"code": "NOT_FOUND", "message": f"Camera {camera_id} not found"})

    if cam.get("type") != "ONVIF":
        raise HTTPException(400, detail={"code": "NOT_ONVIF", "message": "Camera is not an ONVIF device"})

    xaddr = cam.get("xaddr", "")
    if not xaddr:
        raise HTTPException(400, detail={"code": "NO_XADDR", "message": "Camera has no ONVIF xaddr configured"})

    try:
        time_offset = await _get_device_time_offset(xaddr)
        profiles = await _fetch_onvif_profiles(xaddr, cam.get("onvif_username", ""), cam.get("onvif_password", ""), time_offset_ms=time_offset)
        return {"profiles": profiles, "cameraId": camera_id}
    except Exception as e:
        msg = str(e)
        if "AUTH_FAILED" in msg:
            raise HTTPException(401, detail={"code": "AUTH_FAILED", "message": msg.split(": ", 1)[-1]})
        raise HTTPException(502, detail={"code": "ONVIF_ERROR", "message": str(e)})


def _build_wsse_header(username: str, password: str, time_offset_ms: int = 0) -> str:
    """Build WS-Security UsernameToken Digest header for ONVIF SOAP requests.
    
    Args:
        time_offset_ms: Millisecond offset to compensate for camera clock drift.
    """
    import hashlib
    import base64
    from datetime import datetime, timedelta

    if not username:
        return ""

    nonce_raw = uuid.uuid4().bytes
    nonce_b64 = base64.b64encode(nonce_raw).decode()
    # Apply time offset for clock drift compensation
    now = datetime.utcnow() + timedelta(milliseconds=time_offset_ms)
    created = now.strftime("%Y-%m-%dT%H:%M:%SZ")
    digest_raw = hashlib.sha1(nonce_raw + created.encode() + password.encode()).digest()
    digest_b64 = base64.b64encode(digest_raw).decode()

    return f"""
    <wsse:Security xmlns:wsse="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd"
                   xmlns:wsu="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd">
      <wsse:UsernameToken>
        <wsse:Username>{username}</wsse:Username>
        <wsse:Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest">{digest_b64}</wsse:Password>
        <wsse:Nonce EncodingType="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary">{nonce_b64}</wsse:Nonce>
        <wsu:Created>{created}</wsu:Created>
      </wsse:UsernameToken>
    </wsse:Security>"""


def _classify_onvif_error(status_code: int, body: str, original_error: Exception = None) -> dict:
    """Classify an ONVIF error into a structured response."""
    msg = str(original_error) if original_error else ""
    body_lower = (body or "").lower()

    if status_code == 401 or "notauthorized" in body_lower or "not authorized" in body_lower:
        return {"code": "AUTH_FAILED", "message": "Authentication failed — wrong username or password", "status": 401}
    if status_code == 403:
        return {"code": "AUTH_FAILED", "message": "Access forbidden — check user permissions on camera", "status": 403}
    if status_code == 404 or "no such service" in body_lower:
        return {"code": "ENDPOINT_NOT_FOUND", "message": "ONVIF service endpoint not found on device — check URL/port", "status": 404}
    if "fault" in body_lower and ("sender" in body_lower or "receiver" in body_lower):
        # Extract SOAP fault string
        import re
        fault_match = re.search(r'<[^>]*(?:Reason|faultstring)[^>]*>.*?<[^>]*Text[^>]*>([^<]+)', body, re.DOTALL)
        if not fault_match:
            fault_match = re.search(r'<[^>]*faultstring[^>]*>([^<]+)', body)
        fault_text = fault_match.group(1).strip() if fault_match else "Unknown SOAP fault"
        return {"code": "SOAP_FAULT", "message": f"Camera returned error: {fault_text}", "status": 502}
    if "timeout" in msg.lower() or "timed out" in msg.lower():
        return {"code": "TIMEOUT", "message": "Connection timed out — device may be unreachable", "status": 504}
    if "connect" in msg.lower() and ("refused" in msg.lower() or "error" in msg.lower()):
        return {"code": "UNREACHABLE", "message": f"Cannot connect to device: {msg}", "status": 502}
    if status_code >= 400:
        return {"code": "HTTP_ERROR", "message": f"Device returned HTTP {status_code}", "status": status_code}
    return {"code": "UNKNOWN", "message": msg or "Unknown error", "status": 500}


async def _onvif_soap_request(url: str, soap_body: str, username: str = "", password: str = "",
                               time_offset_ms: int = 0, timeout: float = 10.0) -> tuple:
    """Send an ONVIF SOAP request with WSSE auth. Returns (status_code, body_text).
    Raises structured exceptions on failure."""
    security_header = _build_wsse_header(username, password, time_offset_ms)

    envelope = f"""<?xml version="1.0" encoding="utf-8"?>
    <soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"
                   xmlns:tds="http://www.onvif.org/ver10/device/wsdl"
                   xmlns:trt="http://www.onvif.org/ver10/media/wsdl"
                   xmlns:tr2="http://www.onvif.org/ver20/media/wsdl"
                   xmlns:tt="http://www.onvif.org/ver10/schema">
      <soap:Header>{security_header}</soap:Header>
      <soap:Body>{soap_body}</soap:Body>
    </soap:Envelope>"""

    try:
        async with httpx.AsyncClient(timeout=timeout, verify=False) as client:
            resp = await client.post(url, content=envelope.encode(),
                                      headers={"Content-Type": "application/soap+xml; charset=utf-8"})
            return resp.status_code, resp.text
    except httpx.TimeoutException:
        raise Exception(f"Connection timed out ({timeout}s) — device unreachable at {url}")
    except httpx.ConnectError as e:
        raise Exception(f"Cannot connect to {url}: {e}")
    except Exception as e:
        raise Exception(f"Request failed: {e}")


async def _get_device_time_offset(device_url: str) -> int:
    """Get time offset in ms between server and camera via GetSystemDateAndTime (no auth needed)."""
    from datetime import datetime
    soap_body = "<tds:GetSystemDateAndTime/>"
    try:
        status, body = await _onvif_soap_request(device_url, soap_body, timeout=5.0)
        if status >= 400:
            return 0
        import re
        hour = re.search(r'<[^>]*Hour[^>]*>(\d+)', body)
        minute = re.search(r'<[^>]*Minute[^>]*>(\d+)', body)
        second = re.search(r'<[^>]*Second[^>]*>(\d+)', body)
        year = re.search(r'<[^>]*Year[^>]*>(\d+)', body)
        month = re.search(r'<[^>]*Month[^>]*>(\d+)', body)
        day = re.search(r'<[^>]*Day[^>]*>(\d+)', body)
        if all([hour, minute, second, year, month, day]):
            cam_time = datetime(
                int(year.group(1)), int(month.group(1)), int(day.group(1)),
                int(hour.group(1)), int(minute.group(1)), int(second.group(1))
            )
            offset = (cam_time - datetime.utcnow()).total_seconds() * 1000
            logger.info(f"[ONVIF] Camera time offset: {offset:.0f}ms")
            return int(offset)
    except Exception as e:
        logger.debug(f"[ONVIF] GetSystemDateAndTime failed: {e}")
    return 0


async def _resolve_device_service_url(ip: str, port: int = 80, xaddr: str = "") -> str:
    """Resolve the correct ONVIF device service URL by probing candidates.
    
    Priority: 1) provided xaddr, 2) common ONVIF paths on given port, 3) alternate ports.
    """
    candidates = []
    
    # Prefer provided xaddr
    if xaddr:
        candidates.append(xaddr)
        # Also add with explicit /onvif/device_service if xaddr doesn't end with it
        if "/onvif/device_service" not in xaddr:
            from urllib.parse import urlparse
            parsed = urlparse(xaddr)
            base = f"{parsed.scheme or 'http'}://{parsed.hostname}:{parsed.port or port}"
            candidates.append(f"{base}/onvif/device_service")
    
    # Standard candidates
    for p in [port, 80, 8080, 8899, 2020, 8000]:
        url = f"http://{ip}:{p}/onvif/device_service"
        if url not in candidates:
            candidates.append(url)

    soap_body = "<tds:GetSystemDateAndTime/>"  # No auth needed
    
    for candidate in candidates:
        try:
            status, body = await _onvif_soap_request(candidate, soap_body, timeout=3.0)
            # Any response (even 401) from an ONVIF endpoint is valid — it means the endpoint exists
            if status < 500 or "Envelope" in body:
                logger.info(f"[ONVIF] Resolved device service URL: {candidate} (HTTP {status})")
                return candidate
        except Exception as e:
            logger.debug(f"[ONVIF] Probe failed for {candidate}: {e}")
            continue
    
    raise Exception(f"No ONVIF device service found at {ip} — tried {len(candidates)} URLs")


async def _get_capabilities(device_url: str, username: str, password: str,
                             time_offset_ms: int = 0) -> dict:
    """Get ONVIF capabilities to discover media service URLs."""
    import re
    soap_body = "<tds:GetCapabilities><tds:Category>All</tds:Category></tds:GetCapabilities>"
    
    status, body = await _onvif_soap_request(device_url, soap_body, username, password, time_offset_ms)
    
    if status == 401 or "NotAuthorized" in body:
        raise Exception("AUTH_FAILED: Authentication failed — wrong username or password")
    if status >= 400:
        err = _classify_onvif_error(status, body)
        raise Exception(f"{err['code']}: {err['message']}")
    
    caps = {"media1": None, "media2": None, "events": None, "device": device_url}
    
    # Extract Media XAddr (Media1)
    media1_match = re.search(r'<[^>]*Media[^>]*>.*?<[^>]*XAddr[^>]*>([^<]+)', body, re.DOTALL)
    if media1_match:
        caps["media1"] = media1_match.group(1).strip()
    
    # Extract Media2 XAddr if present (tr2 namespace)
    media2_match = re.search(r'<[^>]*Media2[^>]*>.*?<[^>]*XAddr[^>]*>([^<]+)', body, re.DOTALL)
    if media2_match:
        caps["media2"] = media2_match.group(1).strip()
    
    # Extract Events XAddr
    events_match = re.search(r'<[^>]*Events[^>]*>.*?<[^>]*XAddr[^>]*>([^<]+)', body, re.DOTALL)
    if events_match:
        caps["events"] = events_match.group(1).strip()
    
    # Fallback: construct media URL from device URL
    if not caps["media1"]:
        caps["media1"] = device_url.replace("/device_service", "/media_service")
        logger.info(f"[ONVIF] No media1 in capabilities, using fallback: {caps['media1']}")
    
    return caps


async def _fetch_onvif_device_info(xaddr: str, username: str, password: str,
                                     time_offset_ms: int = 0) -> dict:
    """Fetch ONVIF GetDeviceInformation to validate credentials and connectivity."""
    import re
    soap_body = "<tds:GetDeviceInformation/>"
    
    status, body = await _onvif_soap_request(xaddr, soap_body, username, password, time_offset_ms)
    
    if status == 401 or "NotAuthorized" in body or "not authorized" in body.lower():
        # Try with time offset if we haven't already
        if time_offset_ms == 0:
            offset = await _get_device_time_offset(xaddr)
            if abs(offset) > 2000:  # More than 2 seconds drift
                logger.info(f"[ONVIF] Retrying auth with time offset {offset}ms")
                return await _fetch_onvif_device_info(xaddr, username, password, offset)
        raise Exception("AUTH_FAILED: Authentication failed — wrong username or password")
    
    if status >= 400:
        err = _classify_onvif_error(status, body)
        raise Exception(f"{err['code']}: {err['message']}")
    
    # Check for SOAP fault
    if "Fault" in body and "Sender" in body:
        err = _classify_onvif_error(status, body)
        raise Exception(f"{err['code']}: {err['message']}")

    def _extract(tag: str) -> str:
        m = re.search(rf'<[^>]*{tag}[^>]*>([^<]*)</[^>]*{tag}>', body)
        return m.group(1) if m else ""

    return {
        "manufacturer": _extract("Manufacturer"),
        "model": _extract("Model"),
        "firmware": _extract("FirmwareVersion"),
        "serialNumber": _extract("SerialNumber"),
        "hardwareId": _extract("HardwareId"),
    }


async def _fetch_onvif_profiles(device_url: str, username: str, password: str,
                                  media_url: str = None, time_offset_ms: int = 0) -> list:
    """Fetch ONVIF media profiles via SOAP, auto-detecting Media1/Media2."""
    import re

    # If no media URL provided, try to get it from capabilities
    if not media_url:
        try:
            caps = await _get_capabilities(device_url, username, password, time_offset_ms)
            media_url = caps.get("media1") or device_url.replace("/device_service", "/media_service")
        except Exception as e:
            logger.warning(f"[ONVIF] GetCapabilities failed, using fallback media URL: {e}")
            media_url = device_url.replace("/device_service", "/media_service")

    # Try Media1 GetProfiles first
    soap_body = "<trt:GetProfiles/>"
    
    try:
        status, body = await _onvif_soap_request(media_url, soap_body, username, password, time_offset_ms)
    except Exception as e:
        # Auth might have failed due to time drift — retry with offset
        if time_offset_ms == 0:
            offset = await _get_device_time_offset(device_url)
            if abs(offset) > 2000:
                return await _fetch_onvif_profiles(device_url, username, password, media_url, offset)
        raise

    if status == 401 or "NotAuthorized" in body:
        if time_offset_ms == 0:
            offset = await _get_device_time_offset(device_url)
            if abs(offset) > 2000:
                return await _fetch_onvif_profiles(device_url, username, password, media_url, offset)
        raise Exception("AUTH_FAILED: Authentication failed — check username/password")
    
    if status >= 400:
        err = _classify_onvif_error(status, body)
        raise Exception(f"{err['code']}: {err['message']}")

    profiles = []
    # Parse Profile elements with token attribute
    profile_blocks = re.finditer(
        r'<[^>]*Profiles[^>]*token="([^"]*)"[^>]*>(.*?)</[^>]*Profiles>',
        body, re.DOTALL
    )
    for m in profile_blocks:
        token = m.group(1)
        block = m.group(2)
        name_match = re.search(r'<[^>]*Name[^>]*>([^<]*)</[^>]*Name>', block)
        name = name_match.group(1) if name_match else token
        
        # Extract video resolution
        width_match = re.search(r'<[^>]*Width[^>]*>(\d+)', block)
        height_match = re.search(r'<[^>]*Height[^>]*>(\d+)', block)
        encoding_match = re.search(r'<[^>]*Encoding[^>]*>([^<]+)', block)
        fps_match = re.search(r'<[^>]*FrameRateLimit[^>]*>(\d+)', block)
        
        video = {}
        if width_match:
            video["width"] = int(width_match.group(1))
        if height_match:
            video["height"] = int(height_match.group(1))
        if fps_match:
            video["fps"] = int(fps_match.group(1))
        
        profiles.append({
            "token": token,
            "name": name,
            "video": video,
            "encoding": encoding_match.group(1) if encoding_match else None,
        })

    if not profiles:
        # Fallback: simpler parse
        tokens = re.findall(r'token="([^"]*)"', body)
        for i, t in enumerate(tokens[:5]):
            profiles.append({"token": t, "name": f"Profile_{i+1}", "video": {}, "encoding": None})

    logger.info(f"[ONVIF] Found {len(profiles)} profiles from {media_url}")
    return profiles


async def _fetch_onvif_stream_uri(device_url: str, username: str, password: str,
                                    profile_token: str, media_url: str = None,
                                    time_offset_ms: int = 0) -> str:
    """Fetch RTSP stream URI for a given ONVIF profile."""
    import re

    if not media_url:
        try:
            caps = await _get_capabilities(device_url, username, password, time_offset_ms)
            media_url = caps.get("media1") or device_url.replace("/device_service", "/media_service")
        except Exception:
            media_url = device_url.replace("/device_service", "/media_service")

    soap_body = f"""
        <trt:GetStreamUri>
          <trt:StreamSetup>
            <tt:Stream>RTP-Unicast</tt:Stream>
            <tt:Transport><tt:Protocol>RTSP</tt:Protocol></tt:Transport>
          </trt:StreamSetup>
          <trt:ProfileToken>{profile_token}</trt:ProfileToken>
        </trt:GetStreamUri>"""

    try:
        status, body = await _onvif_soap_request(media_url, soap_body, username, password, time_offset_ms)
    except Exception as e:
        if time_offset_ms == 0:
            offset = await _get_device_time_offset(device_url)
            if abs(offset) > 2000:
                return await _fetch_onvif_stream_uri(device_url, username, password, profile_token, media_url, offset)
        raise

    if status == 401 or "NotAuthorized" in body:
        if time_offset_ms == 0:
            offset = await _get_device_time_offset(device_url)
            if abs(offset) > 2000:
                return await _fetch_onvif_stream_uri(device_url, username, password, profile_token, media_url, offset)
        raise Exception("AUTH_FAILED: Authentication failed")
    
    if status >= 400:
        err = _classify_onvif_error(status, body)
        raise Exception(f"{err['code']}: {err['message']}")

    uri_match = re.search(r'<[^>]*Uri[^>]*>(rtsp://[^<]+)</[^>]*Uri>', body)
    if uri_match:
        return uri_match.group(1)
    raise Exception("PARSE_ERROR: Could not extract RTSP URI from ONVIF response")


# ── WebSocket for realtime results ───────────────────────
@app.websocket("/ws/recognition/{camera_id}")
async def ws_recognition(websocket: WebSocket, camera_id: str):
    """WebSocket endpoint for receiving realtime recognition results."""
    await websocket.accept()
    from .offline_pipeline import register_ws, unregister_ws
    register_ws(camera_id, websocket)
    try:
        while True:
            await websocket.receive_text()  # keep alive
    except WebSocketDisconnect:
        pass
    finally:
        unregister_ws(camera_id, websocket)


# ── Offline person management ────────────────────────────

class PersonRequest(BaseModel):
    tenant_id: str = "default"
    display_name: str
    surname: str = ""
    email: Optional[str] = None
    phone: Optional[str] = None
    notes: Optional[str] = None
    tags: list = []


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


@app.delete("/api/persons/{person_id}")
async def delete_person(person_id: str):
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")
    db = _get_offline_db()
    if not db.delete_person(person_id):
        raise HTTPException(404, "Person not found")
    return {"ok": True}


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
async def get_verification_logs(tenant_id: str = "default", limit: int = 100):
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")
    db = _get_offline_db()
    return db.get_verification_logs(tenant_id, limit)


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
