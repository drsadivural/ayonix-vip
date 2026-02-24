"""
Face detection + recognition engine using InsightFace.
Provides detection, landmark extraction, and 512-d ArcFace embedding extraction.

Supports two modes:
  - Online:  InsightFace auto-downloads model pack from HuggingFace
  - Offline: Loads individual ONNX files from local disk (OFFLINE_MODE=true)
"""
import logging
import os
import time
from typing import Optional

import cv2
import numpy as np

logger = logging.getLogger(__name__)

_app = None
_offline_sessions = None  # dict of onnxruntime sessions for offline mode
_last_dump_at: dict[str, float] = {}


def _debug_dump_enabled() -> bool:
    return os.getenv("DUMP_DEBUG_FRAMES", "0").strip().lower() in {"1", "true", "yes", "on"}


def _maybe_dump_frame(image: np.ndarray, source: str):
    if not _debug_dump_enabled():
        return

    interval = float(os.getenv("DUMP_DEBUG_INTERVAL_SEC", "5"))
    now = time.time()
    key = source or "unknown"
    if now - _last_dump_at.get(key, 0.0) < interval:
        return

    dump_dir = os.getenv("DUMP_DEBUG_DIR", "/tmp/ayonix-frame-dumps")
    os.makedirs(dump_dir, exist_ok=True)
    ts = int(now * 1000)
    safe_source = key.replace(":", "_").replace("/", "_")
    path = os.path.join(dump_dir, f"{safe_source}_{ts}.jpg")
    cv2.imwrite(path, image)
    _last_dump_at[key] = now


def preprocess_frame(image: np.ndarray, source: str = "unknown") -> np.ndarray:
    """
    Unified preprocessing for ALL inputs (webcam uploads + ONVIF/RTSP frames):
    - Ensure 3-channel BGR
    - Ensure uint8 contiguous memory
    - Optional rotation/mirroring via env toggles
    - Optional periodic debug frame dumps (dev only)
    """
    if image is None:
        raise ValueError("preprocess_frame: image is None")

    frame = image
    if frame.ndim == 2:
        frame = cv2.cvtColor(frame, cv2.COLOR_GRAY2BGR)
    elif frame.ndim == 3 and frame.shape[2] == 4:
        frame = cv2.cvtColor(frame, cv2.COLOR_BGRA2BGR)

    if frame.dtype != np.uint8:
        frame = np.clip(frame, 0, 255).astype(np.uint8)

    # Optional orientation handling for problematic ONVIF streams
    rotate_deg = int(os.getenv("FRAME_ROTATE_DEG", "0") or 0)
    if rotate_deg == 90:
        frame = cv2.rotate(frame, cv2.ROTATE_90_CLOCKWISE)
    elif rotate_deg == 180:
        frame = cv2.rotate(frame, cv2.ROTATE_180)
    elif rotate_deg == 270:
        frame = cv2.rotate(frame, cv2.ROTATE_90_COUNTERCLOCKWISE)

    if os.getenv("FRAME_MIRROR", "0").strip().lower() in {"1", "true", "yes", "on"}:
        frame = cv2.flip(frame, 1)

    frame = np.ascontiguousarray(frame)
    _maybe_dump_frame(frame, source)
    return frame


def get_face_app(model_name: str = "buffalo_l", gpu: bool = True):
    """Lazy-load InsightFace model pack (online mode)."""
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


# ── Offline ONNX sessions ──────────────────────────────────

def _get_offline_sessions(models_dir: str, gpu: bool = False):
    """Load individual ONNX model files from local disk."""
    global _offline_sessions
    if _offline_sessions is not None:
        return _offline_sessions

    import onnxruntime as ort

    providers = ["CUDAExecutionProvider", "CPUExecutionProvider"] if gpu else ["CPUExecutionProvider"]

    det_path = os.path.join(models_dir, "det_10g.onnx")
    landmark_path = os.path.join(models_dir, "2d106det.onnx")
    rec_path = os.path.join(models_dir, "w600k_r50.onnx")

    for p in [det_path, landmark_path, rec_path]:
        if not os.path.isfile(p):
            raise FileNotFoundError(f"Model file not found: {p}")

    try:
        _offline_sessions = {
            "det": ort.InferenceSession(det_path, providers=providers),
            "landmark": ort.InferenceSession(landmark_path, providers=providers),
            "rec": ort.InferenceSession(rec_path, providers=providers),
        }
    except Exception as e:
        logger.warning(f"GPU init failed for offline models ({e}), falling back to CPU")
        _offline_sessions = {
            "det": ort.InferenceSession(det_path, providers=["CPUExecutionProvider"]),
            "landmark": ort.InferenceSession(landmark_path, providers=["CPUExecutionProvider"]),
            "rec": ort.InferenceSession(rec_path, providers=["CPUExecutionProvider"]),
        }

    logger.info(f"Offline ONNX models loaded from {models_dir}")
    return _offline_sessions


