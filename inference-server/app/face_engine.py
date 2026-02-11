"""
Face detection + recognition engine using InsightFace.
Provides detection, landmark extraction, and 512-d ArcFace embedding extraction.
"""
import logging
import time
from typing import Optional

import cv2
import numpy as np

logger = logging.getLogger(__name__)

_app = None


def get_face_app(model_name: str = "buffalo_l", gpu: bool = True):
    """Lazy-load InsightFace model pack."""
    global _app
    if _app is not None:
        return _app

    import insightface
    from insightface.app import FaceAnalysis

    providers = ["CUDAExecutionProvider", "CPUExecutionProvider"] if gpu else ["CPUExecutionProvider"]
    try:
        _app = FaceAnalysis(name=model_name, providers=providers)
        _app.prepare(ctx_id=0 if gpu else -1, det_size=(640, 640))
        logger.info(f"InsightFace loaded: model={model_name}, providers={providers}")
    except Exception as e:
        logger.warning(f"GPU init failed ({e}), falling back to CPU")
        _app = FaceAnalysis(name=model_name, providers=["CPUExecutionProvider"])
        _app.prepare(ctx_id=-1, det_size=(640, 640))

    return _app


def detect_faces(image: np.ndarray, max_faces: int = 20, threshold: float = 0.5) -> list[dict]:
    """
    Detect faces and extract embeddings from an image.
    Returns list of dicts with bbox, landmarks, confidence, embedding.
    """
    app = get_face_app()
    t0 = time.time()

    faces = app.get(image)
    elapsed_ms = (time.time() - t0) * 1000

    results = []
    for i, face in enumerate(faces[:max_faces]):
        if face.det_score < threshold:
            continue

        bbox = face.bbox.astype(float).tolist()  # [x1, y1, x2, y2]
        landmarks = face.kps.astype(float).tolist() if face.kps is not None else []
        embedding = face.normed_embedding.tolist() if face.normed_embedding is not None else []

        results.append({
            "bbox": bbox,
            "confidence": float(face.det_score),
            "landmarks": landmarks,
            "embedding": embedding,
        })

    logger.debug(f"Detected {len(results)} faces in {elapsed_ms:.1f}ms")
    return results


def image_from_bytes(data: bytes) -> np.ndarray:
    """Decode image bytes to numpy array (BGR)."""
    arr = np.frombuffer(data, np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError("Failed to decode image")
    return img


def image_from_base64(b64: str) -> np.ndarray:
    """Decode base64 image to numpy array."""
    import base64
    if "," in b64:
        b64 = b64.split(",", 1)[1]
    data = base64.b64decode(b64)
    return image_from_bytes(data)
