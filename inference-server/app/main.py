"""
Ayonix Inference Server — FastAPI application.
Provides face detection, recognition, and embedding extraction endpoints.
"""
import logging
import time
from typing import Optional

import httpx
import numpy as np
from fastapi import FastAPI, File, Form, UploadFile, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from .config import settings
from .face_engine import detect_faces, image_from_bytes, image_from_base64, get_face_app

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

app = FastAPI(
    title="Ayonix Inference Server",
    version="1.0.0",
    description="Face detection + recognition API using InsightFace/ArcFace",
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
    try:
        face_app = get_face_app(settings.model_name, settings.gpu_enabled)
        return {
            "status": "ok",
            "model": settings.model_name,
            "gpu": settings.gpu_enabled,
            "det_threshold": settings.detection_threshold,
            "rec_threshold": settings.recognition_threshold,
        }
    except Exception as e:
        return {"status": "error", "detail": str(e)}


# ── Detect ───────────────────────────────────────────────
@app.post("/detect")
async def detect(
    image: UploadFile = File(...),
    max_faces: int = Form(default=20),
    threshold: float = Form(default=0.5),
):
    """Detect faces in uploaded image. Returns bboxes, landmarks, embeddings."""
    t0 = time.time()
    data = await image.read()
    img = image_from_bytes(data)

    faces = detect_faces(img, max_faces=max_faces, threshold=threshold)
    h, w = img.shape[:2]

    # Normalize coordinates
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
    """Extract embedding from image and register it for a person."""
    data = await image.read()
    img = image_from_bytes(data)
    faces = detect_faces(img, max_faces=1, threshold=settings.detection_threshold)

    if not faces:
        raise HTTPException(400, "No face detected in image")
    if not faces[0]["embedding"]:
        raise HTTPException(400, "Failed to extract embedding")

    embedding = faces[0]["embedding"]

    # Call Supabase verification API to store embedding
    async with httpx.AsyncClient() as client:
        resp = await client.post(
            f"{settings.api_url}/register",
            json={
                "tenant_id": tenant_id,
                "person_id": person_id,
                "embedding": embedding,
                "model_version": model_version,
            },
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
    """Identify a face against enrolled database (1:N)."""
    data = await image.read()
    img = image_from_bytes(data)
    faces = detect_faces(img, max_faces=1, threshold=settings.detection_threshold)

    if not faces:
        raise HTTPException(400, "No face detected")
    if not faces[0]["embedding"]:
        raise HTTPException(400, "Failed to extract embedding")

    async with httpx.AsyncClient() as client:
        resp = await client.post(
            f"{settings.api_url}/identify",
            json={
                "tenant_id": tenant_id,
                "embedding": faces[0]["embedding"],
                "threshold": threshold,
                "limit": top_k,
                "camera_id": camera_id,
            },
        )
        result = resp.json()

    return {
        "face": {
            "bbox": faces[0]["bbox"],
            "confidence": faces[0]["confidence"],
        },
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
    """Verify a face against a specific person (1:1)."""
    data = await image.read()
    img = image_from_bytes(data)
    faces = detect_faces(img, max_faces=1, threshold=settings.detection_threshold)

    if not faces:
        raise HTTPException(400, "No face detected")
    if not faces[0]["embedding"]:
        raise HTTPException(400, "Failed to extract embedding")

    async with httpx.AsyncClient() as client:
        resp = await client.post(
            f"{settings.api_url}/verify",
            json={
                "tenant_id": tenant_id,
                "person_id": person_id,
                "embedding": faces[0]["embedding"],
                "threshold": threshold,
            },
        )
        result = resp.json()

    return {
        "face_confidence": faces[0]["confidence"],
        **result,
    }


# ── Process Stream Batch ─────────────────────────────────
class StreamBatchRequest(BaseModel):
    camera_id: str
    tenant_id: str
    frames: list[str]  # base64 encoded images


@app.post("/process-stream")
async def process_stream(req: StreamBatchRequest):
    """Process a batch of frames from a camera stream (called by Camera Gateway)."""
    results = []
    for i, frame_b64 in enumerate(req.frames[:10]):  # Max 10 frames per batch
        try:
            img = image_from_base64(frame_b64)
            faces = detect_faces(img, max_faces=settings.max_faces, threshold=settings.detection_threshold)

            # For faces with embeddings, run identification
            for face in faces:
                if face["embedding"]:
                    async with httpx.AsyncClient() as client:
                        resp = await client.post(
                            f"{settings.api_url}/identify",
                            json={
                                "tenant_id": req.tenant_id,
                                "embedding": face["embedding"],
                                "camera_id": req.camera_id,
                            },
                        )
                        face["identification"] = resp.json()

            results.append({
                "frame_index": i,
                "faces": faces,
            })
        except Exception as e:
            logger.error(f"Frame {i} processing error: {e}")
            results.append({"frame_index": i, "error": str(e)})

    return {"camera_id": req.camera_id, "results": results}
