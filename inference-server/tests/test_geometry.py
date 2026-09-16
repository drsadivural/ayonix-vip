"""
Tests for the alignment maths the offline recogniser depends on.

These are not incidental helpers. The offline pipeline used to align every
face with five landmarks derived from fixed fractions of the bounding box —
the eyes always at 30%/70% across and 35% down, whatever the face was actually
doing. That produces a crop ArcFace was not trained on, and no similarity
threshold recovers the embedding it costs. These pin the maths that replaces
it.
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.geometry import (  # noqa: E402
    ARCFACE_TEMPLATE_112,
    arcface_template,
    decode_kps,
    l2_normalize,
    similarity_transform,
)


def apply(m: np.ndarray, pts: np.ndarray) -> np.ndarray:
    """Apply a 2x3 affine matrix to (N, 2) points."""
    return pts @ m[:, :2].T + m[:, 2]


class TestArcfaceTemplate:
    def test_is_the_published_112_template(self):
        # These five points are part of the model contract. A "tidier" round
        # number here silently shifts every embedding the server produces.
        assert arcface_template(112) == pytest.approx(ARCFACE_TEMPLATE_112, abs=1e-6)

    def test_scales_to_other_crop_sizes(self):
        assert arcface_template(224) == pytest.approx(ARCFACE_TEMPLATE_112 * 2.0, abs=1e-5)

    def test_rejects_a_nonsense_size(self):
        with pytest.raises(ValueError):
            arcface_template(0)


class TestDecodeKps:
    def test_offsets_are_in_units_of_stride(self):
        # SCRFD predicts each landmark as a stride-scaled offset from the
        # anchor centre, exactly as it does box edges.
        deltas = [1.0, 2.0, -1.0, 0.0, 0.5, 0.5, 0.0, -2.0, 3.0, 1.0]
        got = decode_kps(100.0, 200.0, deltas, stride=8)
        want = np.array([
            [108.0, 216.0],
            [92.0, 200.0],
            [104.0, 204.0],
            [100.0, 184.0],
            [124.0, 208.0],
        ], dtype=np.float32)
        assert got == pytest.approx(want, abs=1e-5)

    def test_returns_five_points(self):
        assert decode_kps(0.0, 0.0, np.zeros(10), stride=32).shape == (5, 2)

    def test_zero_offset_sits_on_the_anchor(self):
        got = decode_kps(17.0, 23.0, np.zeros(10), stride=16)
        assert got == pytest.approx(np.tile([17.0, 23.0], (5, 1)), abs=1e-6)


class TestSimilarityTransform:
    def test_identity_when_src_equals_dst(self):
        pts = ARCFACE_TEMPLATE_112.astype(np.float64)
        m = similarity_transform(pts, pts)
        assert apply(m, pts) == pytest.approx(pts, abs=1e-4)

    def test_recovers_a_known_scale_rotation_translation(self):
        # The real test: build points with a transform we chose, then check we
        # get that transform back. A rotation of 20 degrees is well inside the
        # roll a head does naturally.
        theta = np.deg2rad(20.0)
        scale = 1.7
        offset = np.array([31.0, -12.0])
        rot = np.array([[np.cos(theta), -np.sin(theta)], [np.sin(theta), np.cos(theta)]])
        src = ARCFACE_TEMPLATE_112.astype(np.float64)
        dst = (scale * src @ rot.T) + offset

        m = similarity_transform(src, dst)
        assert apply(m, src) == pytest.approx(dst, abs=1e-3)
        # Scale is recoverable from the matrix itself.
        assert np.linalg.norm(m[:, 0]) == pytest.approx(scale, abs=1e-4)

    def test_uses_every_point_rather_than_a_subset(self):
        # Umeyama is least-squares over all five. Perturbing one point must
        # move the fit — if it does not, points are being discarded, which is
        # the RANSAC behaviour this function exists to avoid.
        src = ARCFACE_TEMPLATE_112.astype(np.float64)
        dst = src.copy()
        baseline = similarity_transform(src, dst)
        dst[4] += np.array([6.0, -4.0])
        perturbed = similarity_transform(src, dst)
        assert not np.allclose(baseline, perturbed, atol=1e-3)

    def test_is_deterministic(self):
        # RANSAC is not. Two identical calls returning different alignments
        # means the same face embeds differently frame to frame.
        src = ARCFACE_TEMPLATE_112.astype(np.float64)
        dst = src * 1.3 + 5.0
        dst[2] += [1.5, -1.0]
        first = similarity_transform(src, dst)
        for _ in range(5):
            assert similarity_transform(src, dst) == pytest.approx(first, abs=1e-9)

    def test_never_returns_a_reflection(self):
        # A mirrored fit can win on least-squares while flipping the face into
        # a pose ArcFace never saw.
        src = ARCFACE_TEMPLATE_112.astype(np.float64)
        dst = src.copy()
        dst[:, 0] = 112.0 - dst[:, 0]  # mirror horizontally
        m = similarity_transform(src, dst)
        assert np.linalg.det(m[:, :2]) > 0

    def test_survives_degenerate_input(self):
        # Landmarks collapsing to one point must not raise or produce NaN;
        # the caller falls back to a centre crop on a bad transform.
        src = np.zeros((5, 2))
        dst = ARCFACE_TEMPLATE_112.astype(np.float64)
        m = similarity_transform(src, dst)
        assert np.all(np.isfinite(m))

    def test_rejects_mismatched_shapes(self):
        with pytest.raises(ValueError):
            similarity_transform(np.zeros((5, 2)), np.zeros((4, 2)))


class TestL2Normalize:
    def test_scales_to_unit_length(self):
        assert float(np.linalg.norm(l2_normalize([3.0, 4.0]))) == pytest.approx(1.0, abs=1e-6)

    def test_preserves_direction(self):
        v = np.array([1.0, -2.0, 3.0])
        assert l2_normalize(v) == pytest.approx(v / np.linalg.norm(v), abs=1e-6)

    def test_leaves_a_zero_vector_alone(self):
        assert l2_normalize(np.zeros(4)) == pytest.approx(np.zeros(4))

    def test_already_normalized_is_unchanged(self):
        v = l2_normalize([5.0, 12.0])
        assert l2_normalize(v) == pytest.approx(v, abs=1e-6)
