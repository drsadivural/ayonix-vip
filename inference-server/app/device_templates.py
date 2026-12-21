"""
Templates for the devices' face engine: one for every enrolment photo.

AI boxes and NVRs without an engine of their own make face templates with
their built-in ArcFace (gateway/service/edge/engine_local.py), for the
feature extraction and face recognition modes; those can only be compared
with ArcFace templates. This keeps one for every enrolment photo of every
company, beside the server's own engine's: it finds the photos that have none
(public.device_templates_missing), reads each from storage, makes its template
with this server's ArcFace (the same pipeline as /extract: face_engine.
detect_faces_offline, with the close-up retry enrolment uses), and stores it
linked to the photo (public.add_device_template), so deleting the photo
deletes it too. A photo with no readable face is noted
(public.note_device_template_gap) and tried again a day later.

On a customer's own server (app/edition.py, STRICT) only the photos of a
company whose licence is for this machine get templates (app/licence.py);
the others are noted, and tried again a day later.

It runs as its own service (deploy/tencent/compose.yml,
ayonix-device-templates) where the ArcFace model files are installed:

    python -m app.device_templates

Settings, in the environment: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (the
server's own API), MODELS_DIR (det_10g.onnx and w600k_r50.onnx),
DEVICE_ENGINE (the template version, arcface-v1.0).
"""
from __future__ import annotations

import logging
import os
import signal
import time
from typing import Any, Callable, Dict, List, Optional
from urllib.parse import quote

logger = logging.getLogger("device_templates")

MODEL_VERSION = "arcface-v1.0"
BUCKET = "enrollment-images"
PUBLIC_MARKER = f"/storage/v1/object/public/{BUCKET}/"
BATCH = 25
IDLE_SECONDS = 30.0


def storage_path(image_url: str) -> Optional[str]:
    """The photo's path in the bucket: as stored, or from an old public URL."""
    if not image_url:
        return None
    if PUBLIC_MARKER in image_url:
        return image_url.split(PUBLIC_MARKER, 1)[1] or None
    if image_url.startswith(("http://", "https://")):
        return None
    return image_url.lstrip("/")


class Api:
    """The server's own API (PostgREST and Storage), with its service key."""

    def __init__(self, base: str, key: str, client=None):
        import httpx

        self.base = base.rstrip("/")
        self.headers = {"apikey": key, "Authorization": f"Bearer {key}"}
        self.client = client or httpx.Client(timeout=60.0)

    def rpc(self, name: str, args: Dict[str, Any]) -> Any:
        resp = self.client.post(f"{self.base}/rest/v1/rpc/{name}", json=args,
                                headers={**self.headers, "Content-Type": "application/json"})
        if resp.status_code >= 300:
            raise RuntimeError(f"{name}: HTTP {resp.status_code} {resp.text[:200]}")
        return resp.json() if resp.content else None

    def licence_key(self, tenant_id: str) -> Optional[str]:
        resp = self.client.get(f"{self.base}/rest/v1/tenant_licenses",
                               params={"tenant_id": f"eq.{tenant_id}", "select": "license_key"}, headers=self.headers)
        if resp.status_code >= 300:
            raise RuntimeError(f"tenant_licenses: HTTP {resp.status_code}")
        rows = resp.json() or []
        return rows[0].get("license_key") if rows else None

    def photo(self, path: str) -> Optional[bytes]:
        resp = self.client.get(f"{self.base}/storage/v1/object/{BUCKET}/{quote(path)}", headers=self.headers)
        if resp.status_code == 200:
            return resp.content
        if resp.status_code in (400, 404):
            return None
        raise RuntimeError(f"storage: HTTP {resp.status_code}")


