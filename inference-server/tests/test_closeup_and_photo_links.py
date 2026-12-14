"""
Two enrolment fixes.

1. Close-ups. A face that fills the photo and runs off its edges is often
   missed: the detector expects some context around a face. For enrolment
   photos (and only those: a live frame with nobody in it would pay a second
   pass) the engine looks again with a margin added, and gives the face back
   in the photo's own coordinates.

2. A template goes with its photo. Removing a photo in the person editor used
   to leave the template made from it, so the person was still recognised
   from that face. Each template now records the photo it was made from, and
   deleting the photo deletes it.
"""
from __future__ import annotations

import base64
import sqlite3
import sys
from datetime import datetime, timedelta
from pathlib import Path

import cv2
import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi.testclient import TestClient  # noqa: E402

from app import ayonix_engine, main  # noqa: E402
from app.face_engine import CLOSEUP_MARGIN, add_closeup_margin, detect_with_closeup_retry  # noqa: E402
from app.offline_db import OfflineDB  # noqa: E402

T = "default"
KEY = "test-key"


def photo(h=200, w=100, value=90):
    img = np.full((h, w, 3), value, np.uint8)
    img[0, :] = img[-1, :] = img[:, 0] = img[:, -1] = (10, 20, 30)   # a distinct edge colour
    return img


class TestCloseupRetry:
    def test_a_face_found_first_time_is_returned_without_a_second_look(self):
        calls = []

        def detect(im):
            calls.append(im.shape)
            return [{"bbox": [1.0, 2.0, 30.0, 40.0], "landmarks": [[5.0, 6.0]], "embedding": [1.0]}]

        faces = detect_with_closeup_retry(detect, photo())
        assert calls == [(200, 100, 3)]
        assert faces[0]["bbox"] == [1.0, 2.0, 30.0, 40.0] and "closeup_margin" not in faces[0]

    def test_no_face_means_a_second_look_with_a_margin_of_the_edge_colour(self):
        seen = []
        pad = round(200 * CLOSEUP_MARGIN)                  # of the longer side

        def detect(im):
            seen.append(im)
            if len(seen) == 1:
                return []
            # In the padded image the face reaches past where the photo ends.
            return [{"bbox": [pad - 10.0, pad + 5.0, pad + 120.0, pad + 210.0],
                     "landmarks": [[pad + 40.0, pad + 60.0], [pad + 70.0, pad + 205.0]], "embedding": [1.0]}]

        faces = detect_with_closeup_retry(detect, photo())
        assert len(seen) == 2
        assert seen[1].shape == (200 + 2 * pad, 100 + 2 * pad, 3)
        assert tuple(seen[1][0, 0]) == tuple(np.round(np.concatenate(
            [photo()[0], photo()[-1], photo()[:, 0], photo()[:, -1]]).mean(axis=0)).astype(np.uint8))
        f = faces[0]
        assert f["closeup_margin"] is True
        assert f["bbox"] == [0.0, 5.0, 100.0, 200.0]        # clamped to the photo
        assert f["landmarks"] == [[40.0, 60.0], [70.0, 205.0]]   # a cut-off chin may fall outside

    def test_no_face_either_time_is_no_face(self):
        assert detect_with_closeup_retry(lambda im: [], photo()) == []

    def test_the_margin_works_on_a_grey_photo_too(self):
        grey = np.full((50, 80), 200, np.uint8)
        padded, pad = add_closeup_margin(grey)
        assert pad == round(80 * CLOSEUP_MARGIN)
        assert padded.shape == (50 + 2 * pad, 80 + 2 * pad) and padded[0, 0] == 200


@pytest.fixture
def client(monkeypatch, tmp_path):
    monkeypatch.setenv("AYONIX_API_KEY", KEY)
    monkeypatch.setattr(main.settings, "offline_mode", True)
    monkeypatch.setattr(main.settings, "db_path", str(tmp_path / "g.db"))
    monkeypatch.setattr(main.settings, "enrollment_dir", str(tmp_path / "enrol"))
    monkeypatch.setattr(main, "_offline_db", None)
    ayonix_engine._reset_for_tests()
    yield TestClient(main.app, headers={"X-Ayonix-Token": KEY})
    ayonix_engine._reset_for_tests()


def jpeg_b64(img):
    ok, enc = cv2.imencode(".jpg", img)
    assert ok
    return base64.b64encode(enc.tobytes()).decode()


class TestExtractRoutes:
    @pytest.fixture
    def closeup(self, monkeypatch):
        """A detector that only finds the face once there is a margin round the photo."""
        sizes = []

        def fake_detect(image, max_faces=20, threshold=None):
            sizes.append(image.shape[:2])
            if len(sizes) % 2 == 1:
                return []
            return [{"bbox": [40.0, 40.0, 120.0, 140.0], "confidence": 0.8, "landmarks": [], "embedding": [0.1] * 512}]

        monkeypatch.setattr(main, "_detect", fake_detect)
        return sizes

    @pytest.mark.parametrize("route", ["/extract", "/api/extract-embedding"])
    def test_an_enrolment_photo_gets_the_second_look(self, client, closeup, route):
        r = client.post(route, json={"image": jpeg_b64(photo()), "closeup_retry": True})
        body = r.json()
        assert r.status_code == 200 and body["no_face"] is False and body["closeup_margin"] is True
        assert len(closeup) == 2 and closeup[1][0] > closeup[0][0]

    @pytest.mark.parametrize("route", ["/extract", "/api/extract-embedding"])
    def test_a_live_frame_does_not(self, client, closeup, route):
        r = client.post(route, json={"image": jpeg_b64(photo())})
        assert r.json()["no_face"] is True
        assert len(closeup) == 1


