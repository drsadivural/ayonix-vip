"""
Several views of one face as one template.

A camera rarely gets one perfect view of a passing face: one frame is blurred,
the next turned, the next half in shadow. Each view's template is the true
face plus what that frame got wrong, and what each gets wrong differs, so
their mean is nearer the face than any one of them: fusing the views of a
track is the surest way to recognise a face no single view of which is good
enough (the Ayonix SDK's own advice: "fuse several frames of one probe track
at query time").

The rule is the SDK's for fusing a card photo with its gate photos: per
network, the mean of each view's unit vector for that network, put back at the
network's weight in the template. Here the mean is weighted by how good each
view is (the device's tracking.view_quality), so a sharp frontal view counts for more than
a blurred one. An engine with one network (ArcFace) is one segment.

Before fusing, a view that disagrees with the others (a tracker that switched
to the person walking past, a hand over the face) is left out: it would pull
the template away from the face.

gateway/service/edge/fusion.py is the same code, for a device's own engine.
"""
from __future__ import annotations

from typing import List, Optional, Sequence, Tuple

import numpy as np

# (size, weight) of each network's part of a template; one part by default.
Segments = Sequence[Tuple[int, float]]


def _parts(dim: int, segments: Optional[Segments]) -> List[Tuple[int, int, float]]:
    segs = list(segments or [])
    if not segs or sum(int(s) for s, _w in segs) != dim:
        return [(0, dim, 1.0)]
    out, start = [], 0
    for size, weight in segs:
        out.append((start, start + int(size), float(weight)))
        start += int(size)
    return out


def fuse(vectors: Sequence[Sequence[float]], weights: Optional[Sequence[float]] = None,
         segments: Optional[Segments] = None) -> np.ndarray:
    """One unit template from several of the same face (see the module)."""
    V = np.stack([np.asarray(v, dtype=np.float64).ravel() for v in vectors])
    w = np.ones(len(V)) if weights is None else np.clip(np.asarray(weights, dtype=np.float64), 1e-3, None)
    out = []
    for a, b, sw in _parts(V.shape[1], segments):
        part = V[:, a:b]
        norms = np.linalg.norm(part, axis=1, keepdims=True)
        norms[norms == 0] = 1.0
        m = (w[:, None] * (part / norms)).sum(axis=0)
        out.append(sw * m / (np.linalg.norm(m) + 1e-12))
    f = np.concatenate(out)
    return (f / (np.linalg.norm(f) + 1e-12)).astype(np.float32)


def cosine(a: Sequence[float], b: Sequence[float]) -> float:
    a = np.asarray(a, dtype=np.float64).ravel()
    b = np.asarray(b, dtype=np.float64).ravel()
    d = float(np.linalg.norm(a) * np.linalg.norm(b))
    return float(a @ b) / d if d > 0 else 0.0


def agreeing(vectors: Sequence[Sequence[float]], weights: Optional[Sequence[float]] = None,
             min_cosine: float = 0.2, segments: Optional[Segments] = None) -> List[bool]:
    """Which views to fuse: each must be at least `min_cosine` alike with the
    others fused (two views: with each other, else the better one alone).
    Never none: the best view stays when nothing agrees."""
    n = len(vectors)
    w = list(weights) if weights is not None else [1.0] * n
    keep = [True] * n
    if n < 2:
        return keep
    if n == 2:
        if cosine(vectors[0], vectors[1]) < min_cosine:
            keep[0 if w[0] < w[1] else 1] = False
        return keep
    for i in range(n):
        rest = [vectors[j] for j in range(n) if j != i]
        rest_w = [w[j] for j in range(n) if j != i]
        if cosine(vectors[i], fuse(rest, rest_w, segments)) < min_cosine:
            keep[i] = False
    if not any(keep):
        keep[int(np.argmax(w))] = True
    return keep
