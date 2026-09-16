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
