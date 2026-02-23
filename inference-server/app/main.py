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
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")

    xaddr = req.xaddr or f"http://{req.ip}:{req.port}/onvif/device_service"
    if not xaddr:
        raise HTTPException(400, detail={"code": "MISSING_XADDR", "message": "ip or xaddr required"})

    try:
        device_info = await _fetch_onvif_device_info(xaddr, req.username, req.password)
        return {"ok": True, "device": device_info, "xaddrResolved": xaddr}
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


@app.post("/api/onvif/profiles")
async def onvif_get_profiles(req: OnvifProfilesRequest):
    """Get ONVIF media profiles from a camera."""
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")

    try:
        profiles = await _fetch_onvif_profiles(req.xaddr, req.username, req.password)
        return {"profiles": profiles}
    except Exception as e:
        logger.error(f"[ONVIF] Failed to get profiles from {req.xaddr}: {e}")
        raise HTTPException(502, detail={"code": "ONVIF_ERROR", "message": str(e)})


@app.post("/api/onvif/stream-uri")
async def onvif_get_stream_uri(req: OnvifStreamUriRequest):
    """Get RTSP stream URI for an ONVIF profile."""
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")

    try:
        uri = await _fetch_onvif_stream_uri(req.xaddr, req.username, req.password, req.profileToken)
        return {"rtspUrl": uri}
    except Exception as e:
        logger.error(f"[ONVIF] Failed to get stream URI from {req.xaddr}: {e}")
        raise HTTPException(502, detail={"code": "ONVIF_ERROR", "message": str(e)})


@app.get("/api/cameras/{camera_id}/onvif/profiles")
async def camera_onvif_profiles(camera_id: str):
    """Get ONVIF profiles for a persisted camera by its ID."""
    if not settings.offline_mode:
        raise HTTPException(404, "Offline-only endpoint")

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
        profiles = await _fetch_onvif_profiles(xaddr, cam.get("onvif_username", ""), cam.get("onvif_password", ""))
        return {"profiles": profiles, "cameraId": camera_id}
    except Exception as e:
        raise HTTPException(502, detail={"code": "ONVIF_ERROR", "message": str(e)})


def _build_wsse_header(username: str, password: str) -> str:
    """Build WS-Security UsernameToken header for ONVIF SOAP requests."""
    import hashlib
    import base64
    from datetime import datetime

    if not username:
        return ""

    nonce_raw = uuid.uuid4().bytes
    nonce_b64 = base64.b64encode(nonce_raw).decode()
    created = datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%SZ")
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


async def _fetch_onvif_device_info(xaddr: str, username: str, password: str) -> dict:
    """Fetch ONVIF GetDeviceInformation to validate credentials and connectivity."""
    import re

    security_header = _build_wsse_header(username, password)

    soap = f"""<?xml version="1.0" encoding="utf-8"?>
    <soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"
                   xmlns:tds="http://www.onvif.org/ver10/device/wsdl">
      <soap:Header>{security_header}</soap:Header>
      <soap:Body>
        <tds:GetDeviceInformation/>
      </soap:Body>
    </soap:Envelope>"""

    async with httpx.AsyncClient(timeout=10.0) as client:
        resp = await client.post(xaddr, content=soap.encode(),
                                  headers={"Content-Type": "application/soap+xml; charset=utf-8"})
        if resp.status_code == 401:
            raise Exception("HTTP 401 — not authorized")
        if resp.status_code >= 400:
            raise Exception(f"HTTP {resp.status_code} from device")
        body = resp.text

    # Check for SOAP fault (auth failure)
    if "NotAuthorized" in body or "sender not authorized" in body.lower():
        raise Exception("HTTP 401 — not authorized")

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


