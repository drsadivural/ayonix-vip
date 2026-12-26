"""
Face detection + recognition engine using InsightFace.
Provides detection, landmark extraction, and 512-d ArcFace embedding extraction.

Supports two modes:
  - Online:  InsightFace auto-downloads model pack from HuggingFace
  - Offline: Loads individual ONNX files from local disk (OFFLINE_MODE=true)
"""
import logging
import os
import threading
import time
from typing import Any, Dict, Optional

import cv2
import numpy as np

from app.geometry import arcface_template, decode_kps, similarity_transform

logger = logging.getLogger(__name__)

_app = None
_offline_sessions = None  # dict of onnxruntime sessions for offline mode
_offline_lock = threading.Lock()
_last_dump_at: dict[str, float] = {}
_last_inference_debug: Dict[str, Dict[str, Any]] = {}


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


def _record_inference_debug(source: str, info: Dict[str, Any]):
    key = source or "unknown"
    _last_inference_debug[key] = info


def get_last_inference_debug(source: str) -> Dict[str, Any]:
    return _last_inference_debug.get(source or "unknown", {}).copy()


def preprocess_frame(image: np.ndarray, source: str = "unknown", enhance: bool = True) -> np.ndarray:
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

    # `enhance=False` keeps the pixels the recogniser was calibrated on. The
    # gamma/denoise/CLAHE chain below helps the detector find faces in the
    # dark, but it also rewrites skin texture, and the Ayonix engine's
    # confidence calibration was fitted on unprocessed camera frames.
    if enhance and os.getenv("FRAME_ENHANCE_LOW_LIGHT", "1").strip().lower() in {"1", "true", "yes", "on"}:
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        mean_luma = float(np.mean(gray)) if gray.size else 128.0
        contrast = float(np.std(gray)) if gray.size else 64.0
        if mean_luma < 85.0 or contrast < 34.0:
            gamma = float(np.clip(np.log(0.58) / np.log(max(mean_luma / 255.0, 0.08)), 0.65, 1.55))
            lut = np.array([np.clip(((i / 255.0) ** gamma) * 255.0, 0, 255) for i in range(256)], dtype=np.uint8)
            frame = cv2.LUT(frame, lut)
            # A light blur, so CLAHE does not amplify sensor noise. This was
            # fastNlMeansDenoisingColored, which took 260 ms on a webcam frame
            # (x86) and 400-600 ms on the ARM server, about half of every live
            # match, and most frames from an indoor webcam are dark enough to
            # take this branch. Measured against galleries enrolled with it,
            # the blur leaves matching where it was: same person 0.766-0.779
            # vs 0.770-0.776, a different person -0.02 to -0.04 either way.
            frame = cv2.GaussianBlur(frame, (3, 3), 0)
            frame = _enhance_rtsp_frame(frame)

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

_detector_sessions: dict = {}


def _get_detector_session(det_path: str, gpu: bool = False):
    """A cached SCRFD session for one detector file, independent of any recogniser."""
    sess = _detector_sessions.get(det_path)
    if sess is not None:
        return sess
    import onnxruntime as ort

    providers = ["CUDAExecutionProvider", "CPUExecutionProvider"] if gpu else ["CPUExecutionProvider"]
    try:
        sess = ort.InferenceSession(det_path, providers=providers)
    except Exception as e:
        logger.warning(f"GPU init failed for detector ({e}), falling back to CPU")
        sess = ort.InferenceSession(det_path, providers=["CPUExecutionProvider"])
    _detector_sessions[det_path] = sess
    return sess


def _get_offline_sessions(models_dir: str, gpu: bool = False):
    """
    Load individual ONNX model files from local disk, once.

    Whoever asks first loads them and the others wait for that: the server
    loads them at start-up in the background, and the first request can arrive
    while it does.
    """
    if _offline_sessions is not None:
        return _offline_sessions
    with _offline_lock:
        return _load_offline_sessions(models_dir, gpu)


def preload_offline_models(models_dir: str, gpu: bool = False) -> None:
    """Load the offline models now, so no request has to wait for them."""
    _get_offline_sessions(models_dir, gpu)


