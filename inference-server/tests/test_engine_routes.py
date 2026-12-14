"""
HTTP contract of the recognition routes the engine change touches.

`/extract` is what verification-api's "fastapi" provider calls for every
embedding; it did not exist, so that provider failed every extraction. And a
template from the wrong engine must be refused at registration: stored, it
would never be compared with anything, and the person would look enrolled
while silently never matching.
"""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi.testclient import TestClient  # noqa: E402

from app import ayonix_engine, main  # noqa: E402

KEY = "test-key"


@pytest.fixture
def client(monkeypatch, tmp_path):
    monkeypatch.setenv("AYONIX_API_KEY", KEY)
    monkeypatch.setattr(main.settings, "offline_mode", True)
    monkeypatch.setattr(main.settings, "db_path", str(tmp_path / "g.db"))
    monkeypatch.setattr(main, "_offline_db", None)
    ayonix_engine._reset_for_tests()
    yield TestClient(main.app, headers={"X-Ayonix-Token": KEY})   # no `with`: lifespan stays off
    ayonix_engine._reset_for_tests()


def test_extract_route_exists(client):
    # An undecodable image is a 4xx/5xx from the handler, not a 404 for a
    # missing route — which is what verification-api got before.
    paths = {r.path for r in main.app.routes}
    assert "/extract" in paths
    assert "/extract" in {r.path for r in main.app.routes if "POST" in getattr(r, "methods", set())}


def test_register_refuses_a_template_from_another_engine(client, monkeypatch):
    monkeypatch.setattr(ayonix_engine, "_selected", "ayonix")
    pid = client.post("/api/persons", json={"display_name": "Ana"}).json()["id"]
    r = client.post("/api/register", json={"person_id": pid, "embedding": [0.01] * 512})
    assert r.status_code == 409
    assert "1536" in r.json()["detail"]


def test_register_tags_templates_with_the_active_engine(client, monkeypatch):
    monkeypatch.setattr(ayonix_engine, "_selected", "ayonix")
    pid = client.post("/api/persons", json={"display_name": "Ben"}).json()["id"]
    assert client.post("/api/register", json={"person_id": pid, "embedding": [0.01] * 1536}).status_code == 200
    conn = main._get_offline_db()._connect()
    version = conn.execute("SELECT model_version FROM face_embeddings WHERE person_id=?", (pid,)).fetchone()[0]
    conn.close()
    assert version == ayonix_engine.ENGINE_ID


def test_register_keeps_the_arcface_default_without_the_engine(client):
    pid = client.post("/api/persons", json={"display_name": "Cy"}).json()["id"]
    assert client.post("/api/register", json={"person_id": pid, "embedding": [0.01] * 512}).status_code == 200
    conn = main._get_offline_db()._connect()
    version = conn.execute("SELECT model_version FROM face_embeddings WHERE person_id=?", (pid,)).fetchone()[0]
    conn.close()
    assert version == "arcface-v1.0"


def test_health_reports_the_recogniser(client):
    body = client.get("/health").json()
    assert "recognition" in body and "state" in body["recognition"]


def test_a_failed_engine_makes_health_say_so(client, monkeypatch):
    monkeypatch.setattr(ayonix_engine, "_selected", "ayonix")
    monkeypatch.setattr(ayonix_engine, "_state", "failed")
    monkeypatch.setattr(ayonix_engine, "_error", "RuntimeError: embed_server exited during init")
    body = client.get("/health").json()
    assert body["status"] == "error" and "embed_server" in body["detail"]


def test_an_unavailable_engine_is_a_503_with_the_reason(client, monkeypatch):
    monkeypatch.setattr(ayonix_engine, "_selected", "ayonix")
    monkeypatch.setattr(ayonix_engine, "_error", "no ayonix_frs_1n package at /opt/ayonix_frs_1n")
    ayonix_engine._ready.set()
    import base64

    import cv2
    import numpy as np

    ok, png = cv2.imencode(".png", np.zeros((8, 8, 3), np.uint8))
    image = "data:image/png;base64," + base64.b64encode(png.tobytes()).decode()
    r = client.post("/api/extract-embedding", json={"image": image})
    assert r.status_code == 503 and "no ayonix_frs_1n package" in r.json()["detail"]


def test_a_file_that_is_not_an_image_is_a_400_that_says_so(client):
    # It was an unhandled ValueError: a 500, which batch enrolment reported as
    # the engine failing rather than the file being unreadable.
    import base64
    import os
    for image in ("data:image/jpeg;base64," + base64.b64encode(os.urandom(4000)).decode(), "data:image/jpeg;base64,%%%not-base64%%%"):
        r = client.post("/extract", json={"image": image})
        assert r.status_code == 400, r.text
        assert "image" in r.json()["detail"]
