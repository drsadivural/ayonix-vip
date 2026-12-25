"""
Local SQLite database for offline mode.
Stores persons, embeddings, and event logs without any cloud dependency.
"""
import json
import sqlite3
import uuid
import logging
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

import numpy as np

from app.geometry import l2_normalize

logger = logging.getLogger(__name__)


class OfflineDB:
    def __init__(self, db_path: str):
        Path(db_path).parent.mkdir(parents=True, exist_ok=True)
        self._path = db_path
        self._init_schema()
        self._embedding_cache: Dict[str, List[Dict]] = {}  # tenant_id -> [{person_id, embedding, ...}]
        self._matrix_cache: Dict[tuple, tuple] = {}         # (tenant_id, dim) -> (rows, stacked matrix)
        self._scorers: Dict[int, Dict[str, Callable]] = {}  # template dim -> {"1n": fn, "1to1": fn}

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self._path)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        return conn

    def _init_schema(self):
        conn = self._connect()
        conn.executescript("""
            CREATE TABLE IF NOT EXISTS persons (
                id TEXT PRIMARY KEY,
                tenant_id TEXT NOT NULL,
                display_name TEXT NOT NULL,
                surname TEXT DEFAULT '',
                email TEXT,
                phone TEXT,
                notes TEXT,
                external_id TEXT,
                status TEXT DEFAULT 'active',
                tags TEXT DEFAULT '[]',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS face_embeddings (
                id TEXT PRIMARY KEY,
                person_id TEXT NOT NULL,
                tenant_id TEXT NOT NULL,
                embedding TEXT NOT NULL,
                model_version TEXT DEFAULT 'arcface-v1.0',
                created_at TEXT NOT NULL,
                enrollment_image_id TEXT,
                FOREIGN KEY (person_id) REFERENCES persons(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS enrollment_images (
                id TEXT PRIMARY KEY,
                person_id TEXT NOT NULL,
                tenant_id TEXT NOT NULL,
                image_path TEXT NOT NULL,
                quality_score REAL,
                source TEXT DEFAULT 'UPLOAD',
                created_at TEXT NOT NULL,
                FOREIGN KEY (person_id) REFERENCES persons(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS verification_logs (
                id TEXT PRIMARY KEY,
                tenant_id TEXT NOT NULL,
                person_id TEXT,
                camera_id TEXT,
                confidence REAL DEFAULT 0,
                matched INTEGER DEFAULT 0,
                mode TEXT DEFAULT 'identify',
                thumbnail_path TEXT,
                metadata TEXT,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS event_logs (
                id TEXT PRIMARY KEY,
                tenant_id TEXT NOT NULL,
                event_type TEXT NOT NULL,
                person_id TEXT,
                camera_id TEXT,
                details TEXT,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS cameras (
                id TEXT PRIMARY KEY,
                tenant_id TEXT NOT NULL DEFAULT 'default',
                name TEXT NOT NULL,
                type TEXT NOT NULL DEFAULT 'RTSP',
                ip TEXT,
                port INTEGER DEFAULT 80,
                onvif_username TEXT,
                onvif_password TEXT,
                rtsp_url TEXT DEFAULT '',
                xaddr TEXT,
                status TEXT DEFAULT 'UNKNOWN',
                resolution TEXT DEFAULT '1080p',
                fps INTEGER DEFAULT 30,
                gateway_id TEXT,
                last_seen_at TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_cameras_tenant ON cameras(tenant_id);
            CREATE INDEX IF NOT EXISTS idx_embeddings_tenant ON face_embeddings(tenant_id);
            CREATE INDEX IF NOT EXISTS idx_persons_tenant ON persons(tenant_id);
            CREATE INDEX IF NOT EXISTS idx_vlogs_tenant ON verification_logs(tenant_id);
            CREATE INDEX IF NOT EXISTS idx_events_tenant ON event_logs(tenant_id);
        """)
        # Migrate existing tables: add tracking columns if missing
        self._migrate_verification_logs(conn)
        self._migrate_cameras(conn)
        self._migrate_face_embeddings(conn)
        self._init_alert_schema(conn)
        # Create tracking index AFTER migration ensures columns exist
        try:
            conn.execute("CREATE INDEX IF NOT EXISTS idx_vlogs_track ON verification_logs(track_id)")
        except Exception:
            pass  # Column may still not exist in edge cases
        conn.commit()
        conn.close()
        logger.info(f"Offline DB initialized at {self._path}")

    def _migrate_verification_logs(self, conn):
        """Add tracking columns to existing verification_logs table."""
        cursor = conn.execute("PRAGMA table_info(verification_logs)")
        existing_cols = {row[1] for row in cursor.fetchall()}
        migrations = {
            "track_id": "ALTER TABLE verification_logs ADD COLUMN track_id TEXT",
            "first_seen": "ALTER TABLE verification_logs ADD COLUMN first_seen TEXT",
            "last_seen": "ALTER TABLE verification_logs ADD COLUMN last_seen TEXT",
            "duration_seconds": "ALTER TABLE verification_logs ADD COLUMN duration_seconds REAL DEFAULT 0",
            "frame_count": "ALTER TABLE verification_logs ADD COLUMN frame_count INTEGER DEFAULT 1",
            "is_static": "ALTER TABLE verification_logs ADD COLUMN is_static INTEGER DEFAULT 0",
        }
        for col, sql in migrations.items():
            if col not in existing_cols:
                try:
                    conn.execute(sql)
                    logger.info(f"[DB Migration] Added column {col} to verification_logs")
                except Exception as e:
                    logger.warning(f"[DB Migration] Failed to add {col}: {e}")

    def _migrate_face_embeddings(self, conn):
        """
        Each template remembers the enrolment photo it was made from, so that
        deleting the photo deletes it (delete_enrollment_image). Templates in
        a database from before this are linked where that is unambiguous:
        see _link_existing_templates.
        """
        cols = {row[1] for row in conn.execute("PRAGMA table_info(face_embeddings)").fetchall()}
        if "enrollment_image_id" not in cols:
            conn.execute("ALTER TABLE face_embeddings ADD COLUMN enrollment_image_id TEXT")
            linked = self._link_existing_templates(conn)
            logger.info(f"[DB Migration] Added face_embeddings.enrollment_image_id; linked {linked} template(s) to their photos")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_embeddings_image ON face_embeddings(enrollment_image_id)")

    @staticmethod
    def _link_existing_templates(conn) -> int:
        """
        Pair each person's photos and templates in the order they were made,
        for people whose photos and templates pair up one to one with every
        pair less than 30 s apart (every enrolment path stored a photo and made
        its template within a second). Anyone else is left unlinked rather than
        guessed at. The same rule as the server's migration
        20261215100000_template_photo_link.sql.
        """
        from collections import defaultdict

        def by_person(rows):
            out = defaultdict(list)
            for r in rows:
                out[r["person_id"]].append(r)
            return out

        photos = by_person(conn.execute(
            "SELECT id, person_id, created_at FROM enrollment_images ORDER BY person_id, created_at, id").fetchall())
        templates = by_person(conn.execute(
            "SELECT id, person_id, created_at, enrollment_image_id FROM face_embeddings ORDER BY person_id, created_at, id").fetchall())
        linked = 0
        for person_id, ts in templates.items():
            ps = photos.get(person_id, [])
            if not ts or len(ps) != len(ts):
                continue
            try:
                gaps = [abs((datetime.fromisoformat(t["created_at"]) - datetime.fromisoformat(p["created_at"])).total_seconds())
                        for p, t in zip(ps, ts)]
            except (TypeError, ValueError):
                continue
            if max(gaps) >= 30:
                continue
            for p, t in zip(ps, ts):
                if t["enrollment_image_id"] is None:
                    conn.execute("UPDATE face_embeddings SET enrollment_image_id = ? WHERE id = ?", (p["id"], t["id"]))
                    linked += 1
        return linked

    def _migrate_cameras(self, conn):
        """Add ONVIF stream-quality metadata columns when missing."""
        cursor = conn.execute("PRAGMA table_info(cameras)")
        existing_cols = {row[1] for row in cursor.fetchall()}
        migrations = {
            "onvif_profile_token": "ALTER TABLE cameras ADD COLUMN onvif_profile_token TEXT DEFAULT ''",
            "stream_uri": "ALTER TABLE cameras ADD COLUMN stream_uri TEXT DEFAULT ''",
            "stream_width": "ALTER TABLE cameras ADD COLUMN stream_width INTEGER DEFAULT 0",
            "stream_height": "ALTER TABLE cameras ADD COLUMN stream_height INTEGER DEFAULT 0",
            "stream_fps": "ALTER TABLE cameras ADD COLUMN stream_fps INTEGER DEFAULT 0",
            "stream_bitrate": "ALTER TABLE cameras ADD COLUMN stream_bitrate INTEGER DEFAULT 0",
            "stream_codec": "ALTER TABLE cameras ADD COLUMN stream_codec TEXT DEFAULT ''",
            "stream_quality_mode": "ALTER TABLE cameras ADD COLUMN stream_quality_mode TEXT DEFAULT 'auto'",
            "stream_degraded": "ALTER TABLE cameras ADD COLUMN stream_degraded INTEGER DEFAULT 0",
            "stream_degraded_reason": "ALTER TABLE cameras ADD COLUMN stream_degraded_reason TEXT DEFAULT ''",
            "enabled": "ALTER TABLE cameras ADD COLUMN enabled INTEGER DEFAULT 1",
        }
        for col, sql in migrations.items():
            if col not in existing_cols:
                try:
                    conn.execute(sql)
                    logger.info(f"[DB Migration] Added column {col} to cameras")
                except Exception as e:
                    logger.warning(f"[DB Migration] Failed to add {col} to cameras: {e}")

    def _init_alert_schema(self, conn):
        """Create alert_rules / alert_jobs / alert_delivery_logs tables."""
        conn.executescript("""
            CREATE TABLE IF NOT EXISTS alert_rules (
                tenant_id TEXT PRIMARY KEY,
                enabled INTEGER NOT NULL DEFAULT 1,
                camera_ids TEXT NOT NULL DEFAULT '[]',
                categories TEXT NOT NULL DEFAULT '["employee","customer","vip","shoplifter","unknown","watchlist"]',
                min_confidence REAL NOT NULL DEFAULT 0.6,
                cooldown_seconds INTEGER NOT NULL DEFAULT 300,
                quiet_hours_start TEXT DEFAULT '',
                quiet_hours_end TEXT DEFAULT '',
                channels TEXT NOT NULL DEFAULT '{}',
                updated_at TEXT NOT NULL DEFAULT ''
            );

            CREATE TABLE IF NOT EXISTS alert_jobs (
                id TEXT PRIMARY KEY,
                tenant_id TEXT NOT NULL,
                event_id TEXT NOT NULL,
                channel TEXT NOT NULL,
                payload TEXT NOT NULL DEFAULT '{}',
                status TEXT NOT NULL DEFAULT 'pending',
                attempts INTEGER NOT NULL DEFAULT 0,
                last_error TEXT DEFAULT '',
                scheduled_at TEXT NOT NULL,
                sent_at TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_alert_jobs_status ON alert_jobs(status, scheduled_at);
            CREATE INDEX IF NOT EXISTS idx_alert_jobs_event ON alert_jobs(event_id);

            CREATE TABLE IF NOT EXISTS alert_delivery_logs (
                id TEXT PRIMARY KEY,
                alert_job_id TEXT NOT NULL,
                event_id TEXT NOT NULL,
                channel TEXT NOT NULL,
                provider TEXT NOT NULL DEFAULT '',
                recipient TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL,
                response TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_alert_logs_event ON alert_delivery_logs(event_id);
            CREATE INDEX IF NOT EXISTS idx_alert_logs_created ON alert_delivery_logs(created_at);
        """)

    # ── Alert Rules ────────────────────────────────────────

    def get_alert_rules(self, tenant_id: str = "default") -> Dict:
        conn = self._connect()
        row = conn.execute("SELECT * FROM alert_rules WHERE tenant_id = ?", (tenant_id,)).fetchone()
        conn.close()
        if not row:
            return {
                "tenant_id": tenant_id,
                "enabled": True,
                "camera_ids": [],
                "categories": ["employee", "customer", "vip", "shoplifter", "unknown", "watchlist"],
                "min_confidence": 0.6,
                "cooldown_seconds": 300,
                "quiet_hours_start": "",
                "quiet_hours_end": "",
                "channels": {},
                "updated_at": "",
            }
        d = dict(row)
        d["enabled"] = bool(d.get("enabled"))
        d["camera_ids"] = json.loads(d.get("camera_ids") or "[]")
        d["categories"] = json.loads(d.get("categories") or "[]")
        d["channels"] = json.loads(d.get("channels") or "{}")
        return d

    def upsert_alert_rules(self, tenant_id: str, data: Dict) -> Dict:
        now = datetime.utcnow().isoformat()
        conn = self._connect()
        conn.execute(
            """INSERT INTO alert_rules
                (tenant_id, enabled, camera_ids, categories, min_confidence,
                 cooldown_seconds, quiet_hours_start, quiet_hours_end, channels, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(tenant_id) DO UPDATE SET
                 enabled = excluded.enabled,
                 camera_ids = excluded.camera_ids,
                 categories = excluded.categories,
                 min_confidence = excluded.min_confidence,
                 cooldown_seconds = excluded.cooldown_seconds,
                 quiet_hours_start = excluded.quiet_hours_start,
                 quiet_hours_end = excluded.quiet_hours_end,
                 channels = excluded.channels,
                 updated_at = excluded.updated_at""",
            (
                tenant_id,
                1 if data.get("enabled", True) else 0,
                json.dumps(data.get("camera_ids") or []),
                json.dumps(data.get("categories") or []),
                float(data.get("min_confidence", 0.6)),
                int(data.get("cooldown_seconds", 300)),
                data.get("quiet_hours_start") or "",
                data.get("quiet_hours_end") or "",
                json.dumps(data.get("channels") or {}),
                now,
            ),
        )
        conn.commit()
        conn.close()
        return self.get_alert_rules(tenant_id)

    # ── Alert Jobs ─────────────────────────────────────────

    def enqueue_alert_job(self, tenant_id: str, event_id: str, channel: str, payload: Dict) -> Dict:
        now = datetime.utcnow().isoformat()
        jid = str(uuid.uuid4())
        conn = self._connect()
        conn.execute(
            """INSERT INTO alert_jobs
                (id, tenant_id, event_id, channel, payload, status, attempts, scheduled_at, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?)""",
            (jid, tenant_id, event_id, channel, json.dumps(payload or {}), now, now, now),
        )
        conn.commit()
        conn.close()
        return {"id": jid, "status": "pending"}

    def claim_pending_alert_jobs(self, limit: int = 25) -> List[Dict]:
        now = datetime.utcnow().isoformat()
        conn = self._connect()
        rows = conn.execute(
            """SELECT * FROM alert_jobs
               WHERE status = 'pending' AND scheduled_at <= ?
               ORDER BY scheduled_at ASC LIMIT ?""",
            (now, limit),
        ).fetchall()
        conn.close()
        return [dict(r) for r in rows]

    def update_alert_job(self, job_id: str, **fields) -> None:
        if not fields:
            return
        fields["updated_at"] = datetime.utcnow().isoformat()
        cols = ", ".join(f"{k} = ?" for k in fields.keys())
        conn = self._connect()
        conn.execute(f"UPDATE alert_jobs SET {cols} WHERE id = ?", (*fields.values(), job_id))
        conn.commit()
        conn.close()

    def list_alert_jobs(self, tenant_id: str, limit: int = 100) -> List[Dict]:
        conn = self._connect()
        rows = conn.execute(
            "SELECT * FROM alert_jobs WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?",
            (tenant_id, limit),
        ).fetchall()
        conn.close()
        return [dict(r) for r in rows]

    def insert_alert_delivery_log(self, data: Dict) -> Dict:
        lid = str(uuid.uuid4())
        now = datetime.utcnow().isoformat()
        conn = self._connect()
        conn.execute(
            """INSERT INTO alert_delivery_logs
                (id, alert_job_id, event_id, channel, provider, recipient, status, response, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                lid,
                data.get("alert_job_id", ""),
                data.get("event_id", ""),
                data.get("channel", ""),
                data.get("provider", ""),
                data.get("recipient", ""),
                data.get("status", ""),
                data.get("response", "")[:2000] if data.get("response") else "",
                now,
            ),
        )
        conn.commit()
        conn.close()
        return {"id": lid}

    def list_alert_delivery_logs(self, tenant_id: str = "default", limit: int = 100) -> List[Dict]:
        # logs are joined to alert_jobs on tenant
        conn = self._connect()
        rows = conn.execute(
            """SELECT l.* FROM alert_delivery_logs l
               LEFT JOIN alert_jobs j ON l.alert_job_id = j.id
               WHERE COALESCE(j.tenant_id, ?) = ?
               ORDER BY l.created_at DESC LIMIT ?""",
            (tenant_id, tenant_id, limit),
        ).fetchall()
        conn.close()
        return [dict(r) for r in rows]

    def get_recent_alert_for(self, tenant_id: str, person_key: str, camera_id: str, channel: str, since_iso: str) -> Optional[Dict]:
        """Return the latest sent alert_job for cooldown checks. person_key matches event payload."""
        conn = self._connect()
        row = conn.execute(
            """SELECT * FROM alert_jobs
               WHERE tenant_id = ? AND channel = ? AND status = 'sent'
                 AND payload LIKE ? AND payload LIKE ?
                 AND COALESCE(sent_at, scheduled_at) >= ?
               ORDER BY COALESCE(sent_at, scheduled_at) DESC LIMIT 1""",
            (
                tenant_id, channel,
                f"%\"person_key\": \"{person_key}\"%",
                f"%\"camera_id\": \"{camera_id}\"%",
                since_iso,
            ),
        ).fetchone()
        conn.close()
        return dict(row) if row else None

    # ── Camera enabled flag ───────────────────────────────

    def set_camera_enabled(self, camera_id: str, enabled: bool) -> Optional[Dict]:
        now = datetime.utcnow().isoformat()
        conn = self._connect()
        conn.execute(
            "UPDATE cameras SET enabled = ?, updated_at = ? WHERE id = ?",
            (1 if enabled else 0, now, camera_id),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM cameras WHERE id = ?", (camera_id,)).fetchone()
        conn.close()
        return dict(row) if row else None

    # ── Cameras ──

    def list_cameras(self, tenant_id: str = "default") -> List[Dict]:
        conn = self._connect()
        rows = conn.execute(
            "SELECT * FROM cameras WHERE tenant_id = ? ORDER BY created_at DESC",
            (tenant_id,)
        ).fetchall()
        conn.close()
        return [dict(r) for r in rows]

    def get_camera(self, camera_id: str) -> Optional[Dict]:
        conn = self._connect()
        row = conn.execute("SELECT * FROM cameras WHERE id = ?", (camera_id,)).fetchone()
        conn.close()
        return dict(row) if row else None

    def add_camera(self, data: Dict) -> Dict:
        conn = self._connect()
        now = datetime.utcnow().isoformat()
        cam_id = data.get("id") or str(uuid.uuid4())
        # Check for duplicate by ip+xaddr
        existing = conn.execute(
            "SELECT id FROM cameras WHERE tenant_id = ? AND (ip = ? OR (xaddr != '' AND xaddr = ?))",
            (data.get("tenant_id", "default"), data.get("ip", ""), data.get("xaddr", ""))
        ).fetchone()
        if existing:
            conn.close()
            return {"id": existing["id"], "duplicate": True}
        conn.execute(
            """INSERT INTO cameras (id, tenant_id, name, type, ip, port, onvif_username, onvif_password,
               rtsp_url, xaddr, status, resolution, fps, gateway_id,
               onvif_profile_token, stream_uri, stream_width, stream_height,
               stream_fps, stream_bitrate, stream_codec, stream_quality_mode,
               created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (cam_id, data.get("tenant_id", "default"), data["name"], data.get("type", "RTSP"),
             data.get("ip", ""), data.get("port", 80),
             data.get("onvif_username", ""), data.get("onvif_password", ""),
             data.get("rtsp_url", ""), data.get("xaddr", ""),
             data.get("status", "UNKNOWN"), data.get("resolution", "1080p"),
             data.get("fps", 30), data.get("gateway_id"),
             data.get("onvif_profile_token", ""), data.get("stream_uri", ""),
             int(data.get("stream_width") or 0), int(data.get("stream_height") or 0),
             int(data.get("stream_fps") or 0), int(data.get("stream_bitrate") or 0),
             data.get("stream_codec", ""), data.get("stream_quality_mode", "auto"),
             now, now)
        )
        conn.commit()
        row = conn.execute("SELECT * FROM cameras WHERE id = ?", (cam_id,)).fetchone()
        conn.close()
        logger.info(f"[DB] Camera added: id={cam_id}, name={data['name']}, type={data.get('type')}, ip={data.get('ip')}")
        return dict(row)

    def delete_camera(self, camera_id: str) -> bool:
        conn = self._connect()
        cur = conn.execute("DELETE FROM cameras WHERE id = ?", (camera_id,))
        conn.commit()
        conn.close()
        return cur.rowcount > 0

    def update_camera_status(self, camera_id: str, status: str):
        conn = self._connect()
        now = datetime.utcnow().isoformat()
        conn.execute(
            "UPDATE cameras SET status = ?, last_seen_at = ?, updated_at = ? WHERE id = ?",
            (status, now, now, camera_id)
        )
        conn.commit()
        conn.close()

    def update_camera_stream(self, camera_id: str, fields: Dict[str, Any]) -> Optional[Dict]:
        """Update stream metadata columns. Unknown keys are ignored."""
        allowed = {
            "rtsp_url", "stream_uri", "onvif_profile_token",
            "stream_width", "stream_height", "stream_fps", "stream_bitrate",
            "stream_codec", "stream_quality_mode", "resolution", "fps",
            "stream_degraded", "stream_degraded_reason",
        }
        sets = {k: v for k, v in fields.items() if k in allowed}
        if not sets:
            return self.get_camera(camera_id)
        cols = ", ".join(f"{k} = ?" for k in sets.keys())
        vals = list(sets.values()) + [datetime.utcnow().isoformat(), camera_id]
        conn = self._connect()
        conn.execute(f"UPDATE cameras SET {cols}, updated_at = ? WHERE id = ?", vals)
        conn.commit()
        row = conn.execute("SELECT * FROM cameras WHERE id = ?", (camera_id,)).fetchone()
        conn.close()
        return dict(row) if row else None

    # ── Persons ──

    def list_persons(self, tenant_id: str) -> List[Dict]:
        conn = self._connect()
        rows = conn.execute("SELECT * FROM persons WHERE tenant_id = ? ORDER BY created_at DESC", (tenant_id,)).fetchall()
        conn.close()
        return [dict(r) for r in rows]

    def get_person(self, person_id: str) -> Optional[Dict]:
        conn = self._connect()
        row = conn.execute("SELECT * FROM persons WHERE id = ?", (person_id,)).fetchone()
        conn.close()
        return dict(row) if row else None

    def create_person(self, data: Dict) -> Dict:
        conn = self._connect()
        now = datetime.utcnow().isoformat()
        pid = data.get("id") or str(uuid.uuid4())
        tags = json.dumps(data.get("tags", []))
        conn.execute(
            """INSERT INTO persons (id, tenant_id, display_name, surname, email, phone, notes, external_id, status, tags, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (pid, data["tenant_id"], data["display_name"], data.get("surname", ""),
             data.get("email"), data.get("phone"), data.get("notes"),
             data.get("external_id"), data.get("status", "active"), tags, now, now)
        )
        conn.commit()
        row = conn.execute("SELECT * FROM persons WHERE id = ?", (pid,)).fetchone()
        conn.close()
        self._invalidate_cache(data["tenant_id"])
        return dict(row)

    def delete_person(self, person_id: str) -> bool:
        conn = self._connect()
        person = conn.execute("SELECT tenant_id FROM persons WHERE id = ?", (person_id,)).fetchone()
        cur = conn.execute("DELETE FROM persons WHERE id = ?", (person_id,))
        conn.execute("DELETE FROM face_embeddings WHERE person_id = ?", (person_id,))
        conn.execute("DELETE FROM enrollment_images WHERE person_id = ?", (person_id,))
        conn.commit()
        conn.close()
        if person:
            self._invalidate_cache(person["tenant_id"])
        return cur.rowcount > 0

    def update_person(self, person_id: str, data: Dict) -> Optional[Dict]:
        allowed = {"display_name", "surname", "email", "phone", "notes", "external_id", "status", "tags"}
        updates = {k: v for k, v in data.items() if k in allowed}
        if "tags" in updates:
            updates["tags"] = json.dumps(updates["tags"] or [])
        updates["updated_at"] = datetime.utcnow().isoformat()
        conn = self._connect()
        row = conn.execute("SELECT tenant_id FROM persons WHERE id = ?", (person_id,)).fetchone()
        if not row:
            conn.close()
            return None
        assignments = ", ".join([f"{k} = ?" for k in updates.keys()])
        conn.execute(f"UPDATE persons SET {assignments} WHERE id = ?", (*updates.values(), person_id))
        conn.commit()
        updated = conn.execute("SELECT * FROM persons WHERE id = ?", (person_id,)).fetchone()
        conn.close()
        self._invalidate_cache(row["tenant_id"])
        return dict(updated) if updated else None

    def add_enrollment_image(self, tenant_id: str, person_id: str, image_path: str, quality_score: float = 100, source: str = "UPLOAD") -> Dict:
        conn = self._connect()
        eid = str(uuid.uuid4())
        now = datetime.utcnow().isoformat()
        conn.execute(
            "INSERT INTO enrollment_images (id, person_id, tenant_id, image_path, quality_score, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (eid, person_id, tenant_id, image_path, quality_score, source, now),
        )
        conn.commit()
        conn.close()
        return {"id": eid, "person_id": person_id, "tenant_id": tenant_id, "image_path": image_path, "quality_score": quality_score, "source": source, "created_at": now}

    def list_enrollment_images(self, tenant_id: str, person_id: str = "") -> List[Dict]:
        conn = self._connect()
        if person_id:
            rows = conn.execute("SELECT * FROM enrollment_images WHERE tenant_id = ? AND person_id = ? ORDER BY created_at ASC", (tenant_id, person_id)).fetchall()
        else:
            rows = conn.execute("SELECT * FROM enrollment_images WHERE tenant_id = ? ORDER BY created_at ASC", (tenant_id,)).fetchall()
        conn.close()
        return [dict(r) for r in rows]

    def delete_enrollment_image(self, image_id: str) -> Optional[Dict]:
        """
        Delete a photo and the templates made from it, so the person is no
        longer recognised from that face. The row, with `templates_removed`.
        """
        conn = self._connect()
        row = conn.execute("SELECT * FROM enrollment_images WHERE id = ?", (image_id,)).fetchone()
        if not row:
            conn.close()
            return None
        removed = conn.execute("DELETE FROM face_embeddings WHERE enrollment_image_id = ?", (image_id,)).rowcount
        conn.execute("DELETE FROM enrollment_images WHERE id = ?", (image_id,))
        conn.commit()
        conn.close()
        if removed:
            self._invalidate_cache(row["tenant_id"])
        return {**dict(row), "templates_removed": removed}

    # ── Embeddings ──

    def add_embedding(self, tenant_id: str, person_id: str, embedding: List[float], model_version: str = "arcface-v1.0",
                      enrollment_image_id: Optional[str] = None) -> Dict:
        """
        Store a template. `enrollment_image_id`, the photo it was made from,
        must be a photo of the same person; the template is then deleted
        with that photo. ValueError if it is not.
        """
        conn = self._connect()
        try:
            if enrollment_image_id:
                photo = conn.execute(
                    "SELECT 1 FROM enrollment_images WHERE id = ? AND person_id = ? AND tenant_id = ?",
                    (enrollment_image_id, person_id, tenant_id),
                ).fetchone()
                if not photo:
                    raise ValueError("enrollment_image_id is not a photo of this person")
            eid = str(uuid.uuid4())
            now = datetime.utcnow().isoformat()
            emb_json = json.dumps(embedding)
            conn.execute(
                "INSERT INTO face_embeddings (id, person_id, tenant_id, embedding, model_version, created_at, enrollment_image_id) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (eid, person_id, tenant_id, emb_json, model_version, now, enrollment_image_id or None)
            )
            conn.commit()
        finally:
            conn.close()
        self._invalidate_cache(tenant_id)
        return {"id": eid, "person_id": person_id, "dims": len(embedding), "enrollment_image_id": enrollment_image_id or None}

    def _load_embeddings(self, tenant_id: str) -> List[Dict]:
        """Load all embeddings for a tenant into memory for fast matching."""
        conn = self._connect()
        rows = conn.execute("""
            SELECT e.id, e.person_id, e.embedding, p.display_name, p.tags
            FROM face_embeddings e
            JOIN persons p ON e.person_id = p.id
            WHERE e.tenant_id = ?
        """, (tenant_id,)).fetchall()
        conn.close()

        result = []
        skipped = 0
        for r in rows:
            try:
                emb = json.loads(r["embedding"])
                tags = json.loads(r["tags"]) if r["tags"] else []
                vec = np.asarray(emb, dtype=np.float32)
                # A gallery vector that is not unit length turns every
                # comparison against it into `cos * ||v||` — the person reads
                # as a weaker match than they are, and below ~||v|| < threshold
                # they can never match at all. Normalising here, once per load,
                # makes the dot product in identify()/verify() a real cosine
                # whatever produced the vector.
                if vec.size == 0 or not np.all(np.isfinite(vec)) or np.linalg.norm(vec) == 0:
                    skipped += 1
                    continue
                result.append({
                    "person_id": r["person_id"],
                    "display_name": r["display_name"],
                    "tags": tags,
                    "embedding": l2_normalize(vec),
                })
            except Exception:
                skipped += 1
                continue
        if skipped:
            logger.warning(f"Skipped {skipped} unusable embedding(s) for tenant {tenant_id}")
        return result

    def _invalidate_cache(self, tenant_id: str):
        self._embedding_cache.pop(tenant_id, None)
        for key in [k for k in self._matrix_cache if k[0] == tenant_id]:
            self._matrix_cache.pop(key, None)

    def set_scorer(self, dim: int, score_1n: Callable, score_1to1: Callable,
                   gate: Optional[Callable] = None) -> None:
        """
        Score templates of length `dim` with an engine's own calibration.

        Each callable takes (probe, gallery_matrix) and returns (cosine,
        confidence) arrays. Without one, a template is scored by its plain
        cosine, which is what the ArcFace engine has always reported.

        `gate(probe) -> cosine` is the engine's 1:1 identity gate (its 1e-5
        false-match-rate threshold). identify() requires a candidate's cosine
        to reach it as well as the confidence threshold: the 1:N confidence
        saturates to ~0.99 at a cosine below the gate, so a stranger would
        otherwise read as a near-certain match. Omit it for an engine whose
        confidence is a plain cosine (the gate is then the threshold itself).
        """
        self._scorers[int(dim)] = {"1n": score_1n, "1to1": score_1to1, "gate": gate}

    def _gate(self, query: np.ndarray) -> float:
        """The identity gate (cosine) a match must reach for this probe, or
        -inf when the engine has none (its confidence is already a cosine)."""
        gate = self._scorers.get(query.shape[0], {}).get("gate")
        if gate is None:
            return float("-inf")
        try:
            return float(gate(query))
        except Exception:  # noqa: BLE001 - a missing gate must not fail a match
            logger.warning("identity gate unavailable; falling back to the confidence threshold")
            return float("-inf")

    def _gallery_matrix(self, tenant_id: str, dim: int):
        """The tenant's templates of one length, stacked once and cached."""
        key = (tenant_id, int(dim))
        if key not in self._matrix_cache:
            rows = [e for e in self._get_cached_embeddings(tenant_id) if e["embedding"].shape[0] == dim]
            G = np.stack([e["embedding"] for e in rows]) if rows else np.zeros((0, dim), np.float32)
            self._matrix_cache[key] = (rows, G)
        return self._matrix_cache[key]

    def _score(self, mode: str, query: np.ndarray, G: np.ndarray):
        """(cosine, confidence) of a probe against a stacked gallery."""
        scorer = self._scorers.get(query.shape[0], {}).get(mode)
        if scorer is not None:
            cos, conf = scorer(query, G)
            return np.asarray(cos, np.float64), np.asarray(conf, np.float64)
        cos = (G @ l2_normalize(query)).astype(np.float64)
        return cos, cos

    def _get_cached_embeddings(self, tenant_id: str) -> List[Dict]:
        if tenant_id not in self._embedding_cache:
            self._embedding_cache[tenant_id] = self._load_embeddings(tenant_id)
        return self._embedding_cache[tenant_id]

    # ── Matching ──

    def identify(self, tenant_id: str, embedding: List[float], threshold: float = 0.48, limit: int = 5) -> Dict:
        """
        1:N identification against the enrolled gallery.

        `threshold` applies to the reported confidence: the calibrated 0..1
        confidence for an engine that registered a scorer (Ayonix: a true
        match reads >= 0.9, the runner-up <= 0.5), the plain cosine otherwise.

        Only templates the same length as the probe are compared. Templates
        from different engines live in unrelated spaces, so a probe from one
        must never be scored against the other's — before this filter a
        1536-d probe against a 512-d row raised on the dot product.
        """
        query = np.asarray(embedding, dtype=np.float32)
        rows, G = self._gallery_matrix(tenant_id, query.shape[0])
        if not rows:
            return {"matches": [], "top_match": None}

        cos, conf = self._score("1n", query, G)
        # A match must reach the confidence threshold AND the engine's identity
        # gate (cosine). Without the gate a stranger whose cosine saturates the
        # 1:N confidence to ~0.99 — below the gate the engine calls two faces
        # different people — would be reported as a near-certain match. This is
        # the same floor the camera path applies (matchFloor in _shared/edge.ts).
        gate = self._gate(query)
        passed = (conf >= threshold) & (cos >= gate)

        # Collapse to the best score per person before applying `limit`.
        # The gallery holds one row per enrolled photo, so without this a
        # person enrolled from five images can occupy every slot in a top-3
        # and hide the runners-up entirely — the caller asked for three
        # candidates and got one person three times. Taking the max keeps the
        # top match identical while making the rest of the list useful.
        best: Dict[str, Dict] = {}
        for i in np.flatnonzero(passed):
            entry = rows[i]
            current = best.get(entry["person_id"])
            if current is None or conf[i] > current["confidence"]:
                best[entry["person_id"]] = {
                    "person_id": entry["person_id"],
                    "display_name": entry["display_name"],
                    "tags": entry["tags"],
                    "confidence": round(float(conf[i]), 5),
                    "cosine": round(float(cos[i]), 5),
                }

        matches = sorted(best.values(), key=lambda m: m["confidence"], reverse=True)[:limit]

        return {
            "matches": matches,
            "top_match": matches[0] if matches else None,
        }

    def verify(self, tenant_id: str, person_id: str, embedding: List[float], threshold: float = 0.48) -> Dict:
        """
        1:1 verification against a specific person.

        For an engine with a scorer the confidence is its 1:1 confidence — for
        Ayonix, 0.5 exactly at the false-match-rate 1e-5 gate — not the 1:N
        one, which the SDK documents as the wrong number to gate on.
        """
        query = np.asarray(embedding, dtype=np.float32)
        rows, G = self._gallery_matrix(tenant_id, query.shape[0])
        idx = [i for i, e in enumerate(rows) if e["person_id"] == person_id]

        best_conf, best_cos, display_name = 0.0, 0.0, ""
        if idx:
            cos, conf = self._score("1to1", query, G[idx])
            k = int(np.argmax(conf))
            best_conf, best_cos = float(conf[k]), float(cos[k])
            display_name = rows[idx[k]]["display_name"]

        return {
            "matched": bool(idx) and best_conf >= threshold,
            "confidence": round(best_conf, 5),
            "cosine": round(best_cos, 5),
            "display_name": display_name,
        }

    # ── Event Logging (with tracking support) ──

    def log_verification(self, data: Dict) -> Dict:
        conn = self._connect()
        vid = str(uuid.uuid4())
        now = datetime.utcnow().isoformat()
        first_seen = data.get("first_seen", now)
        last_seen = data.get("last_seen", now)
        conn.execute(
            """INSERT INTO verification_logs
               (id, tenant_id, person_id, camera_id, confidence, matched, mode,
                thumbnail_path, metadata, created_at, track_id, first_seen, last_seen,
                duration_seconds, frame_count, is_static)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (vid, data["tenant_id"], data.get("person_id"), data.get("camera_id"),
             data.get("confidence", 0), 1 if data.get("matched") else 0,
             data.get("mode", "identify"), data.get("thumbnail_path"),
             json.dumps(data.get("metadata", {})), now,
             data.get("track_id"), first_seen, last_seen,
             data.get("duration_seconds", 0), data.get("frame_count", 1),
             1 if data.get("is_static") else 0)
        )
        conn.commit()
        conn.close()
        return {"id": vid, "created_at": now}

    def update_tracked_event(self, event_id: str, last_seen: str, duration_seconds: float,
                              frame_count: int, confidence: float = None,
                              person_id: str = None, is_static: bool = False) -> bool:
        """Update an existing tracked event instead of creating a new one."""
        conn = self._connect()
        if confidence is not None and person_id is not None:
            conn.execute(
                """UPDATE verification_logs SET last_seen = ?, duration_seconds = ?,
                   frame_count = ?, confidence = ?, person_id = ?, is_static = ?
                   WHERE id = ?""",
                (last_seen, duration_seconds, frame_count, confidence,
                 person_id, 1 if is_static else 0, event_id)
            )
        else:
            conn.execute(
                """UPDATE verification_logs SET last_seen = ?, duration_seconds = ?,
                   frame_count = ?, is_static = ? WHERE id = ?""",
                (last_seen, duration_seconds, frame_count,
                 1 if is_static else 0, event_id)
            )
        conn.commit()
        conn.close()
        logger.debug(f"EVENT_UPDATED id={event_id} duration={duration_seconds:.1f}s frames={frame_count}")
        return True

    def log_event(self, data: Dict) -> Dict:
        conn = self._connect()
        eid = str(uuid.uuid4())
        now = datetime.utcnow().isoformat()
        conn.execute(
            "INSERT INTO event_logs (id, tenant_id, event_type, person_id, camera_id, details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (eid, data["tenant_id"], data["event_type"], data.get("person_id"),
             data.get("camera_id"), json.dumps(data.get("details", {})), now)
        )
        conn.commit()
        conn.close()
        return {"id": eid}

    def get_events(self, tenant_id: str, limit: int = 100) -> List[Dict]:
        conn = self._connect()
        rows = conn.execute(
            "SELECT * FROM event_logs WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?",
            (tenant_id, limit)
        ).fetchall()
        conn.close()
        return [dict(r) for r in rows]

    def get_verification_logs(self, tenant_id: str, limit: int = 100) -> List[Dict]:
        conn = self._connect()
        rows = conn.execute(
            "SELECT * FROM verification_logs WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?",
            (tenant_id, limit)
        ).fetchall()
        conn.close()
        return [dict(r) for r in rows]

    # ── Export / Import ──

    def export_persons(self, tenant_id: str) -> Dict:
        """Export persons + embeddings for backup."""
        persons = self.list_persons(tenant_id)
        conn = self._connect()
        embeddings = []
        for p in persons:
            rows = conn.execute("SELECT * FROM face_embeddings WHERE person_id = ?", (p["id"],)).fetchall()
            for r in rows:
                embeddings.append({
                    "person_id": r["person_id"],
                    "embedding": json.loads(r["embedding"]),
                    "model_version": r["model_version"],
                })
        conn.close()
        return {"persons": persons, "embeddings": embeddings}

    def import_persons(self, data: Dict) -> int:
        """Import persons + embeddings from backup."""
        count = 0
        for p in data.get("persons", []):
            try:
                self.create_person(p)
                count += 1
            except Exception:
                pass
        for e in data.get("embeddings", []):
            try:
                self.add_embedding(e.get("tenant_id", "default"), e["person_id"], e["embedding"], e.get("model_version", "arcface-v1.0"))
            except Exception:
                pass
        return count

    def enrolled_count(self, tenant_id: str) -> int:
        conn = self._connect()
        row = conn.execute("SELECT COUNT(DISTINCT person_id) as cnt FROM face_embeddings WHERE tenant_id = ?", (tenant_id,)).fetchone()
        conn.close()
        return row["cnt"] if row else 0
