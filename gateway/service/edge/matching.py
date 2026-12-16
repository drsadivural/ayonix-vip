"""
Matching on the device (recognition role): a copy of the company's gallery,
and the same match rule the server applies.

The server's rule (supabase/functions/_shared/edge.ts, matchFloor): an engine
that calibrates publishes, with each template, the numbers that turn a cosine
against it into a confidence, and its own 1:1 gate. A match must reach the
cosine of the configured confidence, and never fall below the gate. For an
engine that does not calibrate, a plain cosine threshold.
"""
from __future__ import annotations

import base64
import math
import threading
from typing import Any, Dict, Iterable, List, Optional, Tuple

import numpy as np


def is_calibration(c: Any) -> bool:
    try:
        return (
            isinstance(c, dict)
            and all(isinstance(c.get(k), (int, float)) and math.isfinite(c[k]) for k in ("mu", "sd", "A", "B"))
            and c["sd"] > 0
            and c["A"] > 0
        )
    except Exception:
        return False


def calibrated_confidence(c: Dict[str, float], cosine: float) -> float:
    z = (cosine - c["mu"]) / c["sd"]
    return 1.0 / (1.0 + math.exp(-c["A"] * (z - c["B"])))


def cosine_for_confidence(c: Dict[str, float], confidence: float) -> float:
    p = min(0.999, max(0.001, confidence))
    return c["mu"] + c["sd"] * (c["B"] + math.log(p / (1.0 - p)) / c["A"])


def match_floor(calibration: Any, confidence: float, raw_threshold: float) -> float:
    if not is_calibration(calibration):
        return raw_threshold
    floor = cosine_for_confidence(calibration, confidence)
    gate = calibration.get("gate")
    if isinstance(gate, (int, float)) and math.isfinite(gate):
        floor = max(floor, float(gate))
    return floor


def reported_confidence(calibration: Any, cosine: float) -> float:
    return calibrated_confidence(calibration, cosine) if is_calibration(calibration) else cosine


def decode_template(b64: str) -> np.ndarray:
    """A template as the server sends it: base64 of little-endian float32."""
    return np.frombuffer(base64.b64decode(b64), dtype="<f4").astype(np.float32)


def encode_template(vec: Iterable[float]) -> str:
    return base64.b64encode(np.asarray(list(vec), dtype="<f4").tobytes()).decode("ascii")


class Gallery:
    """The company's templates of one engine, as one matrix of unit rows.

    Replaced whole on every sync (a new object is built, then swapped in), so
    matching never sees a half-loaded gallery.
    """

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._matrix = np.zeros((0, 0), dtype=np.float32)
        self._person_ids: List[str] = []
        self.names: Dict[str, str] = {}
        self.version: Optional[str] = None
        self.model_version: Optional[str] = None

    @property
    def size(self) -> int:
        return len(self._person_ids)

    def load(
        self,
        templates: Iterable[Tuple[str, np.ndarray]],
        names: Dict[str, str],
        version: Optional[str],
        model_version: Optional[str],
    ) -> None:
        rows: List[np.ndarray] = []
        pids: List[str] = []
        dim: Optional[int] = None
        for pid, vec in templates:
            v = np.asarray(vec, dtype=np.float32).ravel()
            if dim is None:
                dim = v.size
            if v.size != dim or not np.all(np.isfinite(v)):
                continue
            n = float(np.linalg.norm(v))
            if n <= 0:
                continue
            rows.append(v / n)
            pids.append(pid)
        matrix = np.vstack(rows) if rows else np.zeros((0, dim or 0), dtype=np.float32)
        with self._lock:
            self._matrix, self._person_ids = matrix, pids
            self.names = dict(names)
            self.version, self.model_version = version, model_version

    def best(self, probe: Iterable[float]) -> Tuple[Optional[str], float]:
        """The closest person and the cosine (their best template); (None, 0) if empty."""
        with self._lock:
            matrix, pids = self._matrix, self._person_ids
        if not pids:
            return None, 0.0
        p = np.asarray(list(probe) if not isinstance(probe, np.ndarray) else probe, dtype=np.float32).ravel()
        if p.size != matrix.shape[1]:
            return None, 0.0
        n = float(np.linalg.norm(p))
        if n <= 0:
            return None, 0.0
        scores = matrix @ (p / n)
        i = int(np.argmax(scores))
        return pids[i], float(scores[i])
