"""
Faces in frames, with OpenCV: the YuNet detector, how good each face's
picture is, and the face crops sent on.

YuNet (OpenCV Zoo, MIT licence) finds faces and their five landmarks fast
enough on a CPU for several cameras at a few frames a second. The model comes
from the server with the agent (/edge/models/yunet.onnx).

Blur and light are measured, not corrected. Sharpening, deblurring and
exposure fixes were tried on real camera faces against their enrolment photos
and lowered the engine's scores about as often as they raised them: the
engine reads a face better from its own pixels than from pixels made up for
it. What helps is choosing: a track keeps its sharpest, best-lit views
(tracking.py), and the server fuses them into one template.
"""
from __future__ import annotations

import math
import os
from pathlib import Path
from typing import Any, Dict, List, Optional

from .tracking import FaceDet, face_pose

# Frames are searched at most this size (the longer side): enough for faces
# about 20 px wide in a 1080p frame, and far cheaper than full resolution.
DETECT_MAX_SIDE = 960
# On a small board (a Raspberry Pi's) a third of a 1080p frame's side: faces
# from about 40 px, under half the work. Smaller faces are too small for a
# sure match anyway; the face is found as it comes nearer. AYONIX_EDGE_DETECT_SIDE
# sets either.
DETECT_SMALL_SIDE = 640
# The detector reports faces down to this score. Those under the tracker's
# own bar (FaceTracker.high_score, 0.75) only keep an existing track going
# through blur or partial cover: they start no track and send no view.
DETECT_LOW_SCORE = 0.5


def model_candidates() -> List[Path]:
    env = os.environ.get("AYONIX_EDGE_DETECTOR", "").strip()
    here = Path(__file__).resolve()
    out = [Path(env)] if env else []
    # Installed layouts: next to the program, or in the state directory.
    out += [
        here.parents[2] / "models" / "yunet.onnx",          # <app>/models (source installs)
        here.parents[3] / "models" / "yunet.onnx",
    ]
    home = os.environ.get("AYONIX_GATEWAY_HOME", "").strip()
    if home:
        out.append(Path(home) / "models" / "yunet.onnx")
    return out


def find_model() -> Optional[str]:
    for p in model_candidates():
        if p.is_file() and p.stat().st_size > 0:
            return str(p)
    return None


def container_candidates() -> List[Path]:
    """Where an encrypted container (models.AyonixMLW) with the detector may be."""
    from . import modelbox

    env = os.environ.get("AYONIX_EDGE_MODELBOX", "").strip()
    here = Path(__file__).resolve()
    out = [Path(env)] if env else []
    out += [here.parents[2] / "models" / modelbox.DEFAULT_NAME,
            here.parents[3] / "models" / modelbox.DEFAULT_NAME]
    home = os.environ.get("AYONIX_GATEWAY_HOME", "").strip()
    if home:
        out += [Path(home) / "models" / modelbox.DEFAULT_NAME,
                Path(home) / "models" / "arcface" / modelbox.DEFAULT_NAME]
    return out


def find_container() -> Optional[str]:
    for p in container_candidates():
        if p.is_file() and p.stat().st_size > 0:
            return str(p)
    return None


def yunet_bytes() -> Optional[bytes]:
    """The detector's weights from the encrypted container, decrypted in
    memory, or None when there is no container with a detector in it."""
    path = find_container()
    if not path:
        return None
    from . import modelbox

    members = modelbox.load(path, machine=modelbox.machine_from_licence())
    return members.get("yunet") or members.get("detector_yunet")


def detector_source():
    """What to build the detector from: the container's bytes when present
    (preferred, in memory), else a plaintext model path, else None."""
    data = yunet_bytes()
    if data is not None:
        return data
    return find_model()


def detector_status() -> Dict[str, Any]:
    """Whether faces can be found here: OpenCV importable and the model present."""
    try:
        import cv2  # noqa: F401
        has_cv2 = hasattr(cv2, "FaceDetectorYN")
    except Exception as exc:  # pragma: no cover - depends on the device
        return {"ok": False, "detail": f"OpenCV not installed ({exc.__class__.__name__})"}
    if not has_cv2:  # pragma: no cover
        return {"ok": False, "detail": "this OpenCV has no FaceDetectorYN (4.5.4 or later needed)"}
    container = find_container()
    if container:
        try:
            if yunet_bytes() is not None:
                return {"ok": True, "detector": "yunet", "model": container, "secured": True}
        except Exception as exc:  # noqa: BLE001 - say why the container will not open
            return {"ok": False, "detail": f"the model file will not open ({exc})"}
    model = find_model()
    if not model:
        return {"ok": False, "detail": "face detector model not found (yunet.onnx or models.AyonixMLW)"}
    return {"ok": True, "detector": "yunet", "model": model, "secured": False}


def detect_side(small: bool) -> int:
    """How large frames are searched: AYONIX_EDGE_DETECT_SIDE, else by the device."""
    try:
        value = int(os.environ.get("AYONIX_EDGE_DETECT_SIDE", "0"))
    except ValueError:
        value = 0
    if 160 <= value <= 4096:
        return value
    return DETECT_SMALL_SIDE if small else DETECT_MAX_SIDE


