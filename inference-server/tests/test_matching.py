"""
Tests for 1:N identification against the offline gallery.

Two defects are pinned here.

The gallery was compared without being normalised. `identify` normalises the
probe and then takes a plain dot product against whatever came back out of
SQLite, so a stored vector of norm 0.8 scored `0.8 * cos` — the person read as
a weaker match than they were, and if their norm fell below the threshold they
could not match at any similarity.

And the result list was one row per enrolled photo. A person enrolled from
five images could fill every slot of a top-3, so the caller asked for three
candidates and got one person three times.
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.offline_db import OfflineDB  # noqa: E402

TENANT = "t1"


def unit(*seed_values) -> list:
    """A deterministic unit-length 512-d vector."""
    rng = np.random.default_rng(abs(hash(seed_values)) % (2**32))
    v = rng.normal(size=512).astype(np.float32)
    return (v / np.linalg.norm(v)).tolist()


def blend(a: list, b: list, w: float) -> list:
    """A unit vector w of the way from a toward b — a controlled near-match."""
    v = (1.0 - w) * np.asarray(a) + w * np.asarray(b)
    return (v / np.linalg.norm(v)).tolist()


def at_cosine(probe: list, target: float, seed: int) -> list:
    """A unit vector whose cosine with `probe` is exactly `target`."""
    p = np.asarray(probe, dtype=np.float64)
    p = p / np.linalg.norm(p)
    r = np.random.default_rng(seed).normal(size=p.shape[0])
    r = r - (r @ p) * p            # the part of r orthogonal to p
    r = r / np.linalg.norm(r)
    v = target * p + np.sqrt(max(1.0 - target * target, 0.0)) * r
    return (v / np.linalg.norm(v)).astype(np.float32).tolist()


@pytest.fixture
def db(tmp_path):
    return OfflineDB(str(tmp_path / "gallery.db"))


def add_person(db, name: str, embeddings: list, tags=None) -> str:
    person = db.create_person({"tenant_id": TENANT, "display_name": name, "tags": tags or []})
    for e in embeddings:
        db.add_embedding(TENANT, person["id"], e)
    return person["id"]


class TestGalleryNormalization:
    def test_an_unnormalized_gallery_vector_still_matches_itself(self, db):
        # Same direction, wrong magnitude. Cosine with itself is 1.0; the old
        # plain dot product returned 0.35 and fell under every threshold.
        direction = unit("alice")
        faint = (np.asarray(direction) * 0.35).tolist()
        add_person(db, "Alice", [faint])

        result = db.identify(TENANT, direction, threshold=0.9)
        assert result["top_match"] is not None, "a faint gallery vector became unmatchable"
        assert result["top_match"]["confidence"] == pytest.approx(1.0, abs=1e-4)

    def test_magnitude_does_not_change_the_ranking(self, db):
        probe = unit("probe")
        near = blend(probe, unit("other"), 0.30)   # the better match, stored faint
        far = blend(probe, unit("other"), 0.55)    # the worse match, stored large

        add_person(db, "Near", [(np.asarray(near) * 0.2).tolist()])
        add_person(db, "Far", [(np.asarray(far) * 3.0).tolist()])

        matches = db.identify(TENANT, probe, threshold=0.0)["matches"]
        assert [m["display_name"] for m in matches][:2] == ["Near", "Far"]

    def test_unusable_embeddings_are_dropped_not_matched(self, db):
        add_person(db, "Zero", [[0.0] * 512])
        add_person(db, "NaN", [[float("nan")] * 512])
        add_person(db, "Real", [unit("real")])

        matches = db.identify(TENANT, unit("real"), threshold=0.0)["matches"]
        assert [m["display_name"] for m in matches] == ["Real"]


class TestPerPersonAggregation:
    def test_one_row_per_person_not_per_photo(self, db):
        probe = unit("bob")
        # Bob enrolled five times, each a slightly different shot of him.
        add_person(db, "Bob", [blend(probe, unit(f"noise{i}"), 0.05 * (i + 1)) for i in range(5)])
        add_person(db, "Carol", [blend(probe, unit("carol"), 0.40)])
        add_person(db, "Dave", [blend(probe, unit("dave"), 0.45)])

        matches = db.identify(TENANT, probe, threshold=0.0, limit=3)["matches"]
        names = [m["display_name"] for m in matches]
        assert names == ["Bob", "Carol", "Dave"], "one person crowded out the runners-up"
        assert len(set(names)) == len(names)

    def test_a_person_scores_their_best_photo(self, db):
        probe = unit("erin")
        good = blend(probe, unit("x"), 0.05)
        poor = blend(probe, unit("x"), 0.60)
        add_person(db, "Erin", [poor, good, poor])

        top = db.identify(TENANT, probe, threshold=0.0)["top_match"]
        expected = float(np.dot(probe, good))
        assert top["confidence"] == pytest.approx(expected, abs=1e-4)

    def test_the_top_match_is_unchanged_by_aggregation(self, db):
        # Aggregation must not move the top-1 decision, only the tail.
        probe = unit("frank")
        add_person(db, "Frank", [blend(probe, unit("a"), 0.10), blend(probe, unit("b"), 0.50)])
        add_person(db, "Grace", [blend(probe, unit("c"), 0.30)])

        result = db.identify(TENANT, probe, threshold=0.0)
        assert result["top_match"]["display_name"] == "Frank"
        assert result["matches"][0] == result["top_match"]

    def test_limit_counts_people(self, db):
        probe = unit("hank")
        for i in range(4):
            add_person(db, f"P{i}", [blend(probe, unit(f"n{i}"), 0.1 + 0.05 * i)] * 3)
        assert len(db.identify(TENANT, probe, threshold=0.0, limit=2)["matches"]) == 2


class TestThresholdIsStillEnforced:
    def test_below_threshold_is_not_returned(self, db):
        probe = unit("ivan")
        add_person(db, "Stranger", [blend(probe, unit("stranger"), 0.95)])
        result = db.identify(TENANT, probe, threshold=0.9)
        assert result["matches"] == [] and result["top_match"] is None

    def test_empty_gallery_is_not_an_error(self, db):
        result = db.identify(TENANT, unit("nobody"), threshold=0.4)
        assert result == {"matches": [], "top_match": None}

    def test_verify_uses_a_true_cosine(self, db):
        direction = unit("judy")
        pid = add_person(db, "Judy", [(np.asarray(direction) * 0.25).tolist()])
        result = db.verify(TENANT, pid, direction, threshold=0.9)
        assert result["matched"] is True
        assert result["confidence"] == pytest.approx(1.0, abs=1e-4)


class TestEngineIsolation:
    """
    Templates from different engines live in unrelated spaces. A gallery that
    holds both — every installation mid-upgrade — must score a probe only
    against templates from its own engine.
    """

    def test_a_probe_ignores_templates_of_another_length(self, db):
        pid = add_person(db, "Kate", [unit("kate")])                      # 512-d, the old engine
        new = np.random.default_rng(1).normal(size=1536).astype(np.float32)
        new /= np.linalg.norm(new)
        db.add_embedding(TENANT, pid, new.tolist(), "ayonix-frs-003")

        # Before the length filter this raised: shapes (1536,) and (512,) not aligned.
        top = db.identify(TENANT, new.tolist(), threshold=0.0)["top_match"]
        assert top["person_id"] == pid and top["confidence"] == pytest.approx(1.0, abs=1e-4)

    def test_a_gallery_with_no_templates_of_the_probe_length_is_empty_not_an_error(self, db):
        add_person(db, "Leo", [unit("leo")])
        assert db.identify(TENANT, [0.1] * 1536, threshold=0.0) == {"matches": [], "top_match": None}

    def test_verify_compares_like_with_like(self, db):
        pid = add_person(db, "Mia", [unit("mia")])
        result = db.verify(TENANT, pid, [0.1] * 1536, threshold=0.0)
        assert result["matched"] is False and result["confidence"] == 0.0


class TestEngineScorer:
    """An engine's own calibration replaces the plain cosine for its templates."""

    @staticmethod
    def calibrated(cos):
        return 1 / (1 + np.exp(-30 * (cos - 0.5)))      # a steep stand-in for the SDK's logistic

    @pytest.fixture
    def scored_db(self, db):
        db.set_scorer(
            512,
            lambda q, G: (G @ q, self.calibrated(G @ q)),
            lambda q, G: (G @ q, np.full(len(G), 0.77)),
        )
        return db

    def test_threshold_applies_to_the_calibrated_confidence(self, scored_db):
        probe = unit("nina")
        add_person(scored_db, "Near", [blend(probe, unit("x"), 0.2)])
        add_person(scored_db, "Far", [blend(probe, unit("y"), 0.75)])
        matches = scored_db.identify(TENANT, probe, threshold=0.9)["matches"]
        assert [m["display_name"] for m in matches] == ["Near"]
        m = matches[0]
        assert m["confidence"] == pytest.approx(float(self.calibrated(m["cosine"])), abs=1e-4)

    def test_raw_cosine_is_reported_alongside(self, scored_db):
        probe = unit("omar")
        add_person(scored_db, "Omar", [probe])
        m = scored_db.identify(TENANT, probe, threshold=0.0)["top_match"]
        assert m["cosine"] == pytest.approx(1.0, abs=1e-4) and m["confidence"] == pytest.approx(1.0, abs=1e-4)

    def test_verify_uses_the_one_to_one_scorer(self, scored_db):
        pid = add_person(scored_db, "Pia", [unit("pia")])
        result = scored_db.verify(TENANT, pid, unit("pia"), threshold=0.5)
        assert result["confidence"] == pytest.approx(0.77) and result["matched"] is True

    def test_other_lengths_keep_plain_cosine(self, scored_db):
        # A scorer registered for one engine must not touch another's templates.
        v = np.random.default_rng(2).normal(size=1536).astype(np.float32)
        v /= np.linalg.norm(v)
        pid = scored_db.create_person({"tenant_id": TENANT, "display_name": "Q"})["id"]
        scored_db.add_embedding(TENANT, pid, (v * 0.5).tolist(), "x")
        top = scored_db.identify(TENANT, v.tolist(), threshold=0.0)["top_match"]
        assert top["confidence"] == pytest.approx(1.0, abs=1e-4) == top["cosine"]

    def test_a_new_enrolment_is_visible_immediately(self, scored_db):
        # The stacked-matrix cache must be invalidated on write.
        probe = unit("rui")
        assert scored_db.identify(TENANT, probe, threshold=0.0)["top_match"] is None
        add_person(scored_db, "Rui", [probe])
        assert scored_db.identify(TENANT, probe, threshold=0.0)["top_match"]["display_name"] == "Rui"


