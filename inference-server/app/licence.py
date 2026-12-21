"""Licences, on the machine the engine runs on.

A licence key is base64url(payload JSON) "." base64url(Ed25519 signature),
issued by the vendor (scripts/generate-license.mjs) with a private key that
never leaves the vendor; only the public key is here. A version 2 key is bound
to one machine, and checked against a clock this module keeps.

Which machine
    Several of the machine's identifiers, each hashed (they are never sent or
    kept as they are): the firmware's system UUID, the board's and the
    system's serial numbers, the TPM's endorsement key, the disks' serial
    numbers, the network cards' burned-in addresses, the installation ID of
    the operating system and the CPU's model. A licence lists the hashes of
    the machine it was issued for, and holds while enough of them (by weight,
    60%) are still there: a new disk or network card keeps it; another
    machine, or a copy of the disk or of a virtual machine on other hardware,
    does not.

    On Linux they are read from the host's /sys and /etc/machine-id (mounted
    into the container at /host). On Windows the engine asks Windows itself
    when it runs there natively; in WSL it reads what the Windows side wrote
    at boot (deploy/windows/machine-id.ps1, mounted at /host/ayonix).

Which time
    The latest time this machine has been seen at is kept (a mark, in the
    engine's data volume). A clock set back more than 36 hours behind it is
    noticed, and the licence waits until the clock is right; within that, the
    expiry is judged against the mark, so going back gains nothing. While the
    machine runs, the mark follows real time (the kernel's clock since boot,
    which setting the date does not move), so a clock set far ahead by
    mistake does not drag the mark with it. After a boot the mark waits ten
    minutes for the clock to be synchronised before it trusts it again.
    Nothing earlier than the licence's own issue date, the build of this
    engine, or the server's own record (the database's mark, passed as a
    witness) is believed.
"""
from __future__ import annotations

import base64
import hashlib
import json
import logging
import math
import os
import re
import secrets
import subprocess
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Sequence, Tuple

from . import edition

logger = logging.getLogger("ayonix.licence")

# The vendor's public key (raw Ed25519, base64url). AYONIX_LICENSE_PUBLIC_KEY
# replaces it, except in a customer build.
LICENSE_PUBLIC_KEY = "UESYk3VkzCIYeKIdrelQv5jBU_YcjcbyanTdHX3fXmI"
PRODUCT = "FRS"

# kind: (code in a machine code, weight)
KINDS: Dict[str, Tuple[int, int]] = {
    "uuid": (1, 3), "board": (2, 2), "serial": (3, 2), "tpm": (4, 3),
    "disk": (5, 2), "nic": (6, 2), "os": (7, 1), "cpu": (8, 1),
}
KIND_OF_CODE = {code: kind for kind, (code, _) in KINDS.items()}
MULTI = {"disk", "nic"}
PER_KIND = 3
PLATFORMS = {"unknown": 0, "linux": 1, "windows": 2, "wsl": 3}
PLATFORM_OF_CODE = {code: name for name, code in PLATFORMS.items()}
# A licence holds while this share of its machine's identifiers (by weight) match.
NEED = 0.6
# The least weight a machine must show to be licensed at all.
MIN_WEIGHT = 4

TOLERANCE = 36 * 3600   # how far behind the mark the clock may be
SETTLE = 600            # after a boot, how long before the clock is trusted again
SLACK = 300             # a clock this close to real time is taken as it is

HOST_ROOT = Path(os.environ.get("AYONIX_HOST_ROOT", "/host"))


# ── values, as compared ──────────────────────────────────────────────────────
_BOGUS = {
    re.sub(r"\s+", "", v).lower()
    for v in (
        "", "none", "null", "n/a", "na", "default string", "to be filled by o.e.m.", "to be filled by oem",
        "not applicable", "not specified", "not available", "system serial number", "chassis serial number",
        "base board serial number", "baseboard serial number", "serial number", "0", "123456789",
        "1234567890", "oem", "o.e.m.", "invalid", "unknown", "empty", "default", "sn12345678",
    )
}
_BOGUS_UUIDS = {"03000200-0400-0500-0006-000700080009", "00020003-0004-0005-0006-000700080009"}
_UUID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")


