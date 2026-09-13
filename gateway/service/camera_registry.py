"""
Local SQLite camera registry for the gateway.
Stores cameras persistently so they survive restarts.
"""

import json
import sqlite3
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional

from .config import CONFIG_DIR, FILE_MODE, ensure_config_dir, restrict_path

DB_PATH = CONFIG_DIR / "cameras.db"


def _restrict_db_files() -> None:
    """Keep the camera database owner-only.

    It stores onvif_password and credential-bearing RTSP URLs in cleartext, so
    it gets the same treatment as the config file. WAL mode makes sqlite create
    -wal/-shm siblings holding recent pages, so those are covered too. Called
    after the connection is set up, since sqlite creates those siblings itself.
    """
    for path in (DB_PATH, Path(f"{DB_PATH}-wal"), Path(f"{DB_PATH}-shm")):
        if path.exists():
            restrict_path(path, FILE_MODE)


def _connect() -> sqlite3.Connection:
    ensure_config_dir()
    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("""
        CREATE TABLE IF NOT EXISTS cameras (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            type TEXT NOT NULL DEFAULT 'RTSP',
            ip TEXT,
            port INTEGER DEFAULT 80,
            rtsp_url TEXT,
            onvif_username TEXT,
            onvif_password TEXT,
            xaddr TEXT,
            status TEXT DEFAULT 'UNKNOWN',
            resolution TEXT,
            fps INTEGER,
            location TEXT,
            tags TEXT,
            enabled INTEGER DEFAULT 1,
            last_seen_at TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
    """)
    _ensure_columns(conn, "cameras", {
        "parent_camera_id": "TEXT",
        "kind": "TEXT NOT NULL DEFAULT 'CAMERA'",
        "vendor": "TEXT",
        "model": "TEXT",
        "mac": "TEXT",
        "serial": "TEXT",
        "firmware": "TEXT",
        "channel_number": "INTEGER",
        "substream_url": "TEXT",
    })
    conn.commit()
    _restrict_db_files()
    return conn


def _ensure_columns(conn: sqlite3.Connection, table: str, cols: dict) -> None:
    existing = {row["name"] for row in conn.execute(f"PRAGMA table_info({table})").fetchall()}
    for name, decl in cols.items():
        if name not in existing:
            try:
                conn.execute(f"ALTER TABLE {table} ADD COLUMN {name} {decl}")
            except sqlite3.OperationalError:
                pass


# Columns that must never leave the process in an API response. The gateway
# needs the ONVIF password to talk to the camera, and the RTSP URL commonly
# carries user:pass@ credentials — neither belongs in a payload handed to a
# browser.
SECRET_COLUMNS = ("onvif_password",)