class TestIdentityGate:
    """
    The engine's 1:N calibrated confidence saturates to ~0.99 at a cosine well
    below the identity gate, so a confidence threshold alone lets a stranger
    read as a near-certain match — the 99.5%-confidence wrong match the user
    reported. identify() must also require the probe's cosine to reach the
    engine's gate, the self-hosted mirror of the camera path's matchFloor.
    """

    GATE = 0.34   # a profile's 1e-5 false-match-rate cosine threshold

    @staticmethod
    def saturating(cos):
        """A 1:N confidence that is already ~0.997 by cosine 0.28, like the
        SDK's below the gate."""
        return 1.0 / (1.0 + np.exp(-60.0 * (np.asarray(cos) - 0.18)))

    @pytest.fixture
    def gated_db(self, db):
        db.set_scorer(
            512,
            lambda q, G: (G @ q, self.saturating(G @ q)),
            lambda q, G: (G @ q, np.full(len(G), 0.77)),
            gate=lambda q: self.GATE,
        )
        return db

    def test_a_saturated_confidence_below_the_gate_is_not_a_match(self, gated_db):
        probe = unit("probe")
        # cosine 0.28 < 0.34 gate, yet the 1:N confidence saturates to ~0.997.
        add_person(gated_db, "Stranger", [at_cosine(probe, 0.28, 1)])
        result = gated_db.identify(TENANT, probe, threshold=0.9)
        assert result["top_match"] is None, "a below-gate stranger was reported as a match"
        assert result["matches"] == []

    def test_a_candidate_above_the_gate_still_matches(self, gated_db):
        probe = unit("probe")
        add_person(gated_db, "RealPerson", [at_cosine(probe, 0.40, 2)])
        top = gated_db.identify(TENANT, probe, threshold=0.9)["top_match"]
        assert top is not None and top["display_name"] == "RealPerson"
        assert top["cosine"] == pytest.approx(0.40, abs=1e-3)

    def test_the_gate_drops_the_stranger_and_keeps_the_match(self, gated_db):
        probe = unit("probe")
        add_person(gated_db, "Stranger", [at_cosine(probe, 0.28, 3)])
        add_person(gated_db, "RealPerson", [at_cosine(probe, 0.42, 4)])
        names = [m["display_name"] for m in gated_db.identify(TENANT, probe, threshold=0.9)["matches"]]
        assert names == ["RealPerson"]

    def test_without_a_gate_the_confidence_threshold_alone_decides(self, db):
        # The ArcFace path registers no gate (its confidence is a plain cosine),
        # so its behaviour is unchanged — the old threshold-only match.
        db.set_scorer(512, lambda q, G: (G @ q, self.saturating(G @ q)),
                      lambda q, G: (G @ q, np.full(len(G), 0.77)))
        probe = unit("probe")
        add_person(db, "Stranger", [at_cosine(probe, 0.28, 5)])
        assert db.identify(TENANT, probe, threshold=0.9)["top_match"] is not None

    def test_a_broken_gate_falls_back_and_does_not_fail_the_match(self, db):
        def boom(q):
            raise RuntimeError("engine not ready")
        db.set_scorer(512, lambda q, G: (G @ q, self.saturating(G @ q)),
                      lambda q, G: (G @ q, np.full(len(G), 0.77)), gate=boom)
        probe = unit("probe")
        add_person(db, "Stranger", [at_cosine(probe, 0.28, 6)])
        assert db.identify(TENANT, probe, threshold=0.9)["top_match"] is not None