def norm_serial(value: object) -> Optional[str]:
    t = re.sub(r"\s+", "", str(value or "")).strip()
    if len(t) < 4 or t.lower() in _BOGUS or len(set(t.lower())) <= 2:
        return None
    return t.upper()[:128]


def norm_uuid(value: object) -> Optional[str]:
    t = str(value or "").strip().lower()
    if not _UUID_RE.fullmatch(t) or t in _BOGUS_UUIDS or len(set(t.replace("-", ""))) <= 3:
        return None
    return t


def norm_mac(value: object) -> Optional[str]:
    t = re.sub(r"[^0-9a-f]", "", str(value or "").lower())
    if len(t) != 12:
        return None
    first = int(t[:2], 16)
    # Multicast, or locally administered (random, virtual): not a card's own.
    if first & 1 or first & 2 or t == "0" * 12:
        return None
    return ":".join(t[i:i + 2] for i in range(0, 12, 2))


def norm_osid(value: object) -> Optional[str]:
    t = re.sub(r"[^0-9a-f]", "", str(value or "").lower())
    return t if len(t) == 32 and len(set(t)) > 3 else None


def norm_tpm(value: object) -> Optional[str]:
    t = re.sub(r"[^0-9a-f]", "", str(value or "").lower())
    return t if len(t) >= 40 and len(set(t)) > 3 else None


def norm_cpu(value: object) -> Optional[str]:
    t = re.sub(r"\s+", " ", str(value or "")).strip().lower()
    return t[:200] or None


_NORM = {
    "uuid": norm_uuid, "board": norm_serial, "serial": norm_serial, "tpm": norm_tpm,
    "disk": norm_serial, "nic": norm_mac, "os": norm_osid, "cpu": norm_cpu,
}


@dataclass
class Identity:
    """This machine's identifiers (normalised), by kind, and where they came from."""
    platform: str = "unknown"
    values: Dict[str, List[str]] = field(default_factory=dict)
    note: Optional[str] = None


def identity_from(platform: str, raw: Dict[str, object], note: Optional[str] = None) -> Identity:
    """An identity from raw values ({kind: value or [values]}), normalised and filtered."""
    values: Dict[str, List[str]] = {}
    for kind, norm in _NORM.items():
        given = raw.get(kind)
        items = given if isinstance(given, (list, tuple)) else [given]
        kept = sorted({v for v in (norm(x) for x in items) if v})
        if kept:
            values[kind] = kept[:PER_KIND] if kind in MULTI else kept[:1]
    return Identity(platform=platform, values=values, note=note)


def part_hash(kind: str, value: str) -> str:
    return hashlib.sha256(f"ayonix-frs/machine/v2|{kind}|{value}".encode("utf-8")).hexdigest()[:16]


def machine_parts(identity: Identity) -> List[Tuple[str, str]]:
    """(kind, hash) for each identifier, in a stable order."""
    out: List[Tuple[str, str]] = []
    for kind in KINDS:
        for value in identity.values.get(kind, []):
            out.append((kind, part_hash(kind, value)))
    return out


def weight_of(parts: Iterable[Tuple[str, str]]) -> int:
    return sum(KINDS[k][1] for k in {k for k, _ in parts if k in KINDS})


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _from_b64url(text: str) -> bytes:
    text = re.sub(r"\s+", "", text)
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def machine_code(parts: Sequence[Tuple[str, str]], platform: str) -> str:
    """What the console shows, and the vendor puts in a licence: FRS2-..."""
    body = bytes([2, PLATFORMS.get(platform, 0), len(parts)])
    for kind, h in parts:
        body += bytes([KINDS[kind][0]]) + bytes.fromhex(h)
    return "FRS2-" + _b64url(body + hashlib.sha256(body).digest()[:4])


