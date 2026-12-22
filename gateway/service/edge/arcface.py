"""
The device's own face engine when no Ayonix FRS engine runs on it: ArcFace
(InsightFace's buffalo_l models: SCRFD det_10g finds the face and its five
landmarks, w600k_r50 makes the 512-value template).

It is the server's ArcFace pipeline, step for step (inference-server/app/
face_engine.py: detect_faces_offline and the /extract route, and geometry.py):
the same detector input size and threshold, the same keypoint decoding and
non-maximum suppression, the same checks on a face's size and shape, the same
alignment and normalisation. So a template made here can be matched against
the server's gallery of "arcface-v1.0" templates, made from the enrolment
photos by the server's own copy of these models. gateway/tests/
test_arcface.py checks the two pipelines against each other on real images.

It runs on whatever the device has: onnxruntime when it is installed, else
OpenCV's own network runner (OpenCV is already here for face detection), so
an AI box needs nothing new installed. The model files come from the server,
never from the internet (models.py).
"""
from __future__ import annotations

import logging
import os
import threading
import time
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

logger = logging.getLogger("ayonix.edge.arcface")

MODEL_VERSION = "arcface-v1.0"
DIM = 512
DETECTOR = "det_10g.onnx"
RECOGNISER = "w600k_r50.onnx"
MODEL_FILES = (DETECTOR, RECOGNISER)

# The server's settings (inference-server: settings.detection_threshold, and
# detect_faces_offline's own numbers).
DETECTION_THRESHOLD = 0.5
NMS_THRESHOLD = 0.35
MAX_DETECTION_SIZE = 640
# The margin added round a close-up whose face runs off the photo's edges
# (face_engine.CLOSEUP_MARGIN).
CLOSEUP_MARGIN = 0.25

# The canonical five points ArcFace was trained on, on a 112 x 112 crop: left
# eye, right eye, nose tip, left and right mouth corners (geometry.py).
ARCFACE_TEMPLATE_112 = np.array(
    [
        [38.2946, 51.6963],
        [73.5318, 51.5014],
        [56.0252, 71.7366],
        [41.5493, 92.3655],
        [70.7299, 92.2041],
    ],
    dtype=np.float32,
)


# ── the server's geometry (geometry.py) ─────────────────────────────────────

def decode_kps(anchor_x: float, anchor_y: float, deltas, stride: int) -> np.ndarray:
    d = np.asarray(deltas, dtype=np.float32).reshape(-1, 2)
    out = np.empty_like(d)
    out[:, 0] = anchor_x + d[:, 0] * stride
    out[:, 1] = anchor_y + d[:, 1] * stride
    return out


def similarity_transform(src: np.ndarray, dst: np.ndarray) -> np.ndarray:
    """Least-squares similarity (Umeyama) taking `src` onto `dst`, as a 2 x 3 matrix."""
    src = np.asarray(src, dtype=np.float64)
    dst = np.asarray(dst, dtype=np.float64)
    if src.shape != dst.shape or src.ndim != 2 or src.shape[1] != 2:
        raise ValueError(f"src and dst must both be (N, 2); got {src.shape} and {dst.shape}")
    n = src.shape[0]
    if n < 2:
        raise ValueError(f"need at least 2 point pairs, got {n}")
    src_mean, dst_mean = src.mean(axis=0), dst.mean(axis=0)
    src_c, dst_c = src - src_mean, dst - dst_mean
    cov = (dst_c.T @ src_c) / n
    u, d, vt = np.linalg.svd(cov)
    s = np.ones(2)
    if np.linalg.det(u) * np.linalg.det(vt) < 0:
        s[1] = -1.0
    rotation = u @ np.diag(s) @ vt
    src_var = (src_c ** 2).sum() / n
    scale = 1.0 if src_var <= 1e-12 else float((d * s).sum() / src_var)
    m = np.zeros((2, 3), dtype=np.float64)
    m[:, :2] = scale * rotation
    m[:, 2] = dst_mean - (scale * rotation) @ src_mean
    return m.astype(np.float32)


# ── the server's pipeline (face_engine.py) ──────────────────────────────────

