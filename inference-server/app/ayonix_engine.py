"""
The Ayonix FRS 1:N engine (ayonix_frs_1n) as this server's face recogniser.

Engine 003 embeds each face with three networks (KP-RPE ViT-B, TopoFR-R100,
LVFace-B) after its own detection and DFA landmark refinement, and fuses them
into one unit-norm 1536-float template. Its raw cosine is not a probability —
genuine pairs land around 0.4-0.7, impostors around 0.2-0.35 — so matches are
reported as the SDK's calibrated confidence: a T-norm against a fixed
background cohort mapped through a fitted logistic, on which a true match
reads >= 0.9 and the runner-up <= 0.5.

The package is not vendored into this repository. Its recognition weights are
licensed for research / non-commercial use only (see LICENSE_NOTICE.md inside
the package), and at ~1.9 GB it does not belong in git. It is mounted at
`settings.ayonix_frs_home` at deploy time, and everything here imports the SDK
from there — the same code, the same calibration maths, the same numbers the
vendor validated.

Lifecycle: `start()` brings the engine up on a background thread (about
3-11 s), so the HTTP server answers health checks immediately. Callers use
`active()`, which waits for a starting engine instead of failing, and returns
None when the ArcFace engine is selected. When this engine is selected but
cannot start, `active()` raises: silently falling back to ArcFace would embed
probes in a space the gallery is not in, which reads as "nobody matches"
rather than as the broken install it is.
"""
from __future__ import annotations

import contextlib
import logging
import os
import sys
import tempfile
import threading
import time
from typing import Any, Dict, Iterator, List, Optional, Tuple

import numpy as np

logger = logging.getLogger(__name__)

ENGINE_ID = "ayonix-frs-003"
DIM = 1536


class EngineUnavailable(RuntimeError):
    """The Ayonix engine is selected but is not running."""


def package_present(home: str) -> bool:
    """True when `home` holds an ayonix_frs_1n package the SDK can start from."""
    return all(
        os.path.isfile(os.path.join(home, *parts))
        for parts in (("python", "ayonix_frs.py"), ("config", "config.json"), ("config", "models", "det_10g.onnx"))
    )


def select(face_engine: str, home: str) -> str:
    """Resolve the configured engine to "ayonix" or "arcface"."""
    choice = (face_engine or "auto").strip().lower()
    if choice in ("ayonix", "arcface"):
        return choice
    if choice != "auto":
        raise ValueError(f"FACE_ENGINE must be auto, ayonix or arcface; got {face_engine!r}")
    return "ayonix" if package_present(home) else "arcface"


def package_version(home: str) -> str:
    try:
        with open(os.path.join(home, "VERSION"), encoding="utf-8") as f:
            return f.read().strip().split(" (", 1)[0]
    except OSError:
        return "unknown"


