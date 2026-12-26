"""
Whether a face found in a picture is the face the caller asked about.

Callers send a face with a margin around it (the console's video check: half
the face's size on each side; its live webcam: a square 2.2 times the face; a
camera gateway: 0.6 of the face on each side), and say where in the picture
the face is (`face_box`, x1 y1 x2 y2 in its pixels). The detector here finds
every face in the picture, and the strongest is not always the one asked
about: when the caller's box is not on a face (shelves or a sign that its
detector took for one) and a real face is in the margin, that face used to be
read and its name sent back for a box that is not on it.

The face read is the one that agrees with the box (they overlap well, or one's
centre is inside the other and they are about the same size); with none
agreeing, there is no face there. The console's src/lib/faceAgreement.ts and
the functions' _shared/face-boxes.ts decide the same way.
"""
from __future__ import annotations

from typing import Any, List, Optional, Sequence, Tuple

# Boxes that overlap this much (intersection over union) are one face.
SAME_FACE_IOU = 0.3
# Boxes this many times apart in size are not one face, however placed.
SAME_FACE_SIZE_RATIO = 2.0

Box = Tuple[float, float, float, float]


def parse_box(value: Any) -> Optional[Box]:
    """A caller's [x1, y1, x2, y2] as a box, or None when it is not one."""
    if not isinstance(value, (list, tuple)) or len(value) != 4:
        return None
    try:
        x1, y1, x2, y2 = (float(v) for v in value)
    except (TypeError, ValueError):
        return None
    if not all(v == v and abs(v) != float("inf") for v in (x1, y1, x2, y2)) or x2 <= x1 or y2 <= y1:
        return None
    return (x1, y1, x2, y2)


def shifted(box: Optional[Box], by: float) -> Optional[Box]:
    """`box` in a picture with a border of `by` pixels added on every side."""
    return None if box is None else (box[0] + by, box[1] + by, box[2] + by, box[3] + by)


def iou(a: Sequence[float], b: Sequence[float]) -> float:
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else 0.0


def _centre_inside(inner: Sequence[float], outer: Sequence[float]) -> bool:
    cx, cy = (inner[0] + inner[2]) / 2.0, (inner[1] + inner[3]) / 2.0
    return outer[0] <= cx <= outer[2] and outer[1] <= cy <= outer[3]


def same_face(asked: Sequence[float], found: Sequence[float]) -> bool:
    """Whether two boxes (x1 y1 x2 y2) in one picture are the same face."""
    sa = max(asked[2] - asked[0], asked[3] - asked[1])
    sf = max(found[2] - found[0], found[3] - found[1])
    if sa <= 0 or sf <= 0:
        return False
    if max(sa, sf) / min(sa, sf) > SAME_FACE_SIZE_RATIO:
        return False
    if iou(asked, found) >= SAME_FACE_IOU:
        return True
    return _centre_inside(found, asked) or _centre_inside(asked, found)


def clamp(box: Sequence[float], width: float, height: float) -> Optional[Box]:
    """`box` cut to a picture of this size, or None when none of it is in it."""
    x1, y1 = max(0.0, float(box[0])), max(0.0, float(box[1]))
    x2, y2 = min(float(width), float(box[2])), min(float(height), float(box[3]))
    return (x1, y1, x2, y2) if x2 > x1 and y2 > y1 else None


def asked_faces(asked: Sequence[float], boxes: Sequence[Sequence[float]]) -> List[int]:
    """Indices of `boxes` that are the face at `asked`, the best overlap first."""
    agree = [i for i, b in enumerate(boxes) if same_face(asked, b)]
    return sorted(agree, key=lambda i: -iou(asked, boxes[i]))


def eyes_inside(eyes: Sequence[float], box: Sequence[float], slack: float = 0.15) -> bool:
    """Whether both eye centres (x0 y0 x1 y1) are inside `box`, grown by
    `slack` of its size on every side (a turned face's far eye sits at its
    box's edge)."""
    w, h = box[2] - box[0], box[3] - box[1]
    x1, y1, x2, y2 = box[0] - slack * w, box[1] - slack * h, box[2] + slack * w, box[3] + slack * h
    return all(x1 <= eyes[i] <= x2 and y1 <= eyes[i + 1] <= y2 for i in (0, 2))