def parse_machine_code(code: str) -> Tuple[str, List[Tuple[str, str]]]:
    """(platform, parts) of a machine code; ValueError when it is not one."""
    text = re.sub(r"\s+", "", str(code or ""))
    if not text.upper().startswith("FRS2-"):
        raise ValueError("not a machine code: it starts with FRS2-")
    try:
        raw = _from_b64url(text[5:])
    except (ValueError, TypeError):
        raise ValueError("not a machine code: it has characters a code cannot have") from None
    if len(raw) < 7 or hashlib.sha256(raw[:-4]).digest()[:4] != raw[-4:]:
        raise ValueError("the machine code is incomplete or mistyped: copy all of it")
    body = raw[:-4]
    if body[0] != 2:
        raise ValueError("this machine code is for another version")
    count = body[2]
    if len(body) != 3 + 9 * count:
        raise ValueError("the machine code is incomplete or mistyped: copy all of it")
    parts = []
    for i in range(count):
        at = 3 + 9 * i
        kind = KIND_OF_CODE.get(body[at])
        if kind is None:
            raise ValueError("the machine code names an identifier this version does not know")
        parts.append((kind, body[at + 1:at + 9].hex()))
    return PLATFORM_OF_CODE.get(body[1], "unknown"), parts


def match(licensed: Sequence[Sequence[str]], current: Sequence[Tuple[str, str]], need: float = NEED) -> Dict[str, object]:
    """How much of the licensed machine this one is: by kind, each kind's weight once."""
    have: Dict[str, set] = {}
    for kind, h in current:
        have.setdefault(kind, set()).add(h)
    want: Dict[str, set] = {}
    for item in licensed:
        if len(item) == 2 and item[0] in KINDS:
            want.setdefault(item[0], set()).add(str(item[1]).lower())
    total = sum(KINDS[k][1] for k in want)
    score = sum(KINDS[k][1] for k, hs in want.items() if hs & have.get(k, set()))
    need = min(max(float(need or NEED), 0.3), 1.0)
    # At least `need` of the weight, and never less than 3 points (or all there is).
    needed = max(min(3, total), math.ceil(need * total - 1e-9)) if total else 1
    return {"ok": total > 0 and score >= needed, "score": score, "total": total, "need": needed,
            "matched": sorted(k for k, hs in want.items() if hs & have.get(k, set())),
            "missing": sorted(k for k, hs in want.items() if not hs & have.get(k, set()))}


# ── reading this machine ─────────────────────────────────────────────────────
def _read(path: Path, limit: int = 4096) -> Optional[str]:
    try:
        with open(path, "rb") as fh:
            data = fh.read(limit)
        text = data.decode("utf-8", "replace").strip().strip("\x00").strip()
        return text or None
    except OSError:
        return None


def _vpd_serial(path: Path) -> Optional[str]:
    """A SCSI/ATA disk's serial from VPD page 0x80."""
    try:
        data = path.read_bytes()
    except OSError:
        return None
    if len(data) < 5 or data[1] != 0x80:
        return None
    n = int.from_bytes(data[2:4], "big")
    return data[4:4 + n].decode("ascii", "replace").strip() or None


def _sysroot() -> Path:
    mounted = HOST_ROOT / "sys"
    return mounted if (mounted / "class").is_dir() else Path("/sys")


def _linux_disks(sysroot: Path) -> List[str]:
    out = []
    block = sysroot / "block"
    try:
        names = sorted(os.listdir(block))
    except OSError:
        return out
    for dev in names:
        if re.match(r"(loop|ram|zram|dm-|md|sr|fd|nbd|zd|mmcblk\d+boot)", dev):
            continue
        d = block / dev
        if _read(d / "removable") == "1" or not (d / "device").exists():
            continue
        serial = (_read(d / "device" / "serial") or _read(d / "serial")
                  or _vpd_serial(d / "device" / "vpd_pg80") or _read(d / "device" / "wwid"))
        if serial:
            out.append(serial)
    return out


def _linux_nics(sysroot: Path) -> List[str]:
    out = []
    net = sysroot / "class" / "net"
    try:
        names = sorted(os.listdir(net))
    except OSError:
        return out
    for name in names:
        d = net / name
        if name == "lo" or not (d / "device").exists():
            continue
        # 0: the card's own address (not one set by hand or made up).
        if _read(d / "addr_assign_type") not in (None, "0"):
            continue
        if "/usb" in os.path.realpath(d / "device"):
            continue
        mac = _read(d / "address")
        if mac:
            out.append(mac)
    return out