class AyonixEngine:
    """One running engine: an `embed_server` process plus the profile's calibration."""

    def __init__(self, home: str, profile: str = "general", device: str = "auto", crop_margin: float = 0.6):
        sdk_dir = os.path.join(home, "python")
        if sdk_dir not in sys.path:
            sys.path.insert(0, sdk_dir)
        import ayonix_frs  # noqa: E402 — the SDK shipped inside the mounted package

        self.home = home
        self.profile = profile
        self.crop_margin = float(crop_margin)
        self.version = package_version(home)
        self.detector_path = os.path.join(home, "config", "models", "det_10g.onnx")
        t0 = time.time()
        self.frs = ayonix_frs.AyonixFRS(profile=profile, device=device)
        self.provider = self.frs.provider or "unknown"
        self.startup_seconds = round(time.time() - t0, 1)

    # ── embedding ─────────────────────────────────────────────

    def embed_image(self, bgr: np.ndarray) -> Optional[np.ndarray]:
        """Template of the main face in a BGR image, or None when there is none."""
        if bgr is None or bgr.size == 0:
            return None
        return self.frs.emb.embed_array(np.ascontiguousarray(bgr))

    def _crop_box(self, image: np.ndarray, bbox) -> Optional[Tuple[int, int, int, int]]:
        """Where face_crop cuts the image (left, top, right, bottom), or None."""
        h, w = image.shape[:2]
        x1, y1, x2, y2 = (float(v) for v in bbox)
        side = max(x2 - x1, y2 - y1)
        if side <= 0:
            return None
        half = side / 2.0 + self.crop_margin * side
        cx, cy = (x1 + x2) / 2.0, (y1 + y2) / 2.0
        l, t = int(max(0, round(cx - half))), int(max(0, round(cy - half)))
        r, b = int(min(w, round(cx + half))), int(min(h, round(cy + half)))
        if r - l < 16 or b - t < 16:
            return None
        return l, t, r, b

    def face_crop(self, image: np.ndarray, bbox) -> Optional[np.ndarray]:
        """
        What the engine is given for the face inside `bbox` (x1, y1, x2, y2 in
        image pixels): a square crop with context around the face rather than a
        tight box, since the engine detects, selects and aligns on its own and
        tight crops starve its detector of the forehead and chin it aligns on.
        In a crowded frame the margin can take in part of a neighbour; the
        engine's main-face rule (area, centrality, confidence) keeps the
        centred face, and embed_face checks it did. None when the box is too
        small to embed.
        """
        box = self._crop_box(image, bbox)
        if box is None:
            return None
        l, t, r, b = box
        return image[t:b, l:r]

    def embed_face(self, image: np.ndarray, bbox) -> Optional[np.ndarray]:
        """
        Template of the face inside `bbox` (x1, y1, x2, y2 in image pixels);
        see face_crop. None when there is none, or when the face the engine
        read in the crop is not that one: the engine finds the face in the
        crop itself, and when `bbox` is on something that is not a face (the
        detector here took a pattern for one) with a real face in the margin,
        it read that face, whose name then came back for a box not on it.
        The engine's own eye centres (SDK 1.6.0+, from the same pass) must lie
        in `bbox`.
        """
        from .face_boxes import eyes_inside

        box = self._crop_box(image, bbox)
        if box is None:
            return None
        l, t, r, b = box
        crop = image[t:b, l:r]
        embed_eyes = getattr(self.frs.emb, "embed_eyes", None)
        if embed_eyes is None:
            return self.embed_image(crop)
        with _png(crop) as path:
            vec, eyes = embed_eyes(path)
        if vec is None:
            return None
        if eyes is not None:
            x1, y1, x2, y2 = (float(v) for v in bbox)
            centres = [float(v) for v in np.asarray(eyes, dtype=np.float64).ravel()[:4]]
            if len(centres) == 4 and not eyes_inside(centres, (x1 - l, y1 - t, x2 - l, y2 - t)):
                logger.info("[Engine] the face read is beside the face detected, not it: no template")
                return None
        return np.asarray(vec, dtype=np.float32)

    # ── scoring ───────────────────────────────────────────────

    def to_profile(self, raw) -> np.ndarray:
        """Raw engine vector(s) -> this profile's space. Identity for "general"."""
        x = np.atleast_2d(np.asarray(raw, dtype=np.float32))
        return self.frs._adapt(x) if self.frs._U is not None else x

    def score(self, probe_raw, gallery_raw: np.ndarray) -> Tuple[np.ndarray, np.ndarray]:
        """
        (cosine, calibrated confidence) of one probe against every gallery row.

        Both are taken in the profile's space, and the confidence is the SDK's
        own 1:N calibration, so these are the numbers `AyonixFRS.identify`
        would report for the same gallery.
        """
        probe = self.to_profile(probe_raw)[0]
        G = self.to_profile(gallery_raw)
        cos = G @ probe
        return cos, self.frs._confidence(cos, probe)

    def score_1to1(self, probe_raw, gallery_raw, fmr: str = "1e-5") -> Tuple[np.ndarray, np.ndarray]:
        """
        (cosine, 1:1 confidence) for checking a claimed identity.

        The 1:1 confidence is 1 / (1 + FMR(cos) / FMR_gate): exactly 0.5 at the
        profile's calibrated threshold for `fmr`, ~0.91 ten times safer than
        it, ~0.09 ten times riskier. The SDK documents this, not the 1:N
        confidence, as the number to decide a 1:1 claim on.
        """
        probe = self.to_profile(probe_raw)[0]
        cos = self.to_profile(gallery_raw) @ probe
        conf = np.array([self.frs.confidence_from_cosine(float(c), fmr=fmr) for c in cos], dtype=np.float64)
        return cos, conf

    def calibration(self, probe_raw) -> Dict[str, Any]:
        """
        The parameters that turn a raw cosine against this probe into its
        calibrated confidence: conf = 1 / (1 + exp(-A * ((cos - mu) / sd - B))).

        Published with every embedding so a matcher that only has cosines —
        the hosted Postgres `identify_face` — can still report calibrated
        confidence. Exact for the "general" profile, whose space is the raw one.

        Also `gate`: the profile's 1:1 threshold at FMR 1e-5 (cosine), the
        score below which the SDK calls two faces different people. A match
        must reach it as well: the 1:N confidence above saturates below it
        (0.99 asks ~0.28 of a cosine whose 1e-5 gate is 0.34), so on a gallery
        of a thousand people a confidence threshold alone let about one
        stranger in twenty match someone.
        """
        probe = self.to_profile(probe_raw)[0]
        if self.frs.cohort is not None:
            sc = self.frs.cohort @ probe
            mu, sd = float(sc.mean()), float(sc.std()) + 1e-9
        else:
            p = probe.astype(np.float64)
            mu = float(p @ self.frs._cm)
            sd = float(np.sqrt(max(p @ self.frs._cS @ p, 0.0))) + 1e-9
        out: Dict[str, Any] = {"mu": mu, "sd": sd, "A": float(self.frs.A), "B": float(self.frs.B), "profile": self.profile}
        thr = getattr(self.frs, "thr_1to1", None) or {}
        gate = thr.get("1e-5")
        if gate is not None:
            out["gate"] = float(gate)
        if thr:
            # Every calibrated 1:1 threshold (false-match rate -> cosine): a
            # stricter one decides when a match is sure enough to learn from.
            out["gates"] = {k: float(v) for k, v in thr.items()}
        upd = self.update_rule()
        if upd:
            out["update"] = upd
        occ = self.occlusion_rule()
        if occ:
            out["occ"] = occ
        return out

    # ── masked and visor-cut faces (the SDK's occlusion variants, 1.6.0) ──

    def occlusion_rule(self) -> Optional[Dict[str, Any]]:
        """
        The profile's rule for occluded faces, when it has one (SDK 1.6.0+):

        * `gates`: the 1:1 thresholds (false-match rate -> cosine) for a face
          scored as the best of an enrolment photo and its masked and
          visor-cut versions; fitted so occluded faces keep the false-match
          rate the plain rule gives them;
        * `tau`: the occlusion index above which a face counts as occluded
          (only then are the versions used);
        * `delta`: what a version's score is lowered by.

        None when the profile has none (then nothing about matching changes).
        """
        thr = getattr(self.frs, "thr_occ", None) or {}
        tau = getattr(self.frs, "occ_tau", None)
        if not thr or tau is None or getattr(self.frs, "_ref", None) is None:
            return None
        return {
            "gates": {k: float(v) for k, v in thr.items()},
            "tau": float(tau),
            "delta": float(getattr(self.frs, "occ_delta", 0.0) or 0.0),
        }

    def occlusion(self, probe_raw) -> Optional[Dict[str, Any]]:
        """
        How occluded a face looks, as the SDK measures it (occlusion_index): a
        masked or visor-cut face resembles masked and visor-cut versions of
        the 500 reference ID photos shipped with the engine more than the
        photos themselves, so the mean of that difference rises with the
        occlusion. `occluded`: past the profile's line (`tau`).

        The SDK's formula, computed here rather than through
        AyonixFRS.occlusion_index: that one caches the last probe on the
        shared object, which two requests on worker threads would overwrite
        for each other.
        """
        rule = self.occlusion_rule()
        if rule is None or probe_raw is None:
            return None
        probe = self.to_profile(probe_raw)[0]
        ref_card, ref_mask, ref_visor = self.frs._ref
        index = float((np.maximum(ref_mask @ probe, ref_visor @ probe) - ref_card @ probe).mean())
        return {"index": round(index, 6), "occluded": bool(index > rule["tau"])}

    def variants(self, crop: np.ndarray) -> Tuple[Optional[np.ndarray], Dict[str, np.ndarray]]:
        """
        Raw templates of a masked and a visor-cut version of the face in
        `crop` (what face_crop gives the engine for an enrolment photo's
        face), made by the SDK's occlusion.py from the eye centres the engine
        finds: a light surgical mask from the nose bridge to below the chin,
        and a dark band down to just above the eyes. Returns (the crop's own
        template from the same engine pass, {"mask": ..., "visor": ...}).
        ({} when the profile has no occlusion rule or the engine finds no eyes.)
        """
        if self.occlusion_rule() is None or crop is None or crop.size == 0:
            return None, {}
        import occlusion  # noqa: E402 — the SDK's own, next to ayonix_frs.py

        with _png(crop) as path:
            base, eyes = self.frs.emb.embed_eyes(path)
        if base is None or eyes is None:
            return None, {}
        out: Dict[str, np.ndarray] = {}
        for kind, image in occlusion.variants(np.ascontiguousarray(crop), eyes).items():
            with _png(image) as path:
                vec = self.frs.emb.embed(path)
            if vec is not None:
                out[str(kind)] = np.asarray(vec, dtype=np.float32)
        return np.asarray(base, dtype=np.float32), out

    # ── frame quality (the SDK's quality model, 1.12.0) ─────────

    def quality(self, raws) -> Optional[np.ndarray]:
        """
        The SDK's frame quality of each raw template: the cosine the face is
        expected to have with other faces of the same person (a small model on
        the template itself, calib/quality.npz). Higher is more usable; on the
        vendor's held-out video 0.52 / 0.57 / 0.60 are the 10th / 20th / 30th
        percentiles. None when the package has no quality model.
        """
        if getattr(self.frs, "_qm", None) is None or raws is None or len(raws) == 0:
            return None
        R = np.atleast_2d(np.asarray(raws, dtype=np.float64))
        return np.asarray(self.frs._quality(R), dtype=np.float64).ravel()

    def update_rule(self) -> Optional[Dict[str, Any]]:
        """The SDK's template-updating rule, when the profile has one: keep the
        `K` latest captures of a person accepted at the 1e-5 gate, fuse them
        with the enrolment template per network, and score that template
        `shift` lower (thr_upd less the 1e-5 gate), which keeps the false-match
        rate at the enrolment-only level."""
        upd = getattr(self.frs, "upd", None)
        thr = getattr(self.frs, "thr_1to1", None) or {}
        if not isinstance(upd, dict) or "thr_upd" not in upd or "1e-5" not in thr:
            return None
        return {"K": int(upd.get("K", 3)), "shift": round(float(upd["thr_upd"]) - float(thr["1e-5"]), 6)}

    def segments(self) -> Optional[List[Tuple[int, float]]]:
        """Each network's part of a template and its weight in it ((size,
        weight) per network): how the SDK fuses templates, per network."""
        sw = getattr(self.frs, "_sw", None)
        if sw is None:
            return None
        sw = [float(x) for x in np.asarray(sw).ravel()]
        if not sw or DIM % len(sw):
            return None
        return [(DIM // len(sw), w) for w in sw]

    def same_person_cosine(self) -> float:
        """A cosine below which two views are not of the same person (the
        1e-3 gate): used to leave a stray view out of a fused template."""
        thr = getattr(self.frs, "thr_1to1", None) or {}
        return float(thr.get("1e-3", 0.24))

    def gate(self, probe_raw=None, fmr: str = "1e-5") -> float:
        """The identity gate (cosine) a 1:N match must reach: the profile's 1:1
        threshold at this false-match rate. The 1:N calibrated confidence
        saturates to ~0.99 at a cosine below it, so identify() requires a match
        to reach this as well as the confidence threshold, as the camera path
        does. Profile-constant, so `probe_raw` is ignored. -inf when unknown
        (then the confidence threshold alone decides, the old behaviour)."""
        thr = getattr(self.frs, "thr_1to1", None) or {}
        g = thr.get(fmr)
        return float(g) if g is not None else float("-inf")

    def close(self) -> None:
        self.frs.close()


@contextlib.contextmanager
def _png(image: np.ndarray) -> Iterator[str]:
    """`image` in a temporary PNG file, for the engine's path-based requests."""
    import cv2  # noqa: E402

    fd, path = tempfile.mkstemp(suffix=".png")
    os.close(fd)
    try:
        if not cv2.imwrite(path, image):
            raise ValueError("could not write the face image for the engine")
        yield path
    finally:
        with contextlib.suppress(OSError):
            os.unlink(path)


# ── process-wide engine ───────────────────────────────────────

_lock = threading.Lock()
_ready = threading.Event()
_engine: Optional[AyonixEngine] = None
_selected: Optional[str] = None
_state = "not_started"          # not_started | starting | ready | failed | disabled
_error: Optional[str] = None
_home: Optional[str] = None


def start(settings) -> str:
    """
    Decide which engine this process uses and, for Ayonix, start it in the
    background. Idempotent. Returns "ayonix" or "arcface".
    """
    global _selected, _state, _home
    with _lock:
        if _selected is not None:
            return _selected
        _home = settings.ayonix_frs_home
        _selected = select(settings.face_engine, _home)
        if _selected == "arcface":
            _state = "disabled"
            _ready.set()
            logger.info("[Engine] ArcFace selected (FACE_ENGINE=%s; the Ayonix FRS package is %s at %s)",
                        settings.face_engine, "there" if package_present(_home) else "not found", _home)
            return _selected
        _state = "starting"

    def _boot():
        global _engine, _state, _error
        try:
            if not package_present(settings.ayonix_frs_home):
                raise EngineUnavailable(f"no ayonix_frs_1n package at {settings.ayonix_frs_home}")
            eng = AyonixEngine(
                settings.ayonix_frs_home,
                profile=settings.ayonix_profile,
                device=settings.ayonix_device,
                crop_margin=settings.ayonix_crop_margin,
            )
            with _lock:
                _engine, _state = eng, "ready"
            logger.info("[Engine] %s %s ready in %ss on %s (profile=%s)",
                        ENGINE_ID, eng.version, eng.startup_seconds, eng.provider, eng.profile)
        except Exception as e:  # surfaced through status() and every active() call
            with _lock:
                _state, _error = "failed", f"{type(e).__name__}: {e}"
            logger.error("[Engine] Ayonix FRS failed to start: %s", _error)
        finally:
            _ready.set()

    threading.Thread(target=_boot, name="ayonix-engine-boot", daemon=True).start()
    return _selected


def selected() -> Optional[str]:
    return _selected


def active(wait: float = 120.0) -> Optional[AyonixEngine]:
    """
    The running Ayonix engine, or None when ArcFace is selected (or start()
    was never called). Waits for an engine that is still starting.
    """
    if _selected is None or _selected == "arcface":
        return None
    if not _ready.wait(timeout=wait):
        raise EngineUnavailable("the Ayonix FRS engine is still starting")
    if _engine is None:
        raise EngineUnavailable(_error or "the Ayonix FRS engine is not running")
    return _engine


def status() -> Dict[str, Any]:
    """What /health reports about the recogniser. Never blocks."""
    eng = _engine
    out: Dict[str, Any] = {"engine": _selected or "not_started", "state": _state}
    if _selected == "ayonix":
        out.update({"id": ENGINE_ID, "dim": DIM, "package": _home})
    if eng is not None:
        out.update({"version": eng.version, "provider": eng.provider, "profile": eng.profile,
                    "startup_seconds": eng.startup_seconds,
                    # Makes masked and visor-cut versions of enrolment photos (/variants).
                    "occlusion": eng.occlusion_rule() is not None})
    if _error:
        out["error"] = _error
    return out


def stop() -> None:
    global _engine
    with _lock:
        eng, _engine = _engine, None
    if eng is not None:
        eng.close()


def _reset_for_tests() -> None:
    global _engine, _selected, _state, _error, _home
    stop()
    _selected, _state, _error, _home = None, "not_started", None, None
    _ready.clear()