class YuNet:
    def __init__(self, model, score_threshold: float = DETECT_LOW_SCORE, nms_threshold: float = 0.3, top_k: int = 100,
                 max_side: int = DETECT_MAX_SIDE):
        # `model` is a file path (str/Path) or the detector's bytes (from the
        # encrypted container). FaceDetectorYN.create takes only a path, so
        # bytes are held in an in-memory file for the detector's lifetime; the
        # plaintext never reaches the disk.
        import cv2

        self._cv2 = cv2
        self._size = (320, 320)
        self.max_side = int(max_side)
        self._mem = None
        if isinstance(model, (bytes, bytearray)):
            from . import modelbox

            self._mem = modelbox.MemFile(bytes(model))
            path = self._mem.path
        else:
            path = str(model)
        self._det = cv2.FaceDetectorYN.create(path, "", self._size, score_threshold, nms_threshold, top_k)

    def close(self) -> None:
        if self._mem is not None:
            self._mem.close()
            self._mem = None

    def __del__(self):  # pragma: no cover - best effort
        self.close()

    def detect(self, frame) -> List[FaceDet]:
        cv2 = self._cv2
        h, w = frame.shape[:2]
        scale = min(1.0, self.max_side / float(max(h, w)))
        img = frame if scale >= 1.0 else cv2.resize(frame, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
        ih, iw = img.shape[:2]
        if (iw, ih) != self._size:
            self._det.setInputSize((iw, ih))
            self._size = (iw, ih)
        _, faces = self._det.detect(img)
        out: List[FaceDet] = []
        if faces is None:
            return out
        inv = 1.0 / scale
        for f in faces:
            pts = [(float(f[4 + 2 * i]) * inv, float(f[5 + 2 * i]) * inv) for i in range(5)]
            # Image-left first, whichever way the detector lists them.
            if pts[0][0] > pts[1][0]:
                pts[0], pts[1] = pts[1], pts[0]
            if pts[3][0] > pts[4][0]:
                pts[3], pts[4] = pts[4], pts[3]
            out.append(FaceDet(
                box=(float(f[0]) * inv, float(f[1]) * inv, float(f[2]) * inv, float(f[3]) * inv),
                landmarks=pts,
                score=float(f[14]),
            ))
        return out


# Sharpness is measured with the face scaled so its eyes are this far apart
# (never enlarged): about the engine's own scale, where blur that matters to
# it shows and blur that does not (a large face slightly soft) does not.
SHARP_EYES = 32.0


def face_metrics(frame, det: FaceDet) -> Dict[str, float]:
    """What a face's pixels say about it: how sharp it is (tracking.SHARP_*),
    how bright (0..255), and what share of it is washed out or in shadow.

    The face's middle (eyes to chin, cheek to cheek) is measured, not its box,
    which takes in hair and background. Sharpness is the fine detail
    (Laplacian) over the contrast, so a dim face and a bright one compare."""
    import cv2
    import numpy as np

    pose = face_pose(det)
    if pose is None:
        return {}
    eye_dist = pose[2]
    h, w = frame.shape[:2]
    x, y, bw, bh = det.box
    x0, x1 = int(max(0, x + 0.15 * bw)), int(min(w, x + 0.85 * bw))
    y0, y1 = int(max(0, y + 0.2 * bh)), int(min(h, y + 0.9 * bh))
    if x1 - x0 < 6 or y1 - y0 < 6:
        return {}
    region = frame[y0:y1, x0:x1]
    gray = cv2.cvtColor(region, cv2.COLOR_BGR2GRAY) if region.ndim == 3 else region
    s = min(1.0, SHARP_EYES / eye_dist)
    g = gray
    if s < 1.0:
        g = cv2.resize(gray, (max(6, round(gray.shape[1] * s)), max(6, round(gray.shape[0] * s))),
                       interpolation=cv2.INTER_AREA)
    g = g.astype(np.float32)
    sharpness = float(cv2.Laplacian(g, cv2.CV_32F, ksize=3).var()) / (float(g.var()) + 25.0)
    return {
        "sharpness": round(sharpness, 4),
        "brightness": round(float(gray.mean()), 1),
        "clipped": round(float((gray >= 250).mean()), 3),
        "dark": round(float((gray <= 10).mean()), 3),
    }


def crop_face(frame, det: FaceDet, margin: float = 0.6, max_side: int = 400, jpeg_quality: int = 90) -> Optional[Dict[str, Any]]:
    """The face with room around it, as JPEG, and its landmarks in the crop.

    The room matters: the engine that makes the template (the server's, or
    the device's own) finds the face again in what it is given, and needs to
    see the whole head to do it well.
    """
    import cv2

    h, w = frame.shape[:2]
    x, y, bw, bh = det.box
    cx, cy = x + bw / 2.0, y + bh / 2.0
    side = max(bw, bh) * (1.0 + 2.0 * margin)
    x0, y0 = int(max(0, cx - side / 2)), int(max(0, cy - side / 2))
    x1, y1 = int(min(w, cx + side / 2)), int(min(h, cy + side / 2))
    if x1 - x0 < 24 or y1 - y0 < 24:
        return None
    crop = frame[y0:y1, x0:x1]
    s = min(1.0, max_side / float(max(crop.shape[0], crop.shape[1])))
    if s < 1.0:
        crop = cv2.resize(crop, (max(1, int(crop.shape[1] * s)), max(1, int(crop.shape[0] * s))), interpolation=cv2.INTER_AREA)
    ok, buf = cv2.imencode(".jpg", crop, [int(cv2.IMWRITE_JPEG_QUALITY), jpeg_quality])
    if not ok:
        return None
    return {
        "jpeg": buf.tobytes(),
        "landmarks": [[round((px - x0) * s, 1), round((py - y0) * s, 1)] for px, py in det.landmarks],
        "bbox": [round((x - x0) * s, 1), round((y - y0) * s, 1), round(bw * s, 1), round(bh * s, 1)],
        "frame_bbox": [round(v, 1) for v in det.box],
        "size": [int(crop.shape[1]), int(crop.shape[0])],
    }


def encode_preview(frame, max_width: int = 960, quality: int = 70):
    """A frame for live view: at most `max_width` wide, as JPEG.

    Returns (jpeg, scale, width, height), the scale being the preview's size
    over the frame's (what face boxes are multiplied by), or None.
    """
    import cv2

    h, w = frame.shape[:2]
    scale = min(1.0, max_width / float(w)) if w else 1.0
    img = frame if scale >= 1.0 else cv2.resize(frame, (max(1, int(w * scale)), max(1, int(h * scale))), interpolation=cv2.INTER_AREA)
    ok, buf = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), int(quality)])
    if not ok:
        return None
    return buf.tobytes(), scale, int(img.shape[1]), int(img.shape[0])


