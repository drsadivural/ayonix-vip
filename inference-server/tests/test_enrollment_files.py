"""
Enrollment photo uploads stay inside the enrollment folder.

`POST /api/enrollment-images` used to write to `/data/enrollment/<image_path>`
with `image_path`, `tenant_id` and `person_id` straight from the form, so a
`..` wrote anywhere the server could (it runs as root in its container), and
the file and delete routes then served or removed whatever path the row held.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi.testclient import TestClient  # noqa: E402

from app import ayonix_engine, enrollment_files, main  # noqa: E402

KEY = "test-key"
JPEG = b"\xff\xd8\xff\xe0 not really a jpeg, the route stores bytes as given"


@pytest.fixture
def env(monkeypatch, tmp_path):
    root = tmp_path / "enrollment"
    monkeypatch.setenv("AYONIX_API_KEY", KEY)
    monkeypatch.setattr(main.settings, "offline_mode", True)
    monkeypatch.setattr(main.settings, "db_path", str(tmp_path / "g.db"))
    monkeypatch.setattr(main.settings, "enrollment_dir", str(root))
    monkeypatch.setattr(main, "_offline_db", None)
    ayonix_engine._reset_for_tests()
    client = TestClient(main.app, headers={"X-Ayonix-Token": KEY})   # no `with`: lifespan stays off
    yield client, root, tmp_path
    ayonix_engine._reset_for_tests()


def upload(client, **form):
    data = {"tenant_id": "default", "person_id": "p-1", **form}
    return client.post("/api/enrollment-images", data=data, files={"image": ("face.jpg", JPEG, "image/jpeg")})


def files_under(path: Path) -> set[Path]:
    return {p for p in path.rglob("*") if p.is_file()}


# ── uploads ──────────────────────────────────────────────────────────────

def test_an_upload_lands_in_the_person_folder_and_can_be_fetched(env):
    client, root, _ = env
    r = upload(client, image_path="default/p-1/abc.png")
    assert r.status_code == 200
    stored = Path(r.json()["image_path"])
    assert stored.parent == root / "default" / "p-1" and stored.suffix == ".png"
    assert client.get(r.json()["image_url"]).content == JPEG


def test_a_traversing_image_path_cannot_write_outside_the_folder(env):
    client, root, tmp_path = env
    before = files_under(tmp_path) - files_under(root)
    r = upload(client, image_path="../../../escape.jpg")
    # The proposed name is not used at all, so there is nothing to refuse.
    assert r.status_code == 200
    assert Path(r.json()["image_path"]).resolve().is_relative_to(root.resolve())
    assert not (tmp_path / "escape.jpg").exists()
    assert (files_under(tmp_path) - files_under(root)) - before == {tmp_path / "g.db"} - before


@pytest.mark.parametrize("field,value", [
    ("tenant_id", "../x"),
    ("tenant_id", "/etc"),
    ("tenant_id", "a/b"),
    ("tenant_id", "..\\x"),
    ("person_id", "../../../tmp"),
    ("person_id", ""),
    ("person_id", "."),
])
def test_ids_that_could_be_paths_are_refused(env, field, value):
    client, root, _ = env
    r = upload(client, **{field: value})
    assert r.status_code in (400, 422)
    assert not files_under(root)


@pytest.mark.skipif(os.name == "nt", reason="symlinks need privileges on Windows")
def test_a_symlinked_person_folder_cannot_redirect_the_write(env):
    client, root, tmp_path = env
    outside = tmp_path / "outside"
    outside.mkdir()
    (root / "default").mkdir(parents=True)
    (root / "default" / "p-1").symlink_to(outside, target_is_directory=True)
    assert upload(client).status_code == 400
    assert not list(outside.iterdir())


def test_two_uploads_never_overwrite_each_other(env):
    client, _, _ = env
    a = upload(client, image_path="default/p-1/same.jpg").json()["image_path"]
    b = upload(client, image_path="default/p-1/same.jpg").json()["image_path"]
    assert a != b and Path(a).exists() and Path(b).exists()


# ── rows written before the fix ──────────────────────────────────────────

def plant_row(tmp_path: Path) -> tuple[str, Path]:
    secret = tmp_path / "secret.txt"
    secret.write_text("not an enrollment photo")
    db = main._get_offline_db()
    row = db.add_enrollment_image("default", "p-1", str(secret), 100, "UPLOAD")
    return row["id"], secret


def test_a_stored_path_outside_the_folder_is_not_served(env):
    client, _, tmp_path = env
    image_id, _ = plant_row(tmp_path)
    r = client.get(f"/api/enrollment-images/{image_id}/file")
    assert r.status_code == 404
    assert b"not an enrollment photo" not in r.content


def test_deleting_such_a_row_leaves_the_outside_file_alone(env):
    client, _, tmp_path = env
    image_id, secret = plant_row(tmp_path)
    assert client.delete(f"/api/enrollment-images/{image_id}").status_code == 200
    assert secret.exists()
    assert client.get(f"/api/enrollment-images/{image_id}/file").status_code == 404


def test_deleting_an_upload_removes_its_file(env):
    client, _, _ = env
    row = upload(client).json()
    assert client.delete(f"/api/enrollment-images/{row['id']}").status_code == 200
    assert not Path(row["image_path"]).exists()


# ── the path helper ──────────────────────────────────────────────────────

@pytest.mark.parametrize("name,suffix", [
    ("x.PNG", ".png"),
    ("dir\\x.webp", ".webp"),
    ("x.exe", ".jpg"),
    ("", ".jpg"),
    ("../../x.jpeg", ".jpeg"),
])
def test_only_a_known_image_extension_survives_from_the_proposed_name(tmp_path, name, suffix):
    path = enrollment_files.new_image_path(tmp_path, "default", "p-1", name)
    assert path.suffix == suffix and path.parent == tmp_path / "default" / "p-1"


def test_contained_rejects_lookalike_siblings(tmp_path):
    # /data/enrollment-evil is not inside /data/enrollment.
    root = tmp_path / "enrollment"
    assert enrollment_files.contained(root, tmp_path / "enrollment-evil" / "x.jpg") is None
    assert enrollment_files.contained(root, root / "a" / ".." / ".." / "x") is None
    assert enrollment_files.contained(root, root / "a" / "b.jpg") == (root / "a" / "b.jpg").resolve()
