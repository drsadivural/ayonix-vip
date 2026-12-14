"""
Re-embed stored enrolment photos with the active recognition engine.

Templates from different engines live in unrelated spaces, so switching
engines leaves every enrolled person unmatchable until they have a template
from the new one. This job finds people whose enrolment photos are on disk but
who have no template tagged with the active engine's model version, and embeds
those photos through the same path live enrolment uses.

Old templates are left in place. They are never compared with the new
engine's probes (identify() only scores templates of the probe's length), and
keeping them makes going back to the previous engine a configuration change
rather than a re-enrolment.

People enrolled without a stored photo cannot be recovered this way; they are
counted as `no_photo` so the operator knows who has to be re-enrolled.

Each new template is linked to the photo it was made from, so deleting that
photo deletes it too (OfflineDB.delete_enrollment_image).
"""
from __future__ import annotations

import logging
import threading
import time
from typing import Callable, Dict, List, Optional, Tuple

logger = logging.getLogger(__name__)

_lock = threading.Lock()
_status: Dict = {"state": "idle"}


def status() -> Dict:
    with _lock:
        return dict(_status)


def _update(**kw) -> None:
    with _lock:
        _status.update(kw)


def pending(db, model_version: str) -> Tuple[List[Tuple[str, str, str, str]], int]:
    """
    (photos to embed, people with no stored photo) for `model_version`. Each
    photo is (tenant id, person id, file path, photo id).

    A person counts as done once any of their templates carries the version,
    so a re-run after a crash resumes rather than duplicating.
    """
    conn = db._connect()
    try:
        photos = conn.execute(
            """SELECT ei.id, ei.tenant_id, ei.person_id, ei.image_path
                 FROM enrollment_images ei
                WHERE NOT EXISTS (SELECT 1 FROM face_embeddings fe
                                   WHERE fe.person_id = ei.person_id AND fe.model_version = ?)
                ORDER BY ei.person_id, ei.created_at""",
            (model_version,),
        ).fetchall()
        no_photo = conn.execute(
            """SELECT COUNT(DISTINCT fe.person_id) FROM face_embeddings fe
                WHERE fe.model_version != ?
                  AND NOT EXISTS (SELECT 1 FROM face_embeddings n
                                   WHERE n.person_id = fe.person_id AND n.model_version = ?)
                  AND NOT EXISTS (SELECT 1 FROM enrollment_images ei WHERE ei.person_id = fe.person_id)""",
            (model_version, model_version),
        ).fetchone()[0]
    finally:
        conn.close()
    return [(r["tenant_id"], r["person_id"], r["image_path"], r["id"]) for r in photos], int(no_photo)


def run(db, embed: Callable[[object], Optional[list]], model_version: str,
        read_image: Optional[Callable[[str], object]] = None) -> Dict:
    """
    Embed every pending photo. `embed(bgr)` returns a template or None.
    Blocking; call it from a background thread. Returns the final status.
    """
    if read_image is None:
        import cv2
        read_image = cv2.imread

    photos, no_photo = pending(db, model_version)
    people = {p for _, p, _, _ in photos}
    _update(state="running", model_version=model_version, total=len(photos), done=0,
            embedded=0, failed=0, people=len(people), no_photo=no_photo,
            started_at=time.time(), finished_at=None, error=None)
    if photos:
        logger.info("[Reembed] %d photo(s) of %d person(s) need %s templates; %d person(s) have no stored photo",
                    len(photos), len(people), model_version, no_photo)
    try:
        for tenant_id, person_id, path, image_id in photos:
            try:
                img = read_image(path)
                vec = embed(img) if img is not None else None
                if vec:
                    db.add_embedding(tenant_id, person_id, list(vec), model_version, enrollment_image_id=image_id)
                    _update(embedded=status()["embedded"] + 1)
                else:
                    _update(failed=status()["failed"] + 1)
                    logger.warning("[Reembed] no usable face in %s", path)
            except Exception as e:  # one bad file must not stop the rest
                _update(failed=status()["failed"] + 1)
                logger.warning("[Reembed] %s: %s", path, e)
            _update(done=status()["done"] + 1)
        _update(state="done", finished_at=time.time())
    except Exception as e:
        _update(state="failed", error=f"{type(e).__name__}: {e}", finished_at=time.time())
        logger.error("[Reembed] stopped: %s", e)
    final = status()
    if photos:
        logger.info("[Reembed] %s: %d embedded, %d without a usable face",
                    final["state"], final["embedded"], final["failed"])
    return final


def start(db, embed: Callable, model_version: str) -> None:
    """Run the job on a daemon thread unless one is already running."""
    if status().get("state") == "running":
        return
    threading.Thread(target=run, args=(db, embed, model_version), name="reembed", daemon=True).start()