class Keeper:
    """One pass at a time: `run_once()` -> how many photos it looked at."""

    def __init__(self, api: Api, embed: Callable[[bytes], Optional[List[float]]], model_version: str = MODEL_VERSION):
        self.api = api
        self.embed = embed
        self.model_version = model_version
        self.made = 0
        self.gaps = 0
        self._licences: Dict[str, bool] = {}

    def licensed(self, tenant_id: str) -> bool:
        """A customer build: whether this company's licence is for this machine (asked once a pass)."""
        from app import edition, licence

        if not edition.STRICT:
            return True
        if tenant_id not in self._licences:
            key = self.api.licence_key(tenant_id)
            self._licences[tenant_id] = bool(key) and licence.cached_check(key).ok
        return self._licences[tenant_id]

    def run_once(self, batch: int = BATCH) -> int:
        rows = self.api.rpc("device_templates_missing", {"p_model_version": self.model_version, "p_limit": batch}) or []
        self._licences: Dict[str, bool] = {}
        for row in rows:
            photo_id = row["photo_id"]
            if not self.licensed(str(row.get("tenant_id") or "")):
                self._gap(photo_id, "the company has no licence for this machine")
                continue
            path = storage_path(row.get("image_url") or "")
            data = self.api.photo(path) if path else None
            if data is None:
                self._gap(photo_id, "the photo is not in storage")
                continue
            try:
                emb = self.embed(data)
            except Exception as exc:  # a damaged file
                self._gap(photo_id, f"the photo could not be read: {exc}")
                continue
            if emb is None:
                self._gap(photo_id, "no face found in the photo")
                continue
            if self.api.rpc("add_device_template", {"p_photo_id": photo_id, "p_model_version": self.model_version,
                                                     "p_embedding": [float(v) for v in emb]}):
                self.made += 1
        return len(rows)

    def _gap(self, photo_id: str, reason: str) -> None:
        self.gaps += 1
        self.api.rpc("note_device_template_gap", {"p_photo_id": photo_id, "p_model_version": self.model_version,
                                                  "p_reason": reason})


def arcface_embedder(models_dir: str) -> Callable[[bytes], Optional[List[float]]]:
    """The template of an enrolment photo's main face, as /extract makes it with ArcFace."""
    from app import face_engine

    face_engine.preload_offline_models(models_dir, False)

    def embed(data: bytes) -> Optional[List[float]]:
        img = face_engine.image_from_bytes(data)
        faces = face_engine.detect_with_closeup_retry(
            lambda im: face_engine.detect_faces_offline(im, models_dir, False, 1, 0.5), img)
        emb = faces[0].get("embedding") if faces else None
        return list(emb) if emb else None

    return embed


def main() -> None:  # pragma: no cover - the service
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    # Not a line for every look at the database (every 30 s): only what it made, and problems.
    logging.getLogger("httpx").setLevel(logging.WARNING)
    base = os.environ["SUPABASE_URL"]
    key = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
    models_dir = os.environ.get("MODELS_DIR", "/models/arcface")
    version = os.environ.get("DEVICE_ENGINE") or MODEL_VERSION
    if version != MODEL_VERSION:
        raise SystemExit(f"DEVICE_ENGINE must be {MODEL_VERSION} (the engine devices have built in); got {version!r}")
    stop = {"now": False}
    signal.signal(signal.SIGTERM, lambda *_: stop.update(now=True))
    keeper = Keeper(Api(base, key), arcface_embedder(models_dir), version)
    logger.info("Keeping a %s template of every enrolment photo (models in %s)", version, models_dir)
    reported = (0, 0)
    while not stop["now"]:
        try:
            seen = keeper.run_once()
        except Exception as exc:  # the database or storage restarting: try again shortly
            logger.warning("Device templates: %s", exc)
            seen = 0
            time.sleep(10)
        if (keeper.made, keeper.gaps) != reported:
            reported = (keeper.made, keeper.gaps)
            logger.info("Device templates: %d made, %d photos without a readable face", *reported)
        if seen < BATCH:
            for _ in range(int(IDLE_SECONDS)):
                if stop["now"]:
                    break
                time.sleep(1)


if __name__ == "__main__":  # pragma: no cover
    main()
