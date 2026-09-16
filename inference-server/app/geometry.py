"""
Pure-numpy geometry for the offline recognition pipeline.

Deliberately free of cv2, onnxruntime and insightface so the parts that decide
whether a face matches can be unit-tested without installing several hundred
megabytes of ML wheels. `face_engine` imports from here; nothing here imports
from `face_engine`.

Everything in this module exists to serve one thing: giving ArcFace the face
crop it was trained on. ArcFace embeddings are computed on a 112x112 crop in
which the eyes, nose and mouth corners sit at fixed canonical positions. Feed
it a crop aligned some other way and the embedding moves — not by a little,
and not in a way a similarity threshold can recover.
"""
from __future__ import annotations

import numpy as np

# The canonical 5-point destination ArcFace was trained against, in pixels on
# a 112x112 crop: left eye, right eye, nose tip, left mouth corner, right
# mouth corner. These specific numbers are part of the model contract, not a
# tunable — changing them changes every embedding the model produces.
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


def arcface_template(output_size: int = 112) -> np.ndarray:
    """The canonical 5 points scaled to a square crop of `output_size`."""
    if output_size <= 0:
        raise ValueError(f"output_size must be positive, got {output_size}")
    return ARCFACE_TEMPLATE_112 * (float(output_size) / 112.0)


def decode_kps(anchor_x: float, anchor_y: float, deltas, stride: int) -> np.ndarray:
    """
    Turn one anchor's SCRFD keypoint regression into absolute (5, 2) pixels.

    SCRFD predicts each landmark as an offset from the anchor centre in units
    of the feature stride — the same encoding it uses for box edges. The
    detector computes these in the same forward pass as the boxes, so reading
    them costs nothing; ignoring them costs the alignment.
    """
    d = np.asarray(deltas, dtype=np.float32).reshape(-1, 2)
    out = np.empty_like(d)
    out[:, 0] = anchor_x + d[:, 0] * stride
    out[:, 1] = anchor_y + d[:, 1] * stride
    return out


def similarity_transform(src: np.ndarray, dst: np.ndarray) -> np.ndarray:
    """
    Least-squares similarity transform (Umeyama) mapping `src` onto `dst`.

    Returns a 2x3 matrix [sR | t] suitable for cv2.warpAffine.

    Why not cv2.estimateAffinePartial2D: that fits the same class of transform
    but defaults to RANSAC, which with only five correspondences can discard a
    genuine landmark as an outlier and return a transform fitted to four — or
    None. The result is not deterministic across runs on the same input, and a
    face that aligns one frame can align differently the next. Umeyama uses
    every point, every time, and is what InsightFace itself aligns with.
    """
    src = np.asarray(src, dtype=np.float64)
    dst = np.asarray(dst, dtype=np.float64)
    if src.shape != dst.shape or src.ndim != 2 or src.shape[1] != 2:
        raise ValueError(f"src and dst must both be (N, 2); got {src.shape} and {dst.shape}")
    n = src.shape[0]
    if n < 2:
        raise ValueError(f"need at least 2 point pairs, got {n}")

    src_mean = src.mean(axis=0)
    dst_mean = dst.mean(axis=0)
    src_c = src - src_mean
    dst_c = dst - dst_mean

    cov = (dst_c.T @ src_c) / n
    u, d, vt = np.linalg.svd(cov)

    # Guard against a reflection: an exact mirror fits the points just as well
    # in a least-squares sense but flips the face, which is not a pose ArcFace
    # ever saw. Negating the smallest singular direction keeps it a rotation.
    s = np.ones(2)
    if np.linalg.det(u) * np.linalg.det(vt) < 0:
        s[1] = -1.0

    rotation = u @ np.diag(s) @ vt

    src_var = (src_c ** 2).sum() / n
    # Degenerate input (every source point identical) has no scale to recover.
    scale = 1.0 if src_var <= 1e-12 else float((d * s).sum() / src_var)

    m = np.zeros((2, 3), dtype=np.float64)
    m[:, :2] = scale * rotation
    m[:, 2] = dst_mean - (scale * rotation) @ src_mean
    return m.astype(np.float32)


def l2_normalize(vec) -> np.ndarray:
    """
    Scale a vector to unit length, leaving an all-zero vector alone.

    Cosine similarity is only a cosine when both sides are unit length. A dot
    product against a vector of norm 0.8 silently returns 0.8 * cos, which
    reads as a weaker match rather than as the bug it is.
    """
    v = np.asarray(vec, dtype=np.float32)
    norm = float(np.linalg.norm(v))
    if norm <= 0.0 or not np.isfinite(norm):
        return v
    return v / norm
