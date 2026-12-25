"""
Tests for the detector's post-processing, which decides how every face is
aligned before ArcFace ever sees it.

No model is loaded. SCRFD's output layout is fixed — three score tensors,
three box tensors and, on the keypoint variants, three keypoint tensors — so
these feed post-processing the arrays a detector would have produced and check
what comes out the other side.

The bug being pinned: det_10g returns five landmarks per face in that third
group of tensors, and the pipeline read only the first two groups. Faces were
then aligned with landmarks invented from fixed fractions of the bounding box,
which encodes no pose at all.
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.face_engine import (  # noqa: E402
    _bbox_fraction_landmarks,
    _landmarks_for,
    face_like_landmarks,
    postprocess_fd,
    preprocess_for_fd,
)
from app.geometry import arcface_template, similarity_transform  # noqa: E402

STRIDES = [8, 16, 32]
ANCHORS_PER_CELL = 2
SIZE = 640


def empty_level(stride: int):
    """Score/box/kps tensors for one feature level with nothing detected."""
    n = (SIZE // stride) * (SIZE // stride) * ANCHORS_PER_CELL
    return np.zeros((n, 1), np.float32), np.zeros((n, 4), np.float32), np.zeros((n, 10), np.float32)


def build_outputs(hit_level=0, row=10, col=20, box=(1.0, 1.0, 2.0, 2.0), kps=None, with_kps=True):
    """
    Assemble a full SCRFD output list with a single detection planted at a
    known anchor, so the decoded geometry is predictable by hand.
    """
    scores, boxes, kpss = [], [], []
    for level, stride in enumerate(STRIDES):
        s, b, k = empty_level(stride)
        if level == hit_level:
            width = SIZE // stride
            idx = (row * width + col) * ANCHORS_PER_CELL
            s[idx, 0] = 0.95
            b[idx] = box
            if kps is not None:
                k[idx] = kps
        scores.append(s)
        boxes.append(b)
        kpss.append(k)
    return scores + boxes + (kpss if with_kps else [])


@pytest.fixture
def meta():
    # A 640x640 frame letterboxes into a 640x640 network input with scale 1
    # and no padding, so decoded coordinates are the raw anchor arithmetic.
    img = np.zeros((SIZE, SIZE, 3), np.uint8)
    _, m = preprocess_for_fd(img, input_size=(SIZE, SIZE))
    assert m["scale"] == pytest.approx(1.0) and m["padX"] == 0 and m["padY"] == 0
    return m


class TestKeypointDecoding:
    def test_decodes_the_five_landmarks_the_detector_returned(self, meta):
        # Anchor centre for row 10, col 20 at stride 8 is (160, 80).
        deltas = [-0.5, -0.5, 0.5, -0.5, 0.0, 0.0, -0.4, 0.6, 0.4, 0.6]
        _, _, kpss = postprocess_fd(build_outputs(kps=deltas), meta, score_thresh=0.5)

        assert kpss.shape == (1, 5, 2)
        assert kpss[0] == pytest.approx(np.array([
            [156.0, 76.0],
            [164.0, 76.0],
            [160.0, 80.0],
            [156.8, 84.8],
            [163.2, 84.8],
        ], np.float32), abs=1e-3)

    def test_keypoints_line_up_with_their_box(self, meta):
        deltas = [-0.5, -0.5, 0.5, -0.5, 0.0, 0.0, -0.4, 0.6, 0.4, 0.6]
        bboxes, _, kpss = postprocess_fd(build_outputs(kps=deltas), meta, score_thresh=0.5)
        x1, y1, x2, y2 = bboxes[0]
        assert (x1, y1, x2, y2) == pytest.approx((152.0, 72.0, 176.0, 96.0), abs=1e-3)
        # Every landmark should fall inside the face it belongs to.
        assert np.all(kpss[0][:, 0] >= x1) and np.all(kpss[0][:, 0] <= x2)
        assert np.all(kpss[0][:, 1] >= y1) and np.all(kpss[0][:, 1] <= y2)

    def test_decodes_at_every_stride(self, meta):
        for level in range(3):
            _, _, kpss = postprocess_fd(
                build_outputs(hit_level=level, row=5, col=5, kps=[0.0] * 10), meta, score_thresh=0.5
            )
            stride = STRIDES[level]
            assert kpss.shape == (1, 5, 2), f"stride {stride}"
            # Zero offsets put every landmark on the anchor centre.
            assert kpss[0] == pytest.approx(np.tile([5 * stride, 5 * stride], (5, 1)), abs=1e-3)

    def test_undoes_letterbox_padding_and_scale(self):
        # A wide frame is padded top and bottom; landmarks must come back in
        # original-image pixels, not network-input pixels.
        img = np.zeros((360, 640, 3), np.uint8)
        _, m = preprocess_for_fd(img, input_size=(SIZE, SIZE))
        assert m["padY"] > 0
        _, _, kpss = postprocess_fd(build_outputs(kps=[0.0] * 10), m, score_thresh=0.5)
        expected_x = (20 * 8 - m["padX"]) / m["scale"]
        expected_y = (10 * 8 - m["padY"]) / m["scale"]
        assert kpss[0][0] == pytest.approx([expected_x, expected_y], abs=1e-3)

    def test_no_detections_yields_an_empty_keypoint_array(self, meta):
        bboxes, scores, kpss = postprocess_fd(build_outputs(kps=[0.0] * 10), meta, score_thresh=0.99)
        assert len(bboxes) == 0 and len(scores) == 0
        assert kpss.shape == (0, 5, 2)

    def test_detector_without_keypoints_still_works(self, meta):
        # Plain SCRFD emits six tensors. Post-processing must return boxes and
        # signal "no landmarks" rather than index past the end of the list.
        bboxes, _, kpss = postprocess_fd(build_outputs(with_kps=False), meta, score_thresh=0.5)
        assert len(bboxes) == 1
        assert kpss.shape == (0, 5, 2)


class TestLandmarkSelection:
    BOX = (100.0, 100.0, 200.0, 200.0)

    def test_uses_the_detector_keypoints_when_they_are_sane(self):
        kps = np.array([[130, 140], [170, 140], [150, 160], [135, 180], [165, 180]], np.float32)
        assert _landmarks_for(kps, *self.BOX) == pytest.approx(kps)

    def test_falls_back_when_the_detector_gave_none(self):
        got = _landmarks_for(None, *self.BOX)
        assert got == pytest.approx(_bbox_fraction_landmarks(*self.BOX))

    def test_falls_back_on_non_finite_keypoints(self):
        kps = np.array([[130, 140], [np.nan, 140], [150, 160], [135, 180], [165, 180]], np.float32)
        assert _landmarks_for(kps, *self.BOX) == pytest.approx(_bbox_fraction_landmarks(*self.BOX))

    def test_falls_back_when_the_eyes_collapse(self):
        # Near-coincident eyes make the similarity fit scale the crop by an
        # arbitrary factor — a blown-up smear rather than a face.
        kps = np.array([[150, 140], [150.5, 140], [150, 160], [135, 180], [165, 180]], np.float32)
        assert _landmarks_for(kps, *self.BOX) == pytest.approx(_bbox_fraction_landmarks(*self.BOX))

    def test_falls_back_when_the_eyes_are_implausibly_far_apart(self):
        kps = np.array([[-50, 140], [400, 140], [150, 160], [135, 180], [165, 180]], np.float32)
        assert _landmarks_for(kps, *self.BOX) == pytest.approx(_bbox_fraction_landmarks(*self.BOX))

    def test_accepts_a_tilted_head(self):
        # Roll is exactly what the old fixed-fraction landmarks could not
        # represent, so it must survive the guards untouched.
        kps = np.array([[128, 132], [168, 152], [148, 166], [132, 186], [162, 196]], np.float32)
        assert _landmarks_for(kps, *self.BOX) == pytest.approx(kps)

    def test_fallback_landmarks_keep_the_historical_geometry(self):
        # The fallback must stay bit-identical to what the pipeline used
        # before, so a detector without keypoints behaves exactly as it did.
        got = _bbox_fraction_landmarks(0.0, 0.0, 100.0, 100.0)
        assert got == pytest.approx(np.array([
            [30.0, 35.0], [70.0, 35.0], [50.0, 55.0], [35.0, 75.0], [65.0, 75.0],
        ], np.float32))


class TestFaceLikeLandmarks:
    """
    The gate that drops a detector box whose five keypoints are not arranged
    like a face — the non-faces a detector hallucinates on texture, and boxes
    whose landmarks fall off the face. It judges structure, not frontality, so
    real faces (including tilted and three-quarter views) survive.
    """

    BOX = (100.0, 100.0, 200.0, 200.0)

    def test_a_frontal_face_passes(self):
        kps = np.array([[130, 140], [170, 140], [150, 160], [138, 178], [162, 178]], np.float32)
        assert face_like_landmarks(kps, *self.BOX) is True

    def test_a_tilted_face_passes(self):
        kps = np.array([[128, 132], [168, 152], [148, 166], [132, 186], [162, 196]], np.float32)
        assert face_like_landmarks(kps, *self.BOX) is True

    def test_a_three_quarter_face_passes(self):
        # Yaw foreshortens the interocular distance while the vertical stays;
        # the structure is still a face, so it must pass.
        kps = np.array([[142, 138], [168, 140], [150, 162], [146, 182], [166, 183]], np.float32)
        assert face_like_landmarks(kps, *self.BOX) is True

    def test_none_is_not_judged(self):
        # No keypoint head — the caller's other gates decide, so don't reject.
        assert face_like_landmarks(None, *self.BOX) is True

    def test_non_finite_keypoints_are_rejected(self):
        kps = np.array([[130, 140], [np.nan, 140], [150, 160], [138, 178], [162, 178]], np.float32)
        assert face_like_landmarks(kps, *self.BOX) is False

    def test_keypoints_scattered_outside_the_box_are_rejected(self):
        # The nose lands far outside the face box — a hallucinated detection.
        kps = np.array([[130, 140], [170, 140], [460, 160], [138, 178], [162, 178]], np.float32)
        assert face_like_landmarks(kps, *self.BOX) is False

    def test_collapsed_eyes_are_rejected(self):
        kps = np.array([[150, 140], [151, 140], [150, 160], [138, 178], [162, 178]], np.float32)
        assert face_like_landmarks(kps, *self.BOX) is False

    def test_a_nose_above_the_eyes_is_rejected(self):
        # Nose well above the eye line — not between eyes and mouth, so the
        # arrangement is not a face.
        kps = np.array([[130, 150], [170, 150], [150, 108], [138, 185], [162, 185]], np.float32)
        assert face_like_landmarks(kps, *self.BOX) is False

    def test_an_implausibly_wide_mouth_is_rejected(self):
        kps = np.array([[135, 140], [165, 140], [150, 160], [104, 178], [196, 178]], np.float32)
        assert face_like_landmarks(kps, *self.BOX) is False

    def test_a_degenerate_box_is_rejected(self):
        kps = np.array([[130, 140], [170, 140], [150, 160], [138, 178], [162, 178]], np.float32)
        assert face_like_landmarks(kps, 100.0, 100.0, 100.0, 100.0) is False


class TestAlignmentCarriesPose:
    """
    The point of the whole change, stated as behaviour.

    ArcFace compares a live face against a gallery shot. If the live face is
    tilted and the alignment does not straighten it, the embedding moves away
    from the gallery vector and the match is lost — at any threshold.
    """

    BOX = (100.0, 100.0, 200.0, 200.0)
    UPRIGHT = np.array([[130, 140], [170, 140], [150, 160], [135, 180], [165, 180]], np.float32)

    @staticmethod
    def rotation_of(landmarks) -> float:
        """Degrees of rotation the alignment applies to reach the template."""
        m = similarity_transform(landmarks, arcface_template(112))
        return float(np.degrees(np.arctan2(m[1, 0], m[0, 0])))

    def rolled(self, degrees: float) -> np.ndarray:
        theta = np.deg2rad(degrees)
        centre = np.array([150.0, 160.0])
        rot = np.array([[np.cos(theta), -np.sin(theta)], [np.sin(theta), np.cos(theta)]])
        return ((self.UPRIGHT - centre) @ rot.T + centre).astype(np.float32)

    @pytest.mark.parametrize("degrees", [-30.0, -15.0, 15.0, 25.0])
    def test_a_tilted_head_is_straightened(self, degrees):
        baseline = self.rotation_of(_landmarks_for(self.UPRIGHT, *self.BOX))
        applied = self.rotation_of(_landmarks_for(self.rolled(degrees), *self.BOX))
        # The warp must undo the roll, so it rotates by the opposite amount.
        assert applied - baseline == pytest.approx(-degrees, abs=0.5)

    def test_box_fractions_cannot_represent_any_of_this(self):
        # The old landmark source read only the bounding box, so every face
        # inside a given box produced the same alignment no matter what the
        # head was doing. This is why the tilted faces never matched.
        fixed = self.rotation_of(_bbox_fraction_landmarks(*self.BOX))
        for degrees in (-30.0, 15.0, 25.0):
            same_box_but_rolled = _bbox_fraction_landmarks(*self.BOX)
            assert self.rotation_of(same_box_but_rolled) == pytest.approx(fixed, abs=1e-6)
        # Whereas the detector's keypoints do distinguish them.
        assert self.rotation_of(_landmarks_for(self.rolled(25.0), *self.BOX)) != pytest.approx(fixed, abs=1.0)