def _load_offline_sessions(models_dir: str, gpu: bool):
    global _offline_sessions
    if _offline_sessions is not None:  # loaded while this waited for the lock
        return _offline_sessions

    import onnxruntime as ort

    from . import modelbox

    providers = ["CUDAExecutionProvider", "CPUExecutionProvider"] if gpu else ["CPUExecutionProvider"]
    cpu = ["CPUExecutionProvider"]

    # Prefer the encrypted container (models.AyonixMLW): the networks are
    # verified and decrypted in memory, never read from disk in the clear. Plain
    # .onnx files are still taken when there is no container.
    #
    # 2d106det is a dense-landmark refiner. ArcFace alignment needs only the
    # five points SCRFD already returns, so this pipeline does not run it — it is
    # loaded when present for callers that want it, and its absence is not a
    # reason to refuse to start.
    box_path = os.path.join(models_dir, modelbox.DEFAULT_NAME)
    sources = {}  # name -> model bytes (container) or file path (plaintext)
    secured = False
    if os.path.isfile(box_path):
        members = modelbox.load(box_path, machine=modelbox.machine_from_licence())
        for role in ("detector", "recogniser"):
            if role not in members:
                raise FileNotFoundError(f"the model file has no {role}")
        sources = {"det": members["detector"], "rec": members["recogniser"]}
        if "landmark" in members:
            sources["landmark"] = members["landmark"]
        secured = True
    else:
        det_path = os.path.join(models_dir, "det_10g.onnx")
        landmark_path = os.path.join(models_dir, "2d106det.onnx")
        rec_path = os.path.join(models_dir, "w600k_r50.onnx")
        for p in [det_path, rec_path]:
            if not os.path.isfile(p):
                raise FileNotFoundError(f"Model file not found: {p}")
        sources = {"det": det_path, "rec": rec_path}
        if os.path.isfile(landmark_path):
            sources["landmark"] = landmark_path
    if "landmark" not in sources:
        logger.info("Optional landmark model absent; alignment uses SCRFD keypoints")

    try:
        _offline_sessions = {name: ort.InferenceSession(src, providers=providers) for name, src in sources.items()}
    except Exception as e:
        logger.warning(f"GPU init failed for offline models ({e}), falling back to CPU")
        _offline_sessions = {name: ort.InferenceSession(src, providers=cpu) for name, src in sources.items()}

    logger.info("Offline ONNX models loaded (%s)", "encrypted container" if secured else models_dir)
    return _offline_sessions