def preprocess_frame(image: np.ndarray) -> np.ndarray:
    """3-channel BGR uint8, brightened when dark or flat, as the server's ArcFace does."""
    import cv2

    frame = image
    if frame.ndim == 2:
        frame = cv2.cvtColor(frame, cv2.COLOR_GRAY2BGR)
    elif frame.ndim == 3 and frame.shape[2] == 4:
        frame = cv2.cvtColor(frame, cv2.COLOR_BGRA2BGR)
    if frame.dtype != np.uint8:
        frame = np.clip(frame, 0, 255).astype(np.uint8)
    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    mean_luma = float(np.mean(gray)) if gray.size else 128.0
    contrast = float(np.std(gray)) if gray.size else 64.0
    if mean_luma < 85.0 or contrast < 34.0:
        gamma = float(np.clip(np.log(0.58) / np.log(max(mean_luma / 255.0, 0.08)), 0.65, 1.55))
        lut = np.array([np.clip(((i / 255.0) ** gamma) * 255.0, 0, 255) for i in range(256)], dtype=np.uint8)
        frame = cv2.LUT(frame, lut)
        frame = cv2.GaussianBlur(frame, (3, 3), 0)
        ycrcb = cv2.cvtColor(frame, cv2.COLOR_BGR2YCrCb)
        y, cr, cb = cv2.split(ycrcb)
        y = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8)).apply(y)
        frame = cv2.cvtColor(cv2.merge((y, cr, cb)), cv2.COLOR_YCrCb2BGR)
    return np.ascontiguousarray(frame)