def _cpu_model() -> Optional[str]:
    text = _read(Path("/proc/cpuinfo"), 65536) or ""
    for key in ("model name", "Hardware", "Model", "cpu model", "Processor"):
        m = re.search(rf"^{re.escape(key)}\s*:\s*(.+)$", text, re.M)
        if m:
            return m.group(1)
    return None


def _in_wsl() -> bool:
    release = (_read(Path("/proc/sys/kernel/osrelease")) or "").lower()
    return "microsoft" in release or "wsl" in release


# The same as deploy/windows/machine-id.ps1 collects: keep the two alike.
WINDOWS_PS = r"""
$ErrorActionPreference = 'SilentlyContinue'
$o = [ordered]@{ v = 1 }
$o.uuid = (Get-CimInstance Win32_ComputerSystemProduct).UUID
$o.board = (Get-CimInstance Win32_BaseBoard).SerialNumber
$o.serial = (Get-CimInstance Win32_BIOS).SerialNumber
$o.disk = @(Get-CimInstance Win32_DiskDrive | Where-Object { $_.InterfaceType -ne 'USB' -and $_.MediaType -notmatch 'Removable|External' } | ForEach-Object { $_.SerialNumber })
$o.nic = @(Get-NetAdapter -Physical | Where-Object { $_.PnPDeviceID -notmatch '^USB' } | ForEach-Object { if ($_.PermanentAddress) { $_.PermanentAddress } else { $_.MacAddress } })
$o.os = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Cryptography').MachineGuid
$o.cpu = (Get-CimInstance Win32_Processor | Select-Object -First 1).Name
try { $o.tpm = (Get-TpmEndorsementKeyInfo -HashAlgorithm Sha256).PublicKeyHash } catch {}
$o | ConvertTo-Json -Compress
"""


def _windows_identity() -> Identity:
    try:
        out = subprocess.run(
            ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", WINDOWS_PS],
            capture_output=True, text=True, timeout=60,
        ).stdout
        return identity_from("windows", json.loads(out or "{}"))
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        return Identity(platform="windows", note=f"Windows did not say which machine this is: {exc}")


def collect_identity() -> Identity:
    """This machine, as well as it can be read from here."""
    if os.name == "nt":
        return _windows_identity()
    if _in_wsl():
        host = HOST_ROOT / "ayonix" / "machine.json"
        raw: Dict[str, object] = {}
        note = None
        try:
            raw = json.loads(host.read_text(encoding="utf-8-sig"))
        except (OSError, ValueError):
            note = ("Windows has not said which PC this is: the scheduled task \"Ayonix FRS (WSL)\" writes it "
                    "at startup (deploy/windows/machine-id.ps1).")
        raw = {k: v for k, v in raw.items() if k in _NORM and k != "cpu"}
        # The CPU is read here, not from the file: the two must be the same machine.
        raw["cpu"] = _cpu_model()
        return identity_from("wsl", raw, note)
    sysroot = _sysroot()
    dmi = sysroot / "class" / "dmi" / "id"
    machine_id = (_read(HOST_ROOT / "etc" / "machine-id") or _read(HOST_ROOT / "ayonix" / "machine-id")
                  or _read(Path("/etc/machine-id")))
    return identity_from("linux", {
        "uuid": _read(dmi / "product_uuid"),
        "board": _read(dmi / "board_serial"),
        "serial": _read(dmi / "product_serial"),
        "disk": _linux_disks(sysroot),
        "nic": _linux_nics(sysroot),
        "os": machine_id,
        "cpu": _cpu_model(),
    })


_identity_cache: Optional[Tuple[float, Identity]] = None
_identity_lock = threading.Lock()


def this_machine(max_age: float = 600.0) -> Identity:
    global _identity_cache
    with _identity_lock:
        if _identity_cache and time.monotonic() - _identity_cache[0] < max_age:
            return _identity_cache[1]
        ident = collect_identity()
        _identity_cache = (time.monotonic(), ident)
        return ident