def _preprocess_det(image: np.ndarray, input_size=(640, 640)):
    """Preprocess image for SCRFD detector."""
    h, w = image.shape[:2]
    scale = min(input_size[0] / h, input_size[1] / w)
    new_h, new_w = int(h * scale), int(w * scale)
    resized = cv2.resize(image, (new_w, new_h))

    padded = np.zeros((input_size[0], input_size[1], 3), dtype=np.uint8)
    padded[:new_h, :new_w, :] = resized

    blob = cv2.dnn.blobFromImage(padded, 1.0 / 128, input_size, (127.5, 127.5, 127.5), swapRB=True)
    return blob, scale


def _enhance_rtsp_frame(image: np.ndarray) -> np.ndarray:
    """Lightweight contrast enhancement for difficult RTSP/ONVIF lighting."""
    ycrcb = cv2.cvtColor(image, cv2.COLOR_BGR2YCrCb)
    y, cr, cb = cv2.split(ycrcb)
    clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
    y = clahe.apply(y)
    merged = cv2.merge((y, cr, cb))
    return cv2.cvtColor(merged, cv2.COLOR_YCrCb2BGR)


def _softmax(x):
    e = np.exp(x - np.max(x, axis=-1, keepdims=True))
    return e / e.sum(axis=-1, keepdims=True)