def detection_size_for(h: int, w: int) -> int:
    """The detector input that holds an h x w image without enlarging it:
    its longer side rounded up to a multiple of 32, at least 160."""
    return max(160, -(-max(h, w) // 32) * 32)


def _resolve_fd_input_size(det_session, fallback: int = 640) -> tuple[int, int]:
    try:
        shape = det_session.get_inputs()[0].shape
        h = int(shape[2]) if len(shape) >= 4 and isinstance(shape[2], int) and shape[2] > 0 else fallback
        w = int(shape[3]) if len(shape) >= 4 and isinstance(shape[3], int) and shape[3] > 0 else fallback
        return h, w
    except Exception:
        return fallback, fallback


def preprocess_for_fd(image: np.ndarray, input_size=(640, 640), color_space_assumed: str = "BGR"):
    """Shared FD preprocessing for webcam + ONVIF, with deterministic debug metadata."""
    h, w = image.shape[:2]
    in_h, in_w = int(input_size[0]), int(input_size[1])

    scale = min(in_w / max(w, 1), in_h / max(h, 1))
    new_w, new_h = max(1, int(round(w * scale))), max(1, int(round(h * scale)))
    resized = cv2.resize(image, (new_w, new_h), interpolation=cv2.INTER_LINEAR)

    pad_x = (in_w - new_w) // 2
    pad_y = (in_h - new_h) // 2

    letterboxed = np.zeros((in_h, in_w, 3), dtype=np.uint8)
    letterboxed[pad_y:pad_y + new_h, pad_x:pad_x + new_w] = resized

    rgb = cv2.cvtColor(letterboxed, cv2.COLOR_BGR2RGB)
    tensor = rgb.transpose(2, 0, 1)[None].astype(np.float32)
    tensor = (tensor - 127.5) / 128.0

    meta = {
        "shape": [int(h), int(w), 3],
        "dtype": str(image.dtype),
        "min": int(image.min()) if image.size else 0,
        "max": int(image.max()) if image.size else 0,
        "isContiguous": bool(image.flags["C_CONTIGUOUS"]),
        "colorSpaceAssumed": color_space_assumed,
        "tensorShapeSentToFD": [int(v) for v in tensor.shape],
        "normalization": "(x-127.5)/128",
        "tensorMin": float(np.min(tensor)) if tensor.size else 0.0,
        "tensorMax": float(np.max(tensor)) if tensor.size else 0.0,
        "fdInputSize": [in_h, in_w],
        "scale": float(scale),
        "padX": int(pad_x),
        "padY": int(pad_y),
    }
    return tensor, meta


def _preprocess_det(image: np.ndarray, input_size=(640, 640)):
    tensor, meta = preprocess_for_fd(image, input_size=input_size)
    return tensor, meta["scale"]


def _enhance_rtsp_frame(image: np.ndarray) -> np.ndarray:
    """Lightweight contrast enhancement for difficult RTSP/ONVIF lighting."""
    ycrcb = cv2.cvtColor(image, cv2.COLOR_BGR2YCrCb)
    y, cr, cb = cv2.split(ycrcb)
    clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
    y = clahe.apply(y)
    merged = cv2.merge((y, cr, cb))
    return cv2.cvtColor(merged, cv2.COLOR_YCrCb2BGR)


def _sigmoid(x):
    return 1.0 / (1.0 + np.exp(-x))


def _softmax(x):
    e = np.exp(x - np.max(x, axis=-1, keepdims=True))
    return e / e.sum(axis=-1, keepdims=True)


def postprocess_fd(outputs, prep_meta: Dict[str, Any], score_thresh=0.5):
    """
    Shared FD post-processing for webcam + ONVIF.

    Returns (bboxes, scores, kpss). `kpss` is (N, 5, 2) in original-image
    pixels when the detector emits keypoints — SCRFD variants with `kps` in
    them, which det_10g is — and an empty (0, 5, 2) array when it does not.

    The keypoints come out of the same forward pass as the boxes: three more
    output tensors, already computed, previously dropped on the floor. They
    are what the face is actually doing, as opposed to where a fixed fraction
    of the box says the eyes ought to be.
    """
    input_size = tuple(prep_meta.get("fdInputSize", [640, 640]))
    fmc = 3
    strides = [8, 16, 32]
    bboxes_list = []
    scores_list = []
    kps_list = []
    has_kps = len(outputs) >= fmc * 3

    for idx in range(fmc):
        scores_raw = np.asarray(outputs[idx])
        bbox_raw = np.asarray(outputs[idx + fmc])
        kps_raw = np.asarray(outputs[idx + fmc * 2]).reshape(-1, 10) if has_kps else None

        if scores_raw.ndim > 1 and scores_raw.shape[-1] == 2:
            scores = _softmax(scores_raw.reshape(-1, 2))[:, 1]
        elif scores_raw.ndim > 1 and scores_raw.shape[-1] == 1:
            scores = scores_raw.reshape(-1)
            if np.min(scores) < 0.0 or np.max(scores) > 1.0:
                scores = _sigmoid(scores)
        else:
            scores = scores_raw.reshape(-1)
            if np.min(scores) < 0.0 or np.max(scores) > 1.0:
                scores = _sigmoid(scores)

        bbox_preds = bbox_raw.reshape(-1, 4)

        height = max(1, input_size[0] // strides[idx])
        width = max(1, input_size[1] // strides[idx])
        cell_count = height * width
        anchors_per_cell = max(1, len(scores) // max(cell_count, 1))

        indices = np.where(scores > score_thresh)[0]
        for i in indices:
            if i >= len(bbox_preds):
                continue

            cell_idx = i // anchors_per_cell
            anchor_y = (cell_idx // width) * strides[idx]
            anchor_x = (cell_idx % width) * strides[idx]
            pred = bbox_preds[i]

            x1 = anchor_x - pred[0] * strides[idx]
            y1 = anchor_y - pred[1] * strides[idx]
            x2 = anchor_x + pred[2] * strides[idx]
            y2 = anchor_y + pred[3] * strides[idx]

            bboxes_list.append([x1, y1, x2, y2])
            scores_list.append(float(scores[i]))
            if kps_raw is not None and i < len(kps_raw):
                kps_list.append(decode_kps(anchor_x, anchor_y, kps_raw[i], strides[idx]))

    if not bboxes_list:
        return (
            np.zeros((0, 4), dtype=np.float32),
            np.zeros((0,), dtype=np.float32),
            np.zeros((0, 5, 2), dtype=np.float32),
        )

    bboxes = np.array(bboxes_list, dtype=np.float32)
    scores = np.array(scores_list, dtype=np.float32)

    scale = float(prep_meta.get("scale", 1.0)) or 1.0
    pad_x = float(prep_meta.get("padX", 0.0))
    pad_y = float(prep_meta.get("padY", 0.0))

    bboxes[:, [0, 2]] = (bboxes[:, [0, 2]] - pad_x) / scale
    bboxes[:, [1, 3]] = (bboxes[:, [1, 3]] - pad_y) / scale

    orig_h, orig_w = prep_meta.get("shape", [0, 0, 0])[:2]
    bboxes[:, [0, 2]] = np.clip(bboxes[:, [0, 2]], 0, max(orig_w - 1, 0))
    bboxes[:, [1, 3]] = np.clip(bboxes[:, [1, 3]], 0, max(orig_h - 1, 0))

    # Keypoints ride the same letterbox as the boxes, so they undo it the same
    # way. They are deliberately NOT clipped to the frame: a landmark just off
    # the edge still carries the geometry the alignment needs, and clamping it
    # would quietly drag the face's scale and angle toward the border.
    if len(kps_list) == len(bboxes_list):
        kpss = np.array(kps_list, dtype=np.float32)
        kpss[:, :, 0] = (kpss[:, :, 0] - pad_x) / scale
        kpss[:, :, 1] = (kpss[:, :, 1] - pad_y) / scale
    else:
        kpss = np.zeros((0, 5, 2), dtype=np.float32)

    return bboxes, scores, kpss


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
    """
    Warp a face onto the canonical ArcFace 5-point template.

    The fit is a least-squares similarity transform over all five points
    (see geometry.similarity_transform). It replaces cv2.estimateAffinePartial2D,
    whose RANSAC default could drop a genuine landmark and return a transform
    fitted to four — or None — giving the same face a different embedding on
    different frames.
    """
    dst = arcface_template(int(output_size[0]))
    src = np.asarray(landmarks_5, dtype=np.float32)

    M = None
    try:
        M = similarity_transform(src, dst)
    except ValueError as e:
        logger.warning(f"[Align] similarity transform failed ({e}); falling back to centre crop")

    if M is None or not np.all(np.isfinite(M)):
        h, w = image.shape[:2]
        cx, cy = w // 2, h // 2
        half = min(cx, cy, 56)
        crop = image[cy - half:cy + half, cx - half:cx + half]
        return cv2.resize(crop, output_size)

    return cv2.warpAffine(image, M, output_size, borderValue=0)


def preprocess_for_fr(aligned_face: np.ndarray) -> np.ndarray:
    """Shared FR stage input preparation."""
    img = cv2.resize(aligned_face, (112, 112), interpolation=cv2.INTER_LINEAR)
    img = cv2.cvtColor(img, cv2.COLOR_BGR2RGB)
    img = np.transpose(img, (2, 0, 1)).astype(np.float32)
    img = (img - 127.5) / 127.5
    return np.expand_dims(img, axis=0)


def _extract_embedding_offline(rec_session, aligned_face: np.ndarray) -> list:
    """Extract 512-d embedding from aligned face crop using ArcFace ONNX."""
    img = preprocess_for_fr(aligned_face)

    input_name = rec_session.get_inputs()[0].name
    output = rec_session.run(None, {input_name: img})[0]

    embedding = output.flatten()
    norm = np.linalg.norm(embedding)
    if norm > 0:
        embedding = embedding / norm

    return embedding.tolist()


def _bbox_fraction_landmarks(x1: float, y1: float, x2: float, y2: float) -> np.ndarray:
    """
    The five points a face would have if every face were identical and facing
    straight ahead. Used only when the detector gives us nothing better.

    This was the pipeline's sole source of landmarks. Because the points are a
    fixed shape scaled into the box, the resulting warp carries no pose
    information at all: every face is aligned as though frontal, so a head
    turned or tilted lands in the crop turned or tilted, and its embedding
    drifts away from the frontal gallery shot it should match.
    """
    w, h = x2 - x1, y2 - y1
    return np.array([
        [x1 + w * 0.3, y1 + h * 0.35],
        [x1 + w * 0.7, y1 + h * 0.35],
        [x1 + w * 0.5, y1 + h * 0.55],
        [x1 + w * 0.35, y1 + h * 0.75],
        [x1 + w * 0.65, y1 + h * 0.75],
    ], dtype=np.float32)


def _landmarks_for(kps, x1: float, y1: float, x2: float, y2: float) -> np.ndarray:
    """
    Prefer the detector's own keypoints; fall back to box fractions.

    The guards are for a keypoint head that regressed nonsense: non-finite
    values, or eyes so close together that the similarity fit would blow the
    crop up to an arbitrary scale. Half the box width is a generous ceiling on
    interocular distance and a tenth of it a generous floor, so this rejects
    only genuinely broken output.
    """
    if kps is None:
        return _bbox_fraction_landmarks(x1, y1, x2, y2)

    pts = np.asarray(kps, dtype=np.float32)
    if pts.shape != (5, 2) or not np.all(np.isfinite(pts)):
        return _bbox_fraction_landmarks(x1, y1, x2, y2)

    box_w = max(1.0, float(x2 - x1))
    eye_dist = float(np.linalg.norm(pts[1] - pts[0]))
    if eye_dist < box_w * 0.10 or eye_dist > box_w * 1.50:
        return _bbox_fraction_landmarks(x1, y1, x2, y2)

    return pts


def _landmark_sanity_enabled() -> bool:
    """Whether the landmark-geometry gate runs. On by default; set
    OFFLINE_LANDMARK_SANITY=0 to turn it off if it ever rejects real faces."""
    return os.getenv("OFFLINE_LANDMARK_SANITY", "1").strip().lower() not in ("0", "false", "no", "off")


def face_like_landmarks(kps, x1: float, y1: float, x2: float, y2: float) -> bool:
    """
    Whether the detector's five keypoints are arranged like a real face inside
    the box.

    det_10g regresses five points — the two eyes, the nose and the two mouth
    corners — for every box it proposes, including the boxes it hallucinates on
    texture: streetlights at night, foliage, patterned walls, a photo of a
    photo. On a real face those points sit on the face in a fixed arrangement;
    on a non-face they scatter outside the box or collapse together. Testing
    that arrangement lets a non-face be dropped before it is embedded and shown
    with landmarks that "start somewhere not the face area".

    It tests structure, not frontality, so a profile or three-quarter view
    passes — only genuinely broken or non-face geometry is rejected. Returns
    True when there are no keypoints to judge (a detector without a keypoint
    head), so the caller's other gates still decide.
    """
    if kps is None:
        return True
    p = np.asarray(kps, dtype=np.float64)
    if p.shape != (5, 2) or not np.all(np.isfinite(p)):
        return False

    bw, bh = float(x2 - x1), float(y2 - y1)
    if bw <= 0 or bh <= 0:
        return False
    face = max(bw, bh)

    # 1) Every keypoint lies on the face: inside the box, with up to 30% of its
    #    size of overspill for a landmark the detector pushed just past the edge
    #    on a turned head. A box on texture usually fails this outright.
    mx, my = 0.30 * bw, 0.30 * bh
    if (np.any(p[:, 0] < x1 - mx) or np.any(p[:, 0] > x2 + mx) or
            np.any(p[:, 1] < y1 - my) or np.any(p[:, 1] > y2 + my)):
        return False

    le, re, nose, lm, rm = p
    eye_mid = (le + re) / 2.0
    mouth_mid = (lm + rm) / 2.0
    d_eye = float(np.linalg.norm(le - re))             # interocular distance
    d_mouth = float(np.linalg.norm(lm - rm))           # mouth width
    down = mouth_mid - eye_mid
    d_vert = float(np.linalg.norm(down))               # eye line to mouth line

    # 2) Non-degenerate spacing: eyes apart, and the mouth below the eyes, each
    #    a sensible fraction of the box. Collapsed keypoints are the classic
    #    texture detection.
    if d_eye < 0.15 * face or d_vert < 0.15 * face:
        return False

    # 3) Loosely human proportions: the eye-to-mouth drop is comparable to the
    #    interocular distance, and the mouth is not far wider than the eyes.
    #    Wide enough to pass a three-quarter view, which foreshortens one axis.
    if not (0.4 <= d_vert / d_eye <= 2.8):
        return False
    if d_mouth > 1.8 * d_eye:
        return False

    # 4) The nose sits between the eye line and the mouth line along the face's
    #    own vertical axis, so head roll does not matter.
    axis = down / d_vert
    t_nose = float((nose - eye_mid) @ axis) / d_vert   # 0 at the eyes, 1 at the mouth
    if not (0.05 <= t_nose <= 1.25):
        return False

    return True


def detect_faces_offline(image: np.ndarray, models_dir: str, gpu: bool = False,
                         max_faces: int = 20, threshold: float = 0.5, source: str = "offline",
                         include_debug_images: bool = False, prefer_box=None) -> list:
    """
    Detect faces and extract embeddings using individual ONNX models (offline mode).
    Uses one shared FD/LM/FR pipeline for all sources (webcam + ONVIF).

    With the Ayonix FRS engine selected, detection is unchanged — the same
    SCRFD det_10g, now read from the engine's own package — and each face is
    embedded by the engine instead of the ArcFace session. Every caller of
    this function (the HTTP routes, the RTSP pipeline, the debug tools)
    switches engines here, in one place.

    `prefer_box` (x1, y1, x2, y2 in the image's pixels): where the caller's
    face is. Only faces that are that face are read, the best overlap first
    (see face_boxes): a stronger face in the margin beside it is not, and
    with none there the result is empty.
    """
    from app import ayonix_engine

    engine = ayonix_engine.active()
    image = preprocess_frame(image, source=source, enhance=engine is None)
    if engine is not None:
        det_session = _get_detector_session(engine.detector_path, gpu)
        rec_session = None
    else:
        sessions = _get_offline_sessions(models_dir, gpu)
        det_session = sessions["det"]
        rec_session = sessions["rec"]
    t0 = time.time()
    h, w = image.shape[:2]

    is_rtsp_source = source.startswith("rtsp:")
    is_browser_frame_source = source.startswith("frame:web_camera") or source.startswith("frame:ip_camera")
    needs_robust_fd = is_rtsp_source or is_browser_frame_source

    default_det = 640  # Use full resolution for all sources
    det_size_env = os.getenv("OFFLINE_DET_SIZE", str(default_det))
    try:
        det_size = int(det_size_env)
    except Exception:
        det_size = default_det
    det_size = max(160, min(640, det_size))
    # Never enlarge the image to detect in it. det_10g accepts any multiple of
    # 32, and a 350-pixel face crop (what the console's webcam loop sends)
    # scaled up to 640 gives the detector four times the pixels and no more
    # detail: 67 ms instead of 17 ms here, 0.3-0.5 s instead of 0.1 s on the
    # ARM server. Frames and photos 640 pixels or larger are detected as before.
    det_size = min(det_size, detection_size_for(h, w))

    model_h, model_w = _resolve_fd_input_size(det_session, fallback=det_size)
    input_size = (model_h, model_w)

    # Browser webcam frames and RTSP frames must use the same forgiving FD gate.
    # The browser-side MediaPipe overlay may see a valid face while det_10g misses
    # it at 0.50 because of laptop/Continuity camera exposure, scaling, or motion.
    # IP camera recognition already benefits from the RTSP lowering; apply it to
    # identify-frame uploads too so both sources enter the same FD→LM→FR pipeline.
    # Raise the floor to suppress false-positive detections on monitors,
    # posters, and high-frequency texture. 0.40 was too permissive and
    # produced spurious boxes with misaligned synthetic landmarks.
    primary_thresh = max(0.45, min(threshold, 0.55)) if needs_robust_fd else max(threshold, 0.50)

    tensor, prep_meta = preprocess_for_fd(image, input_size=input_size)
    input_name = det_session.get_inputs()[0].name
    det_outputs = det_session.run(None, {input_name: tensor})
    bboxes, scores, kpss = postprocess_fd(det_outputs, prep_meta, score_thresh=primary_thresh)

    logger.info(f"[FD] source={source} detSize={input_size} thresh={primary_thresh:.2f} rawDetections={len(bboxes)} frameShape={h}x{w}")

    # Fallback pass for challenging camera streams (contrast/lighting artifacts).
    if len(bboxes) == 0 and needs_robust_fd:
        enhanced = _enhance_rtsp_frame(image)
        tensor2, prep_meta2 = preprocess_for_fd(enhanced, input_size=input_size)
        det_outputs2 = det_session.run(None, {input_name: tensor2})
        fb_thresh = max(0.40, primary_thresh - 0.05)
        bboxes, scores, kpss = postprocess_fd(det_outputs2, prep_meta2, score_thresh=fb_thresh)
        prep_meta = prep_meta2

    debug_info = {
        **prep_meta,
        "lastFacesCount": int(len(bboxes)),
        "lastInferenceError": None,
        "lastModelStage": "FD" if len(bboxes) else "NONE",
    }

    if len(bboxes) == 0:
        _record_inference_debug(source, debug_info)
        return []

    keep = _nms(bboxes, scores, thresh=0.35)
    if prefer_box is not None:
        from app.face_boxes import asked_faces

        order = asked_faces(prefer_box, [bboxes[i] for i in keep])
        if not order:
            debug_info["lastFacesCount"] = 0
            debug_info["lastModelStage"] = "NONE"
            debug_info["notAskedFace"] = int(len(keep))
            logger.info(f"[FD] source={source} {len(keep)} face(s), none where the caller's face is")
            _record_inference_debug(source, debug_info)
            return []
        keep = [keep[i] for i in order]
    have_kps = len(kpss) == len(bboxes)
    bboxes = bboxes[keep][:max_faces]
    scores = scores[keep][:max_faces]
    kpss = kpss[keep][:max_faces] if have_kps else [None] * len(bboxes)
    debug_info["alignmentSource"] = "scrfd_keypoints" if have_kps else "bbox_fractions"

    landmark_sanity = _landmark_sanity_enabled()
    rejected_landmarks = 0
    results = []
    for bbox, score, kps in zip(bboxes, scores, kpss):
        x1, y1, x2, y2 = bbox.astype(int)
        x1, y1 = max(0, x1), max(0, y1)
        x2, y2 = min(w, x2), min(h, y2)

        # Geometry sanity filter — drop tiny detections and extreme aspect
        # ratios that almost always correspond to texture/edges rather than
        # real faces.
        bw_px = x2 - x1
        bh_px = y2 - y1
        if bw_px < 24 or bh_px < 24:
            continue
        aspect = bw_px / max(1, bh_px)
        if aspect < 0.55 or aspect > 1.60:
            continue
        # Require a stronger confidence for very small faces where the
        # detector's false-positive rate is highest.
        min_edge = min(bw_px, bh_px)
        if min_edge < 48 and float(score) < 0.60:
            continue

        # Landmark-geometry gate — drop a box whose five keypoints are not
        # arranged like a face (texture the detector hallucinated a face on,
        # or landmarks that fall off the face). Without it a non-face is
        # embedded and shown with meaningless landmarks. Checks structure, not
        # frontality, so a profile or three-quarter view still passes.
        if landmark_sanity and not face_like_landmarks(kps, x1, y1, x2, y2):
            rejected_landmarks += 1
            continue

        landmarks_5 = _landmarks_for(kps, x1, y1, x2, y2)
        if engine is not None:
            # The engine aligns with its own detector and DFA refinement, so
            # it gets the face with context, not our 112x112 warp.
            aligned = None
            vec = engine.embed_face(image, (x1, y1, x2, y2))
            if vec is None:
                continue
            embedding = vec.tolist()
        else:
            aligned = _align_face(image, landmarks_5)
            embedding = _extract_embedding_offline(rec_session, aligned)

        result = {
            "bbox": [float(x1), float(y1), float(x2), float(y2)],
            "confidence": float(score),
            "landmarks": landmarks_5.tolist(),
            "embedding": embedding,
        }
        if include_debug_images:
            debug_images = {}
            face_crop = image[y1:y2, x1:x2]
            for key, img in (("selectedFaceCrop", face_crop), ("alignedFaceCrop", aligned)):
                if img is not None and img.size:
                    ok, enc = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 80])
                    if ok:
                        import base64
                        debug_images[key] = "data:image/jpeg;base64," + base64.b64encode(enc.tobytes()).decode("ascii")
            result["debugImages"] = debug_images

        results.append(result)

    debug_info["lastFacesCount"] = int(len(results))
    debug_info["rejectedByLandmarks"] = int(rejected_landmarks)
    debug_info["lastModelStage"] = "FR" if results else "LM"
    if rejected_landmarks:
        logger.info(f"[FD] source={source} dropped {rejected_landmarks} non-face box(es) by landmark geometry")
    _record_inference_debug(source, debug_info)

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


# A face that fills the photo and runs off its edges (a tight portrait, an ID
# photo cropped to the face) is often missed: the detector expects some
# context around a face. Measured on ten such photos (a 640x986 portrait whose
# face is its full width, chin and crown cut off, and nine close-ups cut from
# three portraits): none found as sent. With a margin of the photo's edge
# colour, 15% found nine and 25% all ten, at confidence 0.76-0.91. White,
# black or stretched edge pixels worked on the first as well. On an ordinary
# portrait a 25% margin leaves the template 0.97 similar to the one made
# without it.
CLOSEUP_MARGIN = 0.25


def add_closeup_margin(image: np.ndarray, fraction: float = CLOSEUP_MARGIN) -> tuple[np.ndarray, int]:
    """
    The photo with a border of `fraction` of its longer side on every side,
    filled with the mean colour of its outer edge (a plain fill adds nothing
    the detector could take for a face), and the border's width in pixels.
    """
    h, w = image.shape[:2]
    pad = max(1, int(round(max(h, w) * fraction)))
    pixels = image.reshape(h, w, -1)
    edge = np.concatenate([pixels[0], pixels[-1], pixels[:, 0], pixels[:, -1]]).mean(axis=0)
    fill = tuple(float(c) for c in edge) if image.ndim == 3 else float(edge[0])
    return cv2.copyMakeBorder(image, pad, pad, pad, pad, cv2.BORDER_CONSTANT, value=fill), pad


def detect_with_closeup_retry(detect, image: np.ndarray, prefer_box=None) -> list:
    """
    `detect(image)`; when it finds no face, `detect` again on the photo with a
    margin (see add_closeup_margin). Faces found the second time are given in
    the photo's own coordinates: boxes clamped to it, landmarks as they fall
    (a cut-off chin's landmarks may lie outside it), and `closeup_margin` set.

    With `prefer_box` (where the caller's face is, x1 y1 x2 y2), `detect` is
    called as `detect(image, box)` with that box, moved by the margin the
    second time.

    For enrolment photos only: on a live frame with nobody in it, the second
    pass would double the cost of finding nothing.
    """
    from app.face_boxes import shifted

    def run(img, pad: float):
        return detect(img) if prefer_box is None else detect(img, shifted(prefer_box, pad))

    faces = run(image, 0)
    if faces:
        return faces
    padded, pad = add_closeup_margin(image)
    faces = run(padded, pad)
    h, w = image.shape[:2]
    for face in faces:
        x1, y1, x2, y2 = face["bbox"]
        face["bbox"] = [float(min(max(x1 - pad, 0), w)), float(min(max(y1 - pad, 0), h)),
                        float(min(max(x2 - pad, 0), w)), float(min(max(y2 - pad, 0), h))]
        if face.get("landmarks"):
            face["landmarks"] = [[float(x - pad), float(y - pad)] for x, y in face["landmarks"]]
        face["closeup_margin"] = True
    if faces:
        logger.info(f"[FD] close-up: no face as sent, found with a {pad}px margin")
    return faces


class ImageDecodeError(ValueError):
    """The bytes are not an image OpenCV can read: the caller's file, not a fault here."""


def image_from_bytes(data: bytes) -> np.ndarray:
    """Decode image bytes to numpy array (BGR)."""
    arr = np.frombuffer(data, np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR) if arr.size else None
    if img is None:
        raise ImageDecodeError("The file could not be read as an image (not a JPEG, PNG, WebP or BMP, or it is damaged).")
    return img


def image_from_base64(b64: str) -> np.ndarray:
    """Decode base64 image to numpy array."""
    import base64
    import binascii

    if "," in b64:
        b64 = b64.split(",", 1)[1]
    try:
        data = base64.b64decode(b64)
    except (binascii.Error, ValueError) as e:
        raise ImageDecodeError(f"The image data is not valid base64: {e}") from e
    return image_from_bytes(data)