def machine_summary(identity: Optional[Identity] = None) -> Dict[str, object]:
    ident = identity or this_machine()
    parts = machine_parts(ident)
    weight = weight_of(parts)
    return {
        "code": machine_code(parts, ident.platform),
        "platform": ident.platform,
        "kinds": sorted({k for k, _ in parts}, key=list(KINDS).index),
        "weight": weight,
        "enough": weight >= MIN_WEIGHT,
        "note": ident.note,
    }


# ── Ed25519 ─────────────────────────────────────────────────────────────────
# RFC 8032's verification, for an engine whose Python has no `cryptography`.
_P = 2 ** 255 - 19
_L = 2 ** 252 + 27742317777372353535851937790883648493
_D = -121665 * pow(121666, _P - 2, _P) % _P
_I = pow(2, (_P - 1) // 4, _P)


def _add(p, q):
    a = (p[1] - p[0]) * (q[1] - q[0]) % _P
    b = (p[1] + p[0]) * (q[1] + q[0]) % _P
    c = 2 * p[3] * q[3] * _D % _P
    d = 2 * p[2] * q[2] % _P
    e, f, g, h = b - a, d - c, d + c, b + a
    return (e * f % _P, g * h % _P, f * g % _P, e * h % _P)


def _mul(s, p):
    q = (0, 1, 1, 0)
    while s > 0:
        if s & 1:
            q = _add(q, p)
        p = _add(p, p)
        s >>= 1
    return q


def _same(p, q):
    return (p[0] * q[2] - q[0] * p[2]) % _P == 0 and (p[1] * q[2] - q[1] * p[2]) % _P == 0


def _x_of(y, sign):
    if y >= _P:
        return None
    x2 = (y * y - 1) * pow(_D * y * y + 1, _P - 2, _P)
    if x2 == 0:
        return None if sign else 0
    x = pow(x2, (_P + 3) // 8, _P)
    if (x * x - x2) % _P:
        x = x * _I % _P
    if (x * x - x2) % _P:
        return None
    if (x & 1) != sign:
        x = _P - x
    return x


def _point(s: bytes):
    if len(s) != 32:
        return None
    y = int.from_bytes(s, "little")
    sign = y >> 255
    y &= (1 << 255) - 1
    x = _x_of(y, sign)
    return None if x is None else (x, y, 1, x * y % _P)


_GY = 4 * pow(5, _P - 2, _P) % _P
_GX = _x_of(_GY, 0)
_G = (_GX, _GY, 1, _GX * _GY % _P)


def _verify_pure(public: bytes, message: bytes, signature: bytes) -> bool:
    if len(public) != 32 or len(signature) != 64:
        return False
    a = _point(public)
    r = _point(signature[:32])
    if a is None or r is None:
        return False
    s = int.from_bytes(signature[32:], "little")
    if s >= _L:
        return False
    h = int.from_bytes(hashlib.sha512(signature[:32] + public + message).digest(), "little") % _L
    return _same(_mul(s, _G), _add(r, _mul(h, a)))


def verify_signature(public: bytes, message: bytes, signature: bytes) -> bool:
    try:
        from cryptography.exceptions import InvalidSignature
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
    except ImportError:  # pragma: no cover - depends on the engine's Python
        return _verify_pure(public, message, signature)
    try:
        Ed25519PublicKey.from_public_bytes(public).verify(signature, message)
        return True
    except (InvalidSignature, ValueError):
        return False


def public_key() -> bytes:
    override = "" if edition.STRICT else os.environ.get("AYONIX_LICENSE_PUBLIC_KEY", "").strip()
    return _from_b64url(override or LICENSE_PUBLIC_KEY)


# ── the clock ───────────────────────────────────────────────────────────────
def _iso(t: float) -> str:
    return datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_time(text: object) -> Optional[float]:
    if not isinstance(text, str) or not text:
        return None
    try:
        t = datetime.fromisoformat(text.replace("Z", "+00:00").replace(" ", "T"))
    except ValueError:
        return None
    if t.tzinfo is None:
        t = t.replace(tzinfo=timezone.utc)
    return t.timestamp()


# How long a clock code is good for a reset, as the engine's own clock counts:
# the mark moves on with real time while the clock is behind it.
RESET_WINDOW = 7 * 86400.0


class Clock:
    """The latest time this machine has been seen at, and how far behind it the clock is."""

    def __init__(self, path: Path) -> None:
        self.path = path
        self.lock = threading.Lock()
        self.run = secrets.token_hex(8)
        self.started = time.monotonic()

    def _boot(self) -> Tuple[str, float]:
        """(which boot, seconds since it): the kernel's where it says, else this process's."""
        boot = _read(Path("/proc/sys/kernel/random/boot_id"))
        up = _read(Path("/proc/uptime"))
        if boot and up:
            try:
                return boot, float(up.split()[0])
            except ValueError:
                pass
        return f"run-{self.run}", time.monotonic() - self.started

    def _load(self) -> Dict[str, object]:
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
            return data if isinstance(data, dict) else {}
        except (OSError, ValueError):
            return {}

    def _save(self, state: Dict[str, object]) -> None:
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.path.with_name(self.path.name + f".{secrets.token_hex(4)}.tmp")
            tmp.write_text(json.dumps(state), encoding="utf-8")
            os.replace(tmp, self.path)
        except OSError as exc:  # pragma: no cover - disk full, read-only volume
            logger.warning("could not keep the licence clock at %s: %s", self.path, exc)

    def tick(self, floors: Iterable[Optional[float]] = (), now: Optional[float] = None,
             boot: Optional[Tuple[str, float]] = None) -> Dict[str, object]:
        """Move the mark on, and say what time can be trusted now."""
        now = time.time() if now is None else float(now)
        floor = max([edition.BUILD_TIME or 0.0] + [float(f) for f in floors if f])
        with self.lock:
            st = self._load()
            hwm = max(float(st.get("hwm") or 0.0), floor)
            est = max(float(st.get("est") or 0.0), floor)
            boot_id, up = boot or self._boot()
            same = st.get("boot") == boot_id and up >= float(st.get("up") or 0.0) and bool(st.get("anchored"))
            anchored = bool(st.get("anchored")) if st.get("boot") == boot_id else False
            ahead = False
            if same:
                # Real time since the last look, whatever the clock says; a clock
                # that agrees with it (give or take SLACK) is taken as it is.
                est += up - float(st.get("up") or 0.0)
                if abs(now - est) <= SLACK:
                    est = max(est, now)
                elif now > est:
                    ahead = True
            elif up >= SETTLE or not hwm:
                # After a boot, the clock has had time to be set: taken as it is,
                # though never behind the mark.
                est = max(est, hwm, now)
                anchored = True
            hwm = max(hwm, est)
            st.update({"hwm": hwm, "est": est, "boot": boot_id, "up": up, "anchored": anchored, "v": 1})
            self._save(st)
        behind = hwm - now
        return {
            "trusted": hwm, "now": now, "behind": behind, "ahead": ahead,
            "problem": "clock" if behind > TOLERANCE else None,
            "anchored": anchored,
        }

    def mark(self) -> float:
        return float(self._load().get("hwm") or 0.0)

    def reset(self, reset_id: str, reset_from: float, reset_to: float) -> Tuple[bool, str]:
        """Bring the mark back down to reset_to, once per reset.

        The clock code showed the mark at reset_from. While the clock is behind
        the mark, the mark moves on with real time, so by the time the reset
        comes it is past reset_from: it is taken for up to RESET_WINDOW after.
        A mark below reset_from (another reset since) refuses it.
        """
        with self.lock:
            st = self._load()
            done = list(st.get("resets") or [])
            if reset_id in done:
                return False, "This clock reset has been used already."
            hwm = float(st.get("hwm") or 0.0)
            since = hwm - reset_from
            if since < -2.0 or since > RESET_WINDOW:
                return False, ("This clock reset is for another state of this server's clock: ask for a new one "
                               f"(this server's mark is {_iso(hwm)}).")
            st.update({"hwm": reset_to, "est": reset_to, "anchored": False, "resets": (done + [reset_id])[-50:]})
            self._save(st)
            return True, f"The clock's mark is back at {_iso(reset_to)}."


def _state_dir() -> Path:
    explicit = os.environ.get("AYONIX_LICENCE_STATE", "").strip()
    if explicit:
        return Path(explicit)
    try:
        from .config import settings
        return Path(settings.db_path).expanduser().resolve().parent
    except Exception:  # pragma: no cover - settings unavailable
        return Path("/data")


_clock: Optional[Clock] = None


def clock() -> Clock:
    global _clock
    if _clock is None:
        _clock = Clock(_state_dir() / "licence-clock.json")
    return _clock


def clock_code(identity: Optional[Identity] = None, c: Optional[Clock] = None) -> str:
    """What the vendor needs to reset a clock that was set ahead: FRSC-..."""
    ident = identity or this_machine()
    body = json.dumps({"m": machine_code(machine_parts(ident), ident.platform), "h": (c or clock()).mark()},
                      separators=(",", ":")).encode("utf-8")
    return "FRSC-" + _b64url(body)


# ── keys ────────────────────────────────────────────────────────────────────
@dataclass
class Verdict:
    ok: bool
    problem: Optional[str] = None
    error: Optional[str] = None
    payload: Optional[dict] = None
    machine: Optional[Dict[str, object]] = None
    clock: Optional[Dict[str, object]] = None

    def as_dict(self) -> Dict[str, object]:
        c = self.clock or {}
        return {
            "ok": self.ok, "problem": self.problem, "error": self.error,
            "machine": self.machine,
            "clock": {"trusted": _iso(c["trusted"]) if c.get("trusted") else None,
                      "behind": round(float(c.get("behind") or 0.0)), "ahead": bool(c.get("ahead")),
                      "problem": c.get("problem")} if c else None,
            "payload": self.payload,
        }


def _signed(key: str) -> Tuple[Optional[dict], Optional[Verdict]]:
    compact = re.sub(r"\s+", "", str(key or ""))
    parts = compact.split(".")
    if len(parts) != 2 or len(compact) > 8192 or not all(re.fullmatch(r"[A-Za-z0-9_-]+", p) for p in parts):
        return None, Verdict(False, "malformed", "That is not a licence key: paste the whole key, two parts with a dot between them.")
    try:
        data, sig = _from_b64url(parts[0]), _from_b64url(parts[1])
    except (ValueError, TypeError):
        return None, Verdict(False, "malformed", "That is not a licence key: it has characters a key cannot have.")
    if len(sig) != 64 or not verify_signature(public_key(), data, sig):
        return None, Verdict(False, "signature", "This licence key was not issued by Ayonix: its signature does not check.")
    try:
        payload = json.loads(data.decode("utf-8"))
    except ValueError:
        return None, Verdict(False, "malformed", "This licence key's contents cannot be read.")
    if not isinstance(payload, dict) or payload.get("product") != PRODUCT:
        return None, Verdict(False, "product", "This licence is not for Ayonix FRS.", payload if isinstance(payload, dict) else None)
    return payload, None


def bound_parts(payload: dict) -> Optional[List[Tuple[str, str]]]:
    m = payload.get("machine")
    if not isinstance(m, dict) or not isinstance(m.get("parts"), list):
        return None
    return [(str(p[0]), str(p[1])) for p in m["parts"] if isinstance(p, (list, tuple)) and len(p) == 2]


def check_key(key: str, *, witness: Optional[float] = None, identity: Optional[Identity] = None,
              clk: Optional[Clock] = None, now: Optional[float] = None, strict: Optional[bool] = None) -> Verdict:
    """Whether this key lets the engine work on this machine, now."""
    strict = edition.STRICT if strict is None else strict
    payload, refused = _signed(key)
    if refused:
        return refused
    assert payload is not None
    if payload.get("type") not in (None, "licence"):
        return Verdict(False, "malformed", "That is a clock reset, not a licence: it goes in the same box, and is used once.", payload)
    bound = bound_parts(payload)
    if strict and (payload.get("v") != 2 or not bound):
        return Verdict(False, "strict", "This licence is not bound to a machine. This server takes only a licence made for "
                       "this machine: send the machine code from its License page to Ayonix.", payload)
    issued = parse_time(payload.get("issuedUtc"))
    tick = (clk or clock()).tick([issued, witness], now=now)
    if tick["problem"]:
        return Verdict(False, "clock", (
            f"The clock is set to {_iso(tick['now'])[:16].replace('T', ' ')} UTC, earlier than this server has already "
            f"run ({_iso(tick['trusted'])[:16].replace('T', ' ')} UTC). Set the correct date and time: the licence "
            "works again as soon as it is."), payload, None, tick)
    machine = None
    if bound:
        ident = identity or this_machine()
        need = (payload.get("machine") or {}).get("need", NEED)
        machine = match(bound, machine_parts(ident), need if isinstance(need, (int, float)) else NEED)
        if not machine["ok"]:
            return Verdict(False, "machine", (
                f"This licence is for another machine: {machine['score']} of its {machine['total']} points match this one "
                f"(it needs {machine['need']}). Send the machine code from this server's License page to Ayonix for a licence for it."),
                payload, machine, tick)
    expires = parse_time(payload.get("expiryUtc"))
    if expires is None:
        return Verdict(False, "malformed", "This licence has no expiry date.", payload, machine, tick)
    if expires <= max(tick["now"], tick["trusted"]):
        return Verdict(False, "expired", f"This licence expired on {_iso(expires)[:10]}: renew it to carry on.", payload, machine, tick)
    return Verdict(True, None, None, payload, machine, tick)


def apply_clock_reset(key: str, *, identity: Optional[Identity] = None, clk: Optional[Clock] = None) -> Tuple[bool, str]:
    payload, refused = _signed(key)
    if refused:
        return False, refused.error or "That is not a clock reset."
    assert payload is not None
    if payload.get("type") != "clock-reset":
        return False, "That is a licence, not a clock reset."
    bound = bound_parts(payload)
    if not bound or not match(bound, machine_parts(identity or this_machine()))["ok"]:
        return False, "This clock reset is for another machine."
    start, end = parse_time(payload.get("resetFrom")), parse_time(payload.get("resetTo"))
    if start is None or end is None or end >= start:
        return False, "This clock reset cannot be read."
    return (clk or clock()).reset(str(payload.get("licenseId") or ""), start, end)


# ── a cache, for the engine's own gate ──────────────────────────────────────
_verdicts: Dict[str, Tuple[float, Verdict]] = {}
_verdicts_lock = threading.Lock()
CACHE_SECONDS = 60.0


def cached_check(key: str, witness: Optional[float] = None) -> Verdict:
    digest = hashlib.sha256(key.encode("utf-8", "replace")).hexdigest()
    with _verdicts_lock:
        hit = _verdicts.get(digest)
        if hit and time.monotonic() - hit[0] < CACHE_SECONDS and witness is None:
            return hit[1]
    verdict = check_key(key, witness=witness)
    with _verdicts_lock:
        if len(_verdicts) > 256:
            _verdicts.clear()
        _verdicts[digest] = (time.monotonic(), verdict)
    return verdict


OPEN_PATHS = ("/health", "/api/health")


class LicenceMiddleware:
    """A customer build: nothing but the health check and the licence routes without a licence for this machine.

    The functions send the company's key with each request (X-Ayonix-Licence).
    """

    def __init__(self, app) -> None:
        self.app = app

    async def __call__(self, scope, receive, send) -> None:
        if not edition.STRICT or scope["type"] not in ("http", "websocket"):
            await self.app(scope, receive, send)
            return
        path = scope.get("path", "")
        if path in OPEN_PATHS or path.startswith("/licence/") or (scope["type"] == "http" and scope.get("method") == "OPTIONS"):
            await self.app(scope, receive, send)
            return
        key = None
        for name, value in scope.get("headers") or []:
            if name.lower() == b"x-ayonix-licence":
                key = value.decode("latin-1")
                break
        verdict = cached_check(key) if key else Verdict(False, "none", "No licence came with this request.")
        if verdict.ok:
            await self.app(scope, receive, send)
            return
        if scope["type"] == "websocket":
            await send({"type": "websocket.close", "code": 1008})
            return
        body = json.dumps({"detail": verdict.error, "licence": verdict.problem}).encode("utf-8")
        await send({"type": "http.response.start", "status": 402,
                    "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())]})
        await send({"type": "http.response.body", "body": body})