def person(db, name="A"):
    return db.create_person({"tenant_id": T, "display_name": name})["id"]


class TestTemplatesGoWithTheirPhoto:
    def test_deleting_a_photo_deletes_its_template_and_the_face_stops_matching(self, tmp_path):
        db = OfflineDB(str(tmp_path / "g.db"))
        a = person(db)
        ph = db.add_enrollment_image(T, a, "/data/a.jpg")["id"]
        db.add_embedding(T, a, [1.0] + [0.0] * 511, enrollment_image_id=ph)
        assert db.identify(T, [1.0] + [0.0] * 511, threshold=0.5)["top_match"]["person_id"] == a
        assert db.delete_enrollment_image(ph)["templates_removed"] == 1
        assert db.identify(T, [1.0] + [0.0] * 511, threshold=0.5)["top_match"] is None

    def test_other_templates_of_the_person_stay(self, tmp_path):
        db = OfflineDB(str(tmp_path / "g.db"))
        a = person(db)
        first = db.add_enrollment_image(T, a, "/data/a1.jpg")["id"]
        second = db.add_enrollment_image(T, a, "/data/a2.jpg")["id"]
        db.add_embedding(T, a, [1.0] + [0.0] * 511, enrollment_image_id=first)
        db.add_embedding(T, a, [0.0, 1.0] + [0.0] * 510, enrollment_image_id=second)
        db.add_embedding(T, a, [0.0, 0.0, 1.0] + [0.0] * 509)          # no photo
        assert db.delete_enrollment_image(first)["templates_removed"] == 1
        conn = db._connect()
        left = conn.execute("SELECT COUNT(*) FROM face_embeddings WHERE person_id=?", (a,)).fetchone()[0]
        conn.close()
        assert left == 2

    def test_a_template_cannot_point_at_someone_elses_photo(self, tmp_path):
        db = OfflineDB(str(tmp_path / "g.db"))
        a, b = person(db, "A"), person(db, "B")
        hers = db.add_enrollment_image(T, b, "/data/b.jpg")["id"]
        with pytest.raises(ValueError):
            db.add_embedding(T, a, [0.1] * 512, enrollment_image_id=hers)

    def test_routes_link_on_register_and_report_on_delete(self, client):
        pid = client.post("/api/persons", json={"display_name": "Ana"}).json()["id"]
        other = client.post("/api/persons", json={"display_name": "Bo"}).json()["id"]
        ok, enc = cv2.imencode(".jpg", photo())
        ph = client.post("/api/enrollment-images", data={"person_id": pid},
                         files={"image": ("a.jpg", enc.tobytes(), "image/jpeg")}).json()["id"]
        r = client.post("/api/register", json={"person_id": other, "embedding": [0.1] * 512, "enrollment_image_id": ph})
        assert r.status_code == 400
        r = client.post("/api/register", json={"person_id": pid, "embedding": [0.1] * 512, "enrollment_image_id": ph})
        assert r.status_code == 200 and r.json()["enrollment_image_id"] == ph
        r = client.delete(f"/api/enrollment-images/{ph}")
        assert r.json() == {"ok": True, "templates_removed": 1}


class TestAnOlderDatabase:
    def test_existing_templates_are_linked_where_unambiguous(self, tmp_path):
        path = str(tmp_path / "old.db")
        OfflineDB(path)                                     # the current schema
        conn = sqlite3.connect(path)
        conn.execute("ALTER TABLE face_embeddings RENAME TO fe_new")
        conn.execute("""CREATE TABLE face_embeddings (id TEXT PRIMARY KEY, person_id TEXT NOT NULL,
                        tenant_id TEXT NOT NULL, embedding TEXT NOT NULL,
                        model_version TEXT DEFAULT 'arcface-v1.0', created_at TEXT NOT NULL)""")
        conn.execute("DROP TABLE fe_new")
        t0 = datetime(2026, 12, 1, 3, 0, 0)
        at = lambda s: (t0 + timedelta(seconds=s)).isoformat()   # noqa: E731
        rows_p = [("p1", "batch", 0), ("p2", "batch", 600), ("p3", "several", 0)]
        rows_t = [("t1", "batch", 0.25), ("t2", "batch", 600.25), ("t3", "several", 1), ("t4", "several", 2),
                  ("t5", "slow", 0)]
        for pid in ("batch", "several", "slow"):
            conn.execute("INSERT INTO persons (id, tenant_id, display_name, created_at, updated_at) VALUES (?,?,?,?,?)",
                         (pid, T, pid, at(0), at(0)))
        for iid, pid, s in rows_p:
            conn.execute("INSERT INTO enrollment_images (id, person_id, tenant_id, image_path, created_at) VALUES (?,?,?,?,?)",
                         (iid, pid, T, f"/data/{iid}.jpg", at(s)))
        for tid, pid, s in rows_t:
            conn.execute("INSERT INTO face_embeddings (id, person_id, tenant_id, embedding, created_at) VALUES (?,?,?,?,?)",
                         (tid, pid, T, "[0.1]", at(s)))
        conn.commit()
        conn.close()

        db = OfflineDB(path)                                # migrates
        conn = db._connect()
        links = dict(conn.execute("SELECT id, enrollment_image_id FROM face_embeddings").fetchall())
        conn.close()
        assert links == {"t1": "p1", "t2": "p2",            # one photo, one template, 0.25 s apart: linked
                         "t3": None, "t4": None,            # one photo, two templates: left alone
                         "t5": None}                        # no photo