def _decode_det_outputs(outputs, score_thresh=0.5, input_size=(640, 640)):
    """Decode SCRFD detection outputs to bboxes + scores."""
    fmc = 3
    strides = [8, 16, 32]
    bboxes_list = []
    scores_list = []

    for idx in range(fmc):
        scores_raw = outputs[idx]
        bbox_preds = outputs[idx + fmc]

        scores = _softmax(scores_raw)
        if scores.ndim == 3:
            scores = scores[:, :, 1]
        elif scores.ndim == 2 and scores.shape[-1] == 2:
            scores = scores[:, 1]
        else:
            scores = scores.flatten()

        height = input_size[0] // strides[idx]
        width = input_size[1] // strides[idx]

        mask = scores > score_thresh
        if not np.any(mask):
            continue

        indices = np.where(mask.flatten())[0]
        for i in indices:
            anchor_y = (i // width) * strides[idx]
            anchor_x = (i % width) * strides[idx]

            if bbox_preds.ndim >= 2:
                flat_idx = i if bbox_preds.shape[0] > i else i % bbox_preds.shape[-2]
                pred = bbox_preds.flatten()[flat_idx * 4:(flat_idx + 1) * 4]
            else:
                pred = bbox_preds[i * 4:(i + 1) * 4]

            x1 = anchor_x - pred[0] * strides[idx]
            y1 = anchor_y - pred[1] * strides[idx]
            x2 = anchor_x + pred[2] * strides[idx]
            y2 = anchor_y + pred[3] * strides[idx]

            bboxes_list.append([x1, y1, x2, y2])
            scores_list.append(float(scores.flatten()[i]))

    return np.array(bboxes_list) if bboxes_list else np.zeros((0, 4)), np.array(scores_list)


def _nms(bboxes, scores, thresh=0.4):
    """Non-maximum suppression."""
    if len(bboxes) == 0:
        return []

    x1 = bboxes[:, 0]
    y1 = bboxes[:, 1]
    x2 = bboxes[:, 2]
    y2 = bboxes[:, 3]
    areas = (x2 - x1) * (y2 - y1)

    order = scores.argsort()[::-1]
    keep = []

    while order.size > 0:
        i = order[0]
        keep.append(i)
        xx1 = np.maximum(x1[i], x1[order[1:]])
        yy1 = np.maximum(y1[i], y1[order[1:]])
        xx2 = np.minimum(x2[i], x2[order[1:]])
        yy2 = np.minimum(y2[i], y2[order[1:]])
        w = np.maximum(0, xx2 - xx1)
        h = np.maximum(0, yy2 - yy1)
        iou = (w * h) / (areas[i] + areas[order[1:]] - w * h + 1e-6)
        inds = np.where(iou <= thresh)[0]
        order = order[inds + 1]

    return keep


def _align_face(image: np.ndarray, landmarks_5: np.ndarray, output_size=(112, 112)) -> np.ndarray:
    """Align face using 5-point landmarks (ArcFace standard alignment)."""
    dst = np.array([
        [38.2946, 51.6963],
        [73.5318, 51.5014],
        [56.0252, 71.7366],
        [41.5493, 92.3655],
        [70.7299, 92.2041],
    ], dtype=np.float32)

    src = landmarks_5.astype(np.float32)
    M = cv2.estimateAffinePartial2D(src, dst)[0]
    if M is None:
        h, w = image.shape[:2]
        cx, cy = w // 2, h // 2
        half = min(cx, cy, 56)
        crop = image[cy - half:cy + half, cx - half:cx + half]
        return cv2.resize(crop, output_size)

    aligned = cv2.warpAffine(image, M, output_size, borderValue=0)
    return aligned


def _extract_embedding_offline(rec_session, aligned_face: np.ndarray) -> list:
    """Extract 512-d embedding from aligned face crop using ArcFace ONNX."""
    img = cv2.resize(aligned_face, (112, 112))
    img = cv2.cvtColor(img, cv2.COLOR_BGR2RGB)
    img = np.transpose(img, (2, 0, 1)).astype(np.float32)
    img = (img - 127.5) / 127.5
    img = np.expand_dims(img, axis=0)

    input_name = rec_session.get_inputs()[0].name
    output = rec_session.run(None, {input_name: img})[0]

    embedding = output.flatten()
    norm = np.linalg.norm(embedding)
    if norm > 0:
        embedding = embedding / norm

    return embedding.tolist()


def detect_faces_offline(image: np.ndarray, models_dir: str, gpu: bool = False,
                         max_faces: int = 20, threshold: float = 0.5, source: str = "offline") -> list:
    """
    Detect faces and extract embeddings using individual ONNX models (offline mode).
    Uses SCRFD detector → 5-point landmarks for alignment → ArcFace embedding.
    """
    image = preprocess_frame(image, source=source)
    sessions = _get_offline_sessions(models_dir, gpu)
    t0 = time.time()
    h, w = image.shape[:2]

    is_rtsp_source = source.startswith("rtsp:")

    # For RTSP/ONVIF: prioritize throughput and robustness under low-light/compression.
    det_size_env = os.getenv("OFFLINE_DET_SIZE", "320" if is_rtsp_source else "640")
    try:
        det_size = int(det_size_env)
    except Exception:
        det_size = 320 if is_rtsp_source else 640
    det_size = max(160, min(640, det_size))
    input_size = (det_size, det_size)

    primary_thresh = threshold
    if is_rtsp_source:
        primary_thresh = max(0.30, min(threshold, 0.45))

    blob, scale = _preprocess_det(image, input_size=input_size)
    det_session = sessions["det"]
    input_name = det_session.get_inputs()[0].name
    det_outputs = det_session.run(None, {input_name: blob})

    bboxes, scores = _decode_det_outputs(det_outputs, score_thresh=primary_thresh, input_size=input_size)

    # Fallback pass for challenging ONVIF streams (contrast/lighting artifacts).
    if len(bboxes) == 0 and is_rtsp_source:
        enhanced = _enhance_rtsp_frame(image)
        blob2, scale2 = _preprocess_det(enhanced, input_size=input_size)
        det_outputs2 = det_session.run(None, {input_name: blob2})
        fb_thresh = max(0.25, primary_thresh - 0.08)
        bboxes, scores = _decode_det_outputs(det_outputs2, score_thresh=fb_thresh, input_size=input_size)
        scale = scale2

    if len(bboxes) == 0:
        return []

    bboxes = bboxes / scale
    keep = _nms(bboxes, scores)
    bboxes = bboxes[keep][:max_faces]
    scores = scores[keep][:max_faces]

    results = []
    rec_session = sessions["rec"]

    for bbox, score in zip(bboxes, scores):
        x1, y1, x2, y2 = bbox.astype(int)
        x1, y1 = max(0, x1), max(0, y1)
        x2, y2 = min(w, x2), min(h, y2)

        if x2 - x1 < 10 or y2 - y1 < 10:
            continue

        bw, bh = x2 - x1, y2 - y1
        landmarks_5 = np.array([
            [x1 + bw * 0.3, y1 + bh * 0.35],
            [x1 + bw * 0.7, y1 + bh * 0.35],
            [x1 + bw * 0.5, y1 + bh * 0.55],
            [x1 + bw * 0.35, y1 + bh * 0.75],
            [x1 + bw * 0.65, y1 + bh * 0.75],
        ], dtype=np.float32)

        aligned = _align_face(image, landmarks_5)
        embedding = _extract_embedding_offline(rec_session, aligned)

        results.append({
            "bbox": [float(x1), float(y1), float(x2), float(y2)],
            "confidence": float(score),
            "landmarks": landmarks_5.tolist(),
            "embedding": embedding,
        })

    elapsed_ms = (time.time() - t0) * 1000
    logger.debug(f"[Offline] Detected {len(results)} faces in {elapsed_ms:.1f}ms")
    return results


def detect_faces(image: np.ndarray, max_faces: int = 20, threshold: float = 0.5, source: str = "online") -> list:
    """
    Detect faces and extract embeddings from an image.
    Returns list of dicts with bbox, landmarks, confidence, embedding.
    """
    image = preprocess_frame(image, source=source)
    app = get_face_app()
    t0 = time.time()

    faces = app.get(image)
    elapsed_ms = (time.time() - t0) * 1000

    results = []
    for face in faces[:max_faces]:
        if face.det_score < threshold:
            continue

        bbox = face.bbox.astype(float).tolist()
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
