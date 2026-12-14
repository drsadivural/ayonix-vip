"""
Tests for re-embedding stored enrolment photos after an engine switch.

Without this job every enrolled person becomes unmatchable the moment the
engine changes: their templates are from the old engine's space, and the new
engine's probes are only compared with templates of their own length.
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app import reembed  # noqa: E402
from app.offline_db import OfflineDB  # noqa: E402

T = "default"
NEW = "ayonix-frs-003"


@pytest.fixture
def db(tmp_path):
    return OfflineDB(str(tmp_path / "g.db"))


def person(db, name, photo=None, old_template=True):
    pid = db.create_person({"tenant_id": T, "display_name": name})["id"]
    if old_template:
        db.add_embedding(T, pid, [0.04] * 512, "arcface-v1.0")
    if photo:
        db.add_enrollment_image(T, pid, photo)
    return pid


def fake_embed(img):
    return None if img == "faceless" else [1.0] + [0.0] * 1535


def read(path):
    return "faceless" if "faceless" in path else "pixels"


class TestPending:
    def test_finds_people_with_a_photo_but_no_new_template(self, db):
        a = person(db, "A", photo="/data/a.jpg")
        person(db, "B")                                   # template, no photo
        photos, no_photo = reembed.pending(db, NEW)
        assert [(p, path) for _, p, path, _ in photos] == [(a, "/data/a.jpg")]
        assert no_photo == 1

    def test_someone_already_on_the_new_engine_is_left_alone(self, db):
        a = person(db, "A", photo="/data/a.jpg")
        db.add_embedding(T, a, [0.1] * 1536, NEW)
        assert reembed.pending(db, NEW) == ([], 0)


class TestRun:
    def test_embeds_each_pending_photo_with_the_new_version(self, db):
        a = person(db, "A", photo="/data/a1.jpg")
        db.add_enrollment_image(T, a, "/data/a2.jpg")
        final = reembed.run(db, fake_embed, NEW, read_image=read)
        assert final["state"] == "done" and final["embedded"] == 2 and final["failed"] == 0
        conn = db._connect()
        versions = [r[0] for r in conn.execute("SELECT model_version FROM face_embeddings WHERE person_id=?", (a,))]
        conn.close()
        assert sorted(versions) == ["arcface-v1.0", NEW, NEW]   # the old template is kept

    def test_each_new_template_is_linked_to_its_photo_and_goes_with_it(self, db):
        a = person(db, "A", photo="/data/a1.jpg")
        second = db.add_enrollment_image(T, a, "/data/a2.jpg")["id"]
        reembed.run(db, fake_embed, NEW, read_image=read)
        conn = db._connect()
        links = sorted(r[0] for r in conn.execute(
            "SELECT enrollment_image_id FROM face_embeddings WHERE person_id=? AND model_version=?", (a, NEW)))
        photos = sorted(r[0] for r in conn.execute("SELECT id FROM enrollment_images WHERE person_id=?", (a,)))
        conn.close()
        assert links == photos
        assert db.delete_enrollment_image(second)["templates_removed"] == 1
        conn = db._connect()
        left = conn.execute("SELECT COUNT(*) FROM face_embeddings WHERE person_id=? AND model_version=?", (a, NEW)).fetchone()[0]
        conn.close()
        assert left == 1

    def test_the_upgraded_person_matches_a_new_engine_probe(self, db):
        a = person(db, "A", photo="/data/a.jpg")
        reembed.run(db, fake_embed, NEW, read_image=read)
        top = db.identify(T, [1.0] + [0.0] * 1535, threshold=0.5)["top_match"]
        assert top is not None and top["person_id"] == a

    def test_a_photo_without_a_usable_face_is_counted_not_fatal(self, db):
        person(db, "A", photo="/data/faceless.jpg")
        b = person(db, "B", photo="/data/b.jpg")
        final = reembed.run(db, fake_embed, NEW, read_image=read)
        assert final["embedded"] == 1 and final["failed"] == 1 and final["done"] == 2
        assert db.identify(T, [1.0] + [0.0] * 1535, threshold=0.5)["top_match"]["person_id"] == b

    def test_an_unreadable_file_does_not_stop_the_rest(self, db):
        person(db, "A", photo="/data/a.jpg")
        person(db, "B", photo="/data/b.jpg")

        def flaky(path):
            if path.endswith("a.jpg"):
                raise OSError("disk read failed")
            return "pixels"

        final = reembed.run(db, fake_embed, NEW, read_image=flaky)
        assert final["state"] == "done" and final["embedded"] == 1 and final["failed"] == 1

    def test_a_second_run_does_nothing(self, db):
        person(db, "A", photo="/data/a.jpg")
        reembed.run(db, fake_embed, NEW, read_image=read)
        again = reembed.run(db, fake_embed, NEW, read_image=read)
        assert again["total"] == 0 and again["embedded"] == 0