# ── what a person wears ───────────────────────────────────────

LOOK_HUE_BINS = 12
LOOK_BINS = LOOK_HUE_BINS + 4


def _look_histogram(pixels) -> Optional[List[float]]:
    """16 shares: 12 hues (shared between the two nearest bins) for coloured
    pixels, 4 lightness steps for grey or dark ones. The console's
    personAppearance.histogram counts the same way."""
    import numpy as np

    if pixels is None or pixels.size == 0:
        return None
    p = pixels.reshape(-1, 3).astype(np.float32) / 255.0
    if len(p) < 24:
        return None
    b, g, r = p[:, 0], p[:, 1], p[:, 2]
    mx = p.max(axis=1)
    mn = p.min(axis=1)
    c = mx - mn
    sat = np.where(mx > 0, c / np.maximum(mx, 1e-6), 0.0)
    grey = (sat < 0.25) | (mx < 0.2)
    hist = np.zeros(LOOK_BINS, dtype=np.float64)
    np.add.at(hist, LOOK_HUE_BINS + np.minimum(3, np.floor(mx[grey] * 4).astype(int)), 1.0)
    col = ~grey
    if col.any():
        rc, gc, bc, mc, cc = r[col], g[col], b[col], mx[col], np.maximum(c[col], 1e-6)
        hue = np.where(mc == rc, np.mod((gc - bc) / cc, 6.0),
                       np.where(mc == gc, (bc - rc) / cc + 2.0, (rc - gc) / cc + 4.0))
        hue = np.mod(hue * 60.0 + 360.0, 360.0)
        f = hue / (360.0 / LOOK_HUE_BINS) - 0.5
        lo = np.floor(f).astype(int)
        w = f - lo
        np.add.at(hist, np.mod(lo, LOOK_HUE_BINS), 1.0 - w)
        np.add.at(hist, np.mod(lo + 1, LOOK_HUE_BINS), w)
    hist /= len(p)
    return [round(float(v), 5) for v in hist]


def person_look(frame, det: FaceDet) -> Optional[Dict[str, List[float]]]:
    """What the person of a face wears: the hair or hat just above the face
    and the clothes just below the chin, as colour histograms; None when the
    clothes are not in the picture. Regions are read every few pixels, a few
    thousand at most: colours, not detail."""
    h, w = frame.shape[:2]
    x, y, bw, bh = det.box
    cx = x + bw / 2.0

    def region(x0: float, y0: float, x1: float, y1: float):
        area = max(0.0, x1 - x0) * max(0.0, y1 - y0)
        if area <= 0:
            return None
        ax, ay, bx, by = max(0.0, x0), max(0.0, y0), min(float(w), x1), min(float(h), y1)
        inside = max(0.0, bx - ax) * max(0.0, by - ay)
        if inside / area < 0.6:
            return None
        step = max(1, int(math.sqrt(inside / 4000.0)))
        return frame[int(ay):int(by):step, int(ax):int(bx):step]

    out: Dict[str, List[float]] = {}
    for name, rect in (("head", (cx - bw * 0.35, y - bh * 0.3, cx + bw * 0.35, y + bh * 0.05)),
                       ("torso", (cx - bw, y + bh * 1.25, cx + bw, y + bh * 2.6))):
        hist = _look_histogram(region(*rect))
        if hist is not None:
            out[name] = hist
    return out if "torso" in out else None