def detection_size_for(h: int, w: int) -> int:
    """The detector input that holds an h x w image without enlarging it (a multiple of 32, at least 160)."""
    return max(160, -(-max(h, w) // 32) * 32)


def preprocess_for_fd(image: np.ndarray, input_size: Tuple[int, int]) -> Tuple[np.ndarray, Dict[str, Any]]:
    import cv2

    h, w = image.shape[:2]
    in_h, in_w = int(input_size[0]), int(input_size[1])
    scale = min(in_w / max(w, 1), in_h / max(h, 1))
    new_w, new_h = max(1, int(round(w * scale))), max(1, int(round(h * scale)))
    resized = cv2.resize(image, (new_w, new_h), interpolation=cv2.INTER_LINEAR)
    pad_x, pad_y = (in_w - new_w) // 2, (in_h - new_h) // 2
    letterboxed = np.zeros((in_h, in_w, 3), dtype=np.uint8)
    letterboxed[pad_y:pad_y + new_h, pad_x:pad_x + new_w] = resized
    rgb = cv2.cvtColor(letterboxed, cv2.COLOR_BGR2RGB)
    tensor = (rgb.transpose(2, 0, 1)[None].astype(np.float32) - 127.5) / 128.0
    return tensor, {"shape": [h, w, 3], "fdInputSize": [in_h, in_w], "scale": float(scale),
                    "padX": int(pad_x), "padY": int(pad_y)}


def _sigmoid(x):
    return 1.0 / (1.0 + np.exp(-x))


def _softmax(x):
    e = np.exp(x - np.max(x, axis=-1, keepdims=True))
    return e / e.sum(axis=-1, keepdims=True)


def postprocess_fd(outputs: Sequence[np.ndarray], meta: Dict[str, Any], score_thresh: float = 0.5):
    """(boxes, scores, keypoints) in the image's pixels, from SCRFD's nine outputs:
    scores, then boxes, then keypoints, each for strides 8, 16 and 32."""
    input_size = tuple(meta.get("fdInputSize", [640, 640]))
    fmc, strides = 3, [8, 16, 32]
    bboxes_list: List[List[float]] = []
    scores_list: List[float] = []
    kps_list: List[np.ndarray] = []
    has_kps = len(outputs) >= fmc * 3
    for idx in range(fmc):
        scores_raw = np.asarray(outputs[idx])
        bbox_raw = np.asarray(outputs[idx + fmc])
        kps_raw = np.asarray(outputs[idx + fmc * 2]).reshape(-1, 10) if has_kps else None
        if scores_raw.ndim > 1 and scores_raw.shape[-1] == 2:
            scores = _softmax(scores_raw.reshape(-1, 2))[:, 1]
        else:
            scores = scores_raw.reshape(-1)
            if np.min(scores) < 0.0 or np.max(scores) > 1.0:
                scores = _sigmoid(scores)
        bbox_preds = bbox_raw.reshape(-1, 4)
        height = max(1, input_size[0] // strides[idx])
        width = max(1, input_size[1] // strides[idx])
        anchors_per_cell = max(1, len(scores) // max(height * width, 1))
        for i in np.where(scores > score_thresh)[0]:
            if i >= len(bbox_preds):
                continue
            cell_idx = i // anchors_per_cell
            anchor_y = (cell_idx // width) * strides[idx]
            anchor_x = (cell_idx % width) * strides[idx]
            pred = bbox_preds[i]
            bboxes_list.append([anchor_x - pred[0] * strides[idx], anchor_y - pred[1] * strides[idx],
                                anchor_x + pred[2] * strides[idx], anchor_y + pred[3] * strides[idx]])
            scores_list.append(float(scores[i]))
            if kps_raw is not None and i < len(kps_raw):
                kps_list.append(decode_kps(anchor_x, anchor_y, kps_raw[i], strides[idx]))
    if not bboxes_list:
        return (np.zeros((0, 4), np.float32), np.zeros((0,), np.float32), np.zeros((0, 5, 2), np.float32))
    bboxes = np.array(bboxes_list, dtype=np.float32)
    scores = np.array(scores_list, dtype=np.float32)
    scale = float(meta.get("scale", 1.0)) or 1.0
    pad_x, pad_y = float(meta.get("padX", 0.0)), float(meta.get("padY", 0.0))
    bboxes[:, [0, 2]] = (bboxes[:, [0, 2]] - pad_x) / scale
    bboxes[:, [1, 3]] = (bboxes[:, [1, 3]] - pad_y) / scale
    orig_h, orig_w = meta.get("shape", [0, 0, 0])[:2]
    bboxes[:, [0, 2]] = np.clip(bboxes[:, [0, 2]], 0, max(orig_w - 1, 0))
    bboxes[:, [1, 3]] = np.clip(bboxes[:, [1, 3]], 0, max(orig_h - 1, 0))
    if len(kps_list) == len(bboxes_list):
        kpss = np.array(kps_list, dtype=np.float32)
        kpss[:, :, 0] = (kpss[:, :, 0] - pad_x) / scale
        kpss[:, :, 1] = (kpss[:, :, 1] - pad_y) / scale
    else:
        kpss = np.zeros((0, 5, 2), dtype=np.float32)
    return bboxes, scores, kpss


def nms(bboxes: np.ndarray, scores: np.ndarray, thresh: float = NMS_THRESHOLD) -> List[int]:
    if len(bboxes) == 0:
        return []
    x1, y1, x2, y2 = bboxes[:, 0], bboxes[:, 1], bboxes[:, 2], bboxes[:, 3]
    areas = (x2 - x1) * (y2 - y1)
    order = scores.argsort()[::-1]
    keep: List[int] = []
    while order.size > 0:
        i = order[0]
        keep.append(int(i))
        xx1 = np.maximum(x1[i], x1[order[1:]])
        yy1 = np.maximum(y1[i], y1[order[1:]])
        xx2 = np.minimum(x2[i], x2[order[1:]])
        yy2 = np.minimum(y2[i], y2[order[1:]])
        w = np.maximum(0, xx2 - xx1)
        h = np.maximum(0, yy2 - yy1)
        iou = (w * h) / (areas[i] + areas[order[1:]] - w * h + 1e-6)
        order = order[np.where(iou <= thresh)[0] + 1]
    return keep


def _bbox_fraction_landmarks(x1: float, y1: float, x2: float, y2: float) -> np.ndarray:
    w, h = x2 - x1, y2 - y1
    return np.array([
        [x1 + w * 0.3, y1 + h * 0.35],
        [x1 + w * 0.7, y1 + h * 0.35],
        [x1 + w * 0.5, y1 + h * 0.55],
        [x1 + w * 0.35, y1 + h * 0.75],
        [x1 + w * 0.65, y1 + h * 0.75],
    ], dtype=np.float32)


def landmarks_for(kps, x1: float, y1: float, x2: float, y2: float) -> np.ndarray:
    """The detector's own keypoints, unless they are broken."""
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


def align_face(image: np.ndarray, landmarks_5: np.ndarray, size: int = 112) -> np.ndarray:
    import cv2

    dst = ARCFACE_TEMPLATE_112 * (float(size) / 112.0)
    try:
        m = similarity_transform(np.asarray(landmarks_5, dtype=np.float32), dst)
    except ValueError:
        m = None
    if m is None or not np.all(np.isfinite(m)):
        h, w = image.shape[:2]
        cx, cy = w // 2, h // 2
        half = min(cx, cy, 56)
        return cv2.resize(image[cy - half:cy + half, cx - half:cx + half], (size, size))
    return cv2.warpAffine(image, m, (size, size), borderValue=0)


def preprocess_for_fr(aligned: np.ndarray) -> np.ndarray:
    import cv2

    img = cv2.resize(aligned, (112, 112), interpolation=cv2.INTER_LINEAR)
    img = cv2.cvtColor(img, cv2.COLOR_BGR2RGB)
    img = (np.transpose(img, (2, 0, 1)).astype(np.float32) - 127.5) / 127.5
    return np.expand_dims(img, axis=0)


def add_closeup_margin(image: np.ndarray, fraction: float = CLOSEUP_MARGIN) -> Tuple[np.ndarray, int]:
    import cv2

    h, w = image.shape[:2]
    pad = max(1, int(round(max(h, w) * fraction)))
    pixels = image.reshape(h, w, -1)
    edge = np.concatenate([pixels[0], pixels[-1], pixels[:, 0], pixels[:, -1]]).mean(axis=0)
    fill = tuple(float(c) for c in edge) if image.ndim == 3 else float(edge[0])
    return cv2.copyMakeBorder(image, pad, pad, pad, pad, cv2.BORDER_CONSTANT, value=fill), pad


# ── running the two networks ────────────────────────────────────────────────

def _scrfd_order(outputs: Sequence[np.ndarray]) -> List[np.ndarray]:
    """SCRFD's outputs in the order postprocess_fd reads them: scores, boxes,
    keypoints, each from the finest stride (the most anchors) to the coarsest.
    Sorted by shape, so it does not matter in which order a runner gives them."""
    arrays = [np.asarray(o) for o in outputs]
    groups: Dict[int, List[np.ndarray]] = {1: [], 4: [], 10: []}
    for a in arrays:
        last = a.shape[-1] if a.ndim else 0
        if last not in groups:
            raise ValueError(f"unexpected detector output of shape {a.shape}")
        groups[last].append(a)
    if any(len(g) != 3 for g in groups.values()):
        raise ValueError("the detector does not give scores, boxes and keypoints for three strides")
    for g in groups.values():
        g.sort(key=lambda a: a.reshape(-1, a.shape[-1]).shape[0], reverse=True)
    return groups[1] + groups[4] + groups[10]


class _OrtNet:
    def __init__(self, source):
        # `source` is a file path (str) or the model's bytes (from an encrypted
        # container); onnxruntime takes either.
        import onnxruntime as ort

        opts = ort.SessionOptions()
        threads = os.environ.get("AYONIX_EDGE_ENGINE_THREADS")
        if threads and threads.isdigit():
            opts.intra_op_num_threads = int(threads)
        self.session = ort.InferenceSession(source, sess_options=opts, providers=["CPUExecutionProvider"])
        self.input = self.session.get_inputs()[0].name

    def run(self, tensor: np.ndarray) -> List[np.ndarray]:
        return list(self.session.run(None, {self.input: tensor}))


class _CvNet:
    def __init__(self, source):
        import cv2

        if isinstance(source, (bytes, bytearray)):
            from . import modelbox

            self.net = modelbox.cv_net(bytes(source))
        else:
            self.net = cv2.dnn.readNetFromONNX(source)
        self.names = list(self.net.getUnconnectedOutLayersNames())

    def run(self, tensor: np.ndarray) -> List[np.ndarray]:
        self.net.setInput(tensor)
        out = self.net.forward(self.names)
        return [np.asarray(o) for o in out]


def available_backend(prefer: str = "auto") -> str:
    """"onnxruntime" when it can be imported (and is not refused), else "opencv"."""
    choice = (prefer or "auto").strip().lower()
    if choice in ("opencv", "cv2"):
        return "opencv"
    try:
        import onnxruntime  # noqa: F401
        return "onnxruntime"
    except Exception:
        if choice == "onnxruntime":
            raise
        return "opencv"


class ArcFace:
    """The two networks, loaded once, and the server's way of using them.

    One call at a time: the networks are not shared between threads.
    """

    model_version = MODEL_VERSION
    dim = DIM

    def __init__(self, models_dir: str, backend: str = "auto"):
        from . import modelbox

        self.backend = available_backend(backend)
        # Prefer the encrypted container (models.AyonixMLW): the networks are
        # verified and decrypted in memory, never read from disk in the clear.
        # A plain det_10g.onnx / w600k_r50.onnx is still taken when there is no
        # container, so a box part-way through a rollout keeps working.
        box_path = os.path.join(models_dir, modelbox.DEFAULT_NAME)
        self.secured = False
        if os.path.isfile(box_path):
            members = modelbox.load(box_path, machine=modelbox.machine_from_licence())
            for role in ("detector", "recogniser"):
                if role not in members:
                    raise FileNotFoundError(f"the model file has no {role}")
            det, rec = members["detector"], members["recogniser"]
            self.secured = True
        else:
            det = os.path.join(models_dir, DETECTOR)
            rec = os.path.join(models_dir, RECOGNISER)
            for p in (det, rec):
                if not os.path.isfile(p):
                    raise FileNotFoundError(f"model file not found: {p}")
        t0 = time.monotonic()
        make = _OrtNet if self.backend == "onnxruntime" else _CvNet
        self._det = make(det)
        self._rec = make(rec)
        self._lock = threading.Lock()
        self.load_seconds = round(time.monotonic() - t0, 2)

    def detect(self, image: np.ndarray, max_faces: int = 1,
               threshold: float = DETECTION_THRESHOLD) -> List[Dict[str, Any]]:
        """The faces (best first) with their templates, as detect_faces_offline gives them."""
        image = preprocess_frame(image)
        h, w = image.shape[:2]
        size = min(MAX_DETECTION_SIZE, detection_size_for(h, w))
        tensor, meta = preprocess_for_fd(image, (size, size))
        with self._lock:
            outputs = _scrfd_order(self._det.run(tensor))
        bboxes, scores, kpss = postprocess_fd(outputs, meta, score_thresh=max(threshold, 0.50))
        if len(bboxes) == 0:
            return []
        keep = nms(bboxes, scores, NMS_THRESHOLD)
        have_kps = len(kpss) == len(bboxes)
        bboxes, scores = bboxes[keep][:max_faces], scores[keep][:max_faces]
        kps_list = list(kpss[keep][:max_faces]) if have_kps else [None] * len(bboxes)
        faces: List[Dict[str, Any]] = []
        for bbox, score, kps in zip(bboxes, scores, kps_list):
            x1, y1, x2, y2 = bbox.astype(int)
            x1, y1, x2, y2 = max(0, x1), max(0, y1), min(w, x2), min(h, y2)
            bw, bh = x2 - x1, y2 - y1
            if bw < 24 or bh < 24:
                continue
            aspect = bw / max(1, bh)
            if aspect < 0.55 or aspect > 1.60:
                continue
            if min(bw, bh) < 48 and float(score) < 0.60:
                continue
            landmarks = landmarks_for(kps, x1, y1, x2, y2)
            aligned = align_face(image, landmarks)
            with self._lock:
                out = self._rec.run(preprocess_for_fr(aligned))[0]
            emb = np.asarray(out, dtype=np.float32).ravel()
            n = float(np.linalg.norm(emb))
            if n > 0:
                emb = emb / n
            faces.append({
                "bbox": [float(x1), float(y1), float(x2), float(y2)],
                "confidence": float(score),
                "landmarks": landmarks.tolist(),
                "embedding": emb,
            })
        return faces

    def embed(self, image: np.ndarray, closeup_retry: bool = False) -> Optional[Dict[str, Any]]:
        """The main face's template, as the server's /extract gives it; None when there is no face.
        `closeup_retry`: when no face is found, look again with a margin round the image."""
        faces = self.detect(image, max_faces=1)
        if not faces and closeup_retry:
            padded, pad = add_closeup_margin(image)
            faces = self.detect(padded, max_faces=1)
            ih, iw = image.shape[:2]
            for f in faces:
                x1, y1, x2, y2 = f["bbox"]
                f["bbox"] = [float(min(max(x1 - pad, 0), iw)), float(min(max(y1 - pad, 0), ih)),
                             float(min(max(x2 - pad, 0), iw)), float(min(max(y2 - pad, 0), ih))]
                f["landmarks"] = [[float(x - pad), float(y - pad)] for x, y in f["landmarks"]]
                f["closeup_margin"] = True
        return faces[0] if faces else None
