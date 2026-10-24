"""
Where enrollment photos live on disk, and the one place paths into it are made.

Uploads used to be written to `/data/enrollment/<image_path>`, with
`image_path`, `tenant_id` and `person_id` all taken from the request. A `..`
in any of them wrote outside the folder — the server runs as root in its
container, so anyone holding the API key could overwrite the application —
and the file and delete routes then served or removed whatever path the row
held. Paths are now built from validated ids and a server-chosen file name,
and every stored path is checked to be inside the folder before it is used.
"""
from __future__ import annotations

import re
import uuid
from pathlib import Path, PureWindowsPath
from typing import Optional

# Tenant and person ids are UUIDs or "default"; nothing that could be a path.
_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")
_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}


class UnsafePath(ValueError):
    """A request that would put a file outside the enrollment folder."""


def new_image_path(root: str | Path, tenant_id: str, person_id: str, requested_name: str = "") -> Path:
    """A fresh path for an uploaded photo: <root>/<tenant>/<person>/<random>.<ext>.

    Only the extension of `requested_name` is used (and only a known image
    one); the name itself is generated, so an upload never replaces another
    file either.
    """
    for label, value in (("tenant_id", tenant_id), ("person_id", person_id)):
        if not _ID.match(value or ""):
            raise UnsafePath(f"{label} must be 1-64 letters, digits, '-' or '_'")
    # PureWindowsPath splits on both separators, so "a\\b.png" and "a/b.png"
    # both yield ".png".
    suffix = PureWindowsPath(requested_name or "").suffix.lower()
    if suffix not in _EXTENSIONS:
        suffix = ".jpg"
    target = Path(root) / tenant_id / person_id / f"{uuid.uuid4().hex}{suffix}"
    # The ids cannot climb out, but a symlinked tenant or person folder could.
    if contained(root, target) is None:
        raise UnsafePath("resolved path is outside the enrollment folder")
    return target


def contained(root: str | Path, path: str | Path) -> Optional[Path]:
    """`path` resolved, if it lies inside `root` (symlinks followed); else None."""
    try:
        resolved = Path(path).resolve()
        base = Path(root).resolve()
    except (OSError, RuntimeError):
        return None
    return resolved if resolved.is_relative_to(base) else None
