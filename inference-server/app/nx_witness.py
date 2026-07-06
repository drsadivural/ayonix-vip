"""
Nx Witness / Nx Meta camera import.

Pulls the camera list from an Nx server's REST API and registers each camera in the offline
camera DB with its Nx RTSP URL, so Nx cameras appear in the UI Cameras screen and stream
through the existing ffmpeg RTSP pipeline (real video, not snapshots).

Nx serves each camera over RTSP at rtsp://<user>:<pass>@<server>:7001/<cameraId> using digest
auth, so the target user must have digest auth enabled in Nx.
"""

import json
import logging
import os
from urllib.parse import urlparse, quote

import httpx

logger = logging.getLogger("nx_witness")

# Persisted on the mounted /data volume so credentials survive restarts and re-syncs.
NX_CONFIG_PATH = os.environ.get("NX_CONFIG_PATH", "/data/nx.json")


def load_config() -> dict:
    try:
        with open(NX_CONFIG_PATH) as f:
            return json.load(f)
    except Exception:
        return {}


def save_config(cfg: dict) -> None:
    try:
        os.makedirs(os.path.dirname(NX_CONFIG_PATH), exist_ok=True)
        with open(NX_CONFIG_PATH, "w") as f:
            json.dump(cfg, f)
        try:
            os.chmod(NX_CONFIG_PATH, 0o600)
        except Exception:
            pass
    except Exception as e:
        logger.warning("Could not persist Nx config: %s", e)


def _login(base: str, user: str, password: str) -> str:
    with httpx.Client(verify=False, timeout=15.0) as c:
        r = c.post(
            f"{base}/rest/v2/login/sessions",
            json={"username": user, "password": password, "setCookie": False},
        )
        r.raise_for_status()
        token = r.json().get("token")
        if not token:
            raise RuntimeError("Nx login returned no token (check credentials)")
        return token


def _devices(base: str, token: str) -> list:
    with httpx.Client(verify=False, timeout=20.0) as c:
        r = c.get(f"{base}/rest/v2/devices", headers={"Authorization": f"Bearer {token}"})
        r.raise_for_status()
        return r.json()


def sync(db, stream_manager, base: str, user: str, password: str, tenant_id: str = "default") -> dict:
    """Import/refresh all Nx cameras. Returns a summary dict."""
    base = base.rstrip("/")
    token = _login(base, user, password)
    devices = _devices(base, token)
    nx_host = urlparse(base).hostname or "127.0.0.1"

    added, existing, streams = 0, 0, 0
    for d in devices:
        cam_id = d.get("id") or d.get("physicalId")
        if not cam_id:
            continue
        name = d.get("name") or d.get("model") or "Nx Camera"
        status_raw = (d.get("status") or "").lower()
        status = "ONLINE" if status_raw == "online" else ("OFFLINE" if status_raw == "offline" else "UNKNOWN")
        # Real camera IP (for display + de-dup) taken from its Nx source URL.
        cam_ip = urlparse(d.get("url", "") or "").hostname or nx_host
        # Nx proxies each camera over RTSP (digest auth); the server transcodes, so the
        # backend only needs to reach the Nx host.
        rtsp = f"rtsp://{quote(user)}:{quote(password)}@{nx_host}:7001/{cam_id}"

        data = {
            "id": "nx_" + str(cam_id).strip("{}"),
            "tenant_id": tenant_id,
            "name": name,
            "type": "RTSP",
            "ip": cam_ip,
            "rtsp_url": rtsp,
            "status": status,
            "vendor": d.get("vendor") or "Nx Witness",
        }
        res = db.add_camera(data)
        if res.get("duplicate"):
            existing += 1
            target_id = res["id"]
            # Keep the Nx RTSP URL / status fresh on re-sync.
            try:
                db.update_camera_stream(target_id, {"rtsp_url": rtsp})
                db.update_camera_status(target_id, status)
            except Exception:
                pass
        else:
            added += 1
            target_id = data["id"]

        if status == "ONLINE":
            try:
                stream_manager.start_stream(target_id, rtsp, 10)
                streams += 1
            except Exception as e:
                logger.warning("start_stream failed for %s: %s", name, e)

    logger.info("[nx] import: %d added, %d existing, %d streams, %d total", added, existing, streams, len(devices))
    return {"added": added, "existing": existing, "streamsStarted": streams, "total": len(devices)}