async def _fetch_onvif_profiles(xaddr: str, username: str, password: str) -> list:
    """Fetch ONVIF media profiles via SOAP."""
    import hashlib
    import base64
    from datetime import datetime

    nonce_raw = uuid.uuid4().bytes
    nonce_b64 = base64.b64encode(nonce_raw).decode()
    created = datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%SZ")

    if username:
        digest_raw = hashlib.sha1(nonce_raw + created.encode() + password.encode()).digest()
        digest_b64 = base64.b64encode(digest_raw).decode()
        security_header = f"""
        <wsse:Security xmlns:wsse="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd"
                       xmlns:wsu="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd">
          <wsse:UsernameToken>
            <wsse:Username>{username}</wsse:Username>
            <wsse:Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest">{digest_b64}</wsse:Password>
            <wsse:Nonce EncodingType="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary">{nonce_b64}</wsse:Nonce>
            <wsu:Created>{created}</wsu:Created>
          </wsse:UsernameToken>
        </wsse:Security>"""
    else:
        security_header = ""

    # Get media service URL — typically replace /device_service with /media_service
    media_url = xaddr.replace("/device_service", "/media_service")

    soap = f"""<?xml version="1.0" encoding="utf-8"?>
    <soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"
                   xmlns:trt="http://www.onvif.org/ver10/media/wsdl">
      <soap:Header>{security_header}</soap:Header>
      <soap:Body>
        <trt:GetProfiles/>
      </soap:Body>
    </soap:Envelope>"""

    async with httpx.AsyncClient(timeout=10.0) as client:
        resp = await client.post(media_url, content=soap.encode(),
                                  headers={"Content-Type": "application/soap+xml; charset=utf-8"})
        if resp.status_code == 401:
            raise Exception("Authentication failed — check username/password")
        body = resp.text

    # Parse profiles from response
    import re
    profiles = []
    # Find all Profile elements
    profile_matches = re.finditer(r'<[^>]*Profiles[^>]*token="([^"]*)"[^>]*>.*?</[^>]*Profiles>', body, re.DOTALL)
    for m in profile_matches:
        token = m.group(1)
        name_match = re.search(r'<[^>]*Name[^>]*>([^<]*)</[^>]*Name>', m.group(0))
        name = name_match.group(1) if name_match else token
        profiles.append({"token": token, "name": name})

    if not profiles:
        # Simpler fallback parse
        tokens = re.findall(r'token="([^"]*)"', body)
        for i, t in enumerate(tokens[:5]):
            profiles.append({"token": t, "name": f"Profile_{i+1}"})

    return profiles


async def _fetch_onvif_stream_uri(xaddr: str, username: str, password: str, profile_token: str) -> str:
    """Fetch RTSP stream URI for a given ONVIF profile."""
    import hashlib
    import base64
    from datetime import datetime

    nonce_raw = uuid.uuid4().bytes
    nonce_b64 = base64.b64encode(nonce_raw).decode()
    created = datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%SZ")

    if username:
        digest_raw = hashlib.sha1(nonce_raw + created.encode() + password.encode()).digest()
        digest_b64 = base64.b64encode(digest_raw).decode()
        security_header = f"""
        <wsse:Security xmlns:wsse="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd"
                       xmlns:wsu="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd">
          <wsse:UsernameToken>
            <wsse:Username>{username}</wsse:Username>
            <wsse:Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest">{digest_b64}</wsse:Password>
            <wsse:Nonce EncodingType="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary">{nonce_b64}</wsse:Nonce>
            <wsu:Created>{created}</wsu:Created>
          </wsse:UsernameToken>
        </wsse:Security>"""
    else:
        security_header = ""

    media_url = xaddr.replace("/device_service", "/media_service")

    soap = f"""<?xml version="1.0" encoding="utf-8"?>
    <soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"
                   xmlns:trt="http://www.onvif.org/ver10/media/wsdl"
                   xmlns:tt="http://www.onvif.org/ver10/schema">
      <soap:Header>{security_header}</soap:Header>
      <soap:Body>
        <trt:GetStreamUri>
          <trt:StreamSetup>
            <tt:Stream>RTP-Unicast</tt:Stream>
            <tt:Transport><tt:Protocol>RTSP</tt:Protocol></tt:Transport>
          </trt:StreamSetup>
          <trt:ProfileToken>{profile_token}</trt:ProfileToken>
        </trt:GetStreamUri>
      </soap:Body>
    </soap:Envelope>"""

    async with httpx.AsyncClient(timeout=10.0) as client:
        resp = await client.post(media_url, content=soap.encode(),
                                  headers={"Content-Type": "application/soap+xml; charset=utf-8"})
        if resp.status_code == 401:
            raise Exception("Authentication failed")
        body = resp.text

    import re
    uri_match = re.search(r'<[^>]*Uri[^>]*>(rtsp://[^<]+)</[^>]*Uri>', body)
    if uri_match:
        return uri_match.group(1)
    raise Exception("Could not extract RTSP URI from ONVIF response")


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