def redact(cam: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    """Strip stored credentials from a camera row bound for an API response.

    Callers that genuinely need the secrets (stream setup, ONVIF calls) use the
    ``*_with_secrets`` accessors instead.
    """
    if cam is None:
        return None
    out = dict(cam)
    for key in SECRET_COLUMNS:
        if out.get(key):
            out[key] = "__stored__"
        else:
            out[key] = None
    if out.get("rtsp_url"):
        out["rtsp_url"] = _mask_url_credentials(out["rtsp_url"])
    if out.get("substream_url"):
        out["substream_url"] = _mask_url_credentials(out["substream_url"])
    return out


def _mask_url_credentials(url: str) -> str:
    """Replace the userinfo in rtsp://user:pass@host/... with rtsp://***:***@host/..."""
    try:
        scheme_sep = url.index("://") + 3
    except ValueError:
        return url
    rest = url[scheme_sep:]
    at = rest.find("@")
    if at == -1:
        return url
    # A '/' before the '@' means the '@' is in the path, not the userinfo.
    slash = rest.find("/")
    if slash != -1 and slash < at:
        return url
    return f"{url[:scheme_sep]}***:***@{rest[at + 1:]}"


def list_cameras_with_secrets() -> List[Dict[str, Any]]:
    """Full rows, credentials included. Internal callers only."""
    conn = _connect()
    rows = conn.execute("SELECT * FROM cameras ORDER BY created_at DESC").fetchall()
    conn.close()
    return [dict(r) for r in rows]


def list_cameras() -> List[Dict[str, Any]]:
    """Camera rows safe to return over the API."""
    return [redact(c) for c in list_cameras_with_secrets()]


def get_camera_with_secrets(camera_id: str) -> Optional[Dict[str, Any]]:
    """Full row, credentials included. Internal callers only."""
    conn = _connect()
    row = conn.execute("SELECT * FROM cameras WHERE id = ?", (camera_id,)).fetchone()
    conn.close()
    return dict(row) if row else None


def get_camera(camera_id: str) -> Optional[Dict[str, Any]]:
    """Camera row safe to return over the API."""
    return redact(get_camera_with_secrets(camera_id))


def add_camera(cam: Dict[str, Any]) -> Dict[str, Any]:
    conn = _connect()
    now = datetime.utcnow().isoformat()
    cam_id = cam.get("id") or str(uuid.uuid4())
    conn.execute(
        """INSERT INTO cameras (id, name, type, ip, port, rtsp_url, onvif_username, onvif_password,
           xaddr, status, resolution, fps, location, tags, enabled, last_seen_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (
            cam_id, cam.get("name", "Unnamed"), cam.get("type", "RTSP"),
            cam.get("ip"), cam.get("port", 80), cam.get("rtsp_url"),
            cam.get("onvif_username"), cam.get("onvif_password"),
            cam.get("xaddr"), cam.get("status", "UNKNOWN"),
            cam.get("resolution"), cam.get("fps"),
            cam.get("location"), cam.get("tags"),
            1 if cam.get("enabled", True) else 0,
            cam.get("last_seen_at"), now, now,
        ),
    )
    extra = {k: cam.get(k) for k in ("parent_camera_id", "kind", "vendor", "model",
                                     "mac", "serial", "firmware", "channel_number",
                                     "substream_url") if cam.get(k) is not None}
    if extra:
        sets = ", ".join(f"{k} = ?" for k in extra)
        conn.execute(f"UPDATE cameras SET {sets} WHERE id = ?", (*extra.values(), cam_id))
    conn.commit()
    row = conn.execute("SELECT * FROM cameras WHERE id = ?", (cam_id,)).fetchone()
    conn.close()
    return redact(dict(row))


def update_camera(camera_id: str, updates: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    conn = _connect()
    existing = conn.execute("SELECT * FROM cameras WHERE id = ?", (camera_id,)).fetchone()
    if not existing:
        conn.close()
        return None
    allowed = ["name", "type", "ip", "port", "rtsp_url", "onvif_username", "onvif_password",
               "xaddr", "status", "resolution", "fps", "location", "tags", "enabled", "last_seen_at",
               "parent_camera_id", "kind", "vendor", "model", "mac", "serial", "firmware",
               "channel_number", "substream_url"]
    sets = []
    vals = []
    for k, v in updates.items():
        if k in allowed:
            sets.append(f"{k} = ?")
            vals.append(v)
    if not sets:
        conn.close()
        return redact(dict(existing))
    sets.append("updated_at = ?")
    vals.append(datetime.utcnow().isoformat())
    vals.append(camera_id)
    conn.execute(f"UPDATE cameras SET {', '.join(sets)} WHERE id = ?", vals)
    conn.commit()
    row = conn.execute("SELECT * FROM cameras WHERE id = ?", (camera_id,)).fetchone()
    conn.close()
    return redact(dict(row))


def delete_camera(camera_id: str) -> bool:
    conn = _connect()
    cur = conn.execute("DELETE FROM cameras WHERE id = ?", (camera_id,))
    conn.commit()
    conn.close()
    return cur.rowcount > 0


def get_sync_payload() -> List[Dict[str, Any]]:
    """Return camera list formatted for FRS upsert (no passwords).

    Deliberately reads the unredacted rows. This payload goes to the tenant's
    own cloud over an authenticated HTTPS channel, not to a local API caller,
    so it keeps the behaviour it had before local responses were redacted.

    Note the ``rtsp_url`` comment below is aspirational: credentials embedded
    in the URL are NOT masked here today. Masking them would change what the
    cloud stores and display, so it is left as a separate decision rather than
    folded into the local-API hardening.
    """
    cameras = list_cameras_with_secrets()
    payload = []
    for c in cameras:
        if not c.get("enabled", True):
            continue
        payload.append({
            "name": c["name"],
            "type": c["type"],
            "ip": c.get("ip"),
            "port": c.get("port", 80),
            "rtsp_url": c.get("rtsp_url"),  # gateway masks before sending
            "xaddr": c.get("xaddr"),
            "status": c.get("status", "UNKNOWN"),
            "resolution": c.get("resolution"),
            "fps": c.get("fps"),
            "kind": c.get("kind") or "CAMERA",
            "parent_local_id": c.get("parent_camera_id"),
            "local_id": c.get("id"),
            "vendor": c.get("vendor"),
            "model": c.get("model"),
            "mac": c.get("mac"),
            "serial": c.get("serial"),
            "channel_number": c.get("channel_number"),
            "substream_url": c.get("substream_url"),
        })
    return payload


def find_by_xaddr_or_ip(xaddr: Optional[str], ip: Optional[str]) -> Optional[Dict[str, Any]]:
    """Locate an existing camera by ONVIF xaddr or IP (used for de-dup on discovery)."""
    conn = _connect()
    row = None
    if xaddr:
        row = conn.execute("SELECT * FROM cameras WHERE xaddr = ? LIMIT 1", (xaddr,)).fetchone()
    if not row and ip:
        row = conn.execute("SELECT * FROM cameras WHERE ip = ? LIMIT 1", (ip,)).fetchone()
    conn.close()
    return dict(row) if row else None


def upsert_discovered(devices: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """
    REGISTRY PROTECTION:
    Discovered devices are NEVER auto-inserted into the registered camera
    list. They are only cached for the Auto-Scan UI to display. The user
    must explicitly click "Add Camera" for one of them to become a
    registered, persistent camera.

    This function is intentionally a no-op on the `cameras` table and
    returns an empty list so callers do not push anything to the cloud.
    """
    return []
