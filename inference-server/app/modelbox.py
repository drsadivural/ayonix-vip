"""
One encrypted file for a face engine's model weights: ``models.AyonixMLW``.

The engines here load their networks from plain ``.onnx`` files on disk, which
anyone with the box can copy, read, feed to another toolchain, or swap for
their own. This packs them into one authenticated, encrypted container and
hands the plaintext straight to the network loader in memory, so the weights
are not written to disk in the clear.

What the container is
---------------------
    bytes  0..6    magic b"AYMLW1\\n"
    uint32 (BE)    length of the manifest
    bytes          manifest, UTF-8 JSON (see below)
    bytes 64       Ed25519 signature over (magic + length + manifest)
    bytes          the members' ciphertext, back to back, at the manifest's offsets

The manifest names each member (a model file), its role ("detector",
"recogniser", "yunet", ...), the plaintext SHA-256, its nonce and where its
ciphertext sits. It also carries the wrapped content key and how it is bound.

How it is protected
-------------------
  * Each member is encrypted with one random 256-bit content key, AES-256-GCM
    (x86, with AES-NI) or ChaCha20-Poly1305 (ARM boxes, where it is quicker),
    a fresh nonce each, and the member's name and role as associated data: a
    member cannot be moved, renamed or swapped without the tag failing.
  * The manifest is signed by the vendor's Ed25519 licence key and verified
    here with the public key already embedded for licences: the file cannot be
    tampered with, and no one can pack their own models under this name.
  * The content key is wrapped by a key-encryption key (KEK):
      - shared:  from the vendor root (build-injected, obfuscated) alone, so
        one file opens on every licensed install;
      - machine: from the vendor root salted by this machine's licence
        fingerprint, so the file opens only on the machine it was packed for.
        A copied file will not open elsewhere.

What this does and does not do
------------------------------
It stops the weights being read off disk, copied to another machine (machine
mode), tampered with, or loaded as-is by another program. It cannot make the
weights impossible to recover on a machine someone fully controls: to run, the
network must be decrypted into memory, and memory can be dumped. This raises
the bar a long way; it is not a mathematical guarantee, and no on-device
scheme is.

The vendor root and the signing key never ship. Customer builds inject the
root (``modelbox_root.ROOT_HEX``) and Cython-compile this module; the packer
(``packaging/pack-models.py``) holds the signing key on the vendor's machine.
"""
from __future__ import annotations

import base64
import contextlib
import hashlib
import json
import os
import struct
import tempfile
import time
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

MAGIC = b"AYMLW1\n"
VERSION = 1
# The container's extension and the usual file name.
SUFFIX = ".AyonixMLW"
DEFAULT_NAME = "models" + SUFFIX

# The content ciphers, by the manifest's name.
CIPHER_AESGCM = "AESGCM"
CIPHER_CHACHA = "CHACHA20POLY1305"

# HKDF salts/info: distinct per purpose so one KEK is never two things.
_SHARED_SALT = b"ayonix-mlw/shared/v1"
_MACHINE_INFO = b"ayonix-mlw/machine/v1"
_WRAP_AAD = b"ayonix-mlw/wrap/v1"

# A development-only vendor root: it opens only files packed with the same
# development root (never a customer's). Customer builds inject the real root.
_DEV_ROOT = hashlib.sha256(b"ayonix-mlw/dev-root/not-for-release").digest()

# The vendor's public key (raw Ed25519, base64url), the same one licences use.
# It is public and already embedded for licences; it lets a box with no licence
# module (the edge) check a container's signature. AYONIX_LICENSE_PUBLIC_KEY
# overrides it (for tests and self-hosted keys).
_LICENCE_PUBLIC_KEY = "UESYk3VkzCIYeKIdrelQv5jBU_YcjcbyanTdHX3fXmI"


class ModelBoxError(Exception):
    """The container is missing, not ours, tampered with, or locked elsewhere."""


# ── vendor root ─────────────────────────────────────────────────────────────

def _parse_root(text: str) -> bytes:
    text = text.strip()
    try:
        raw = bytes.fromhex(text) if len(text) in (64, 66) and all(c in "0123456789abcdefABCDEF" for c in text.strip("x")) else base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))
    except Exception as exc:  # noqa: BLE001
        raise ModelBoxError("the model root is not hex or base64url") from exc
    if len(raw) != 32:
        raise ModelBoxError("the model root must be 32 bytes")
    return raw


def vendor_root(explicit: Optional[bytes] = None) -> bytes:
    """The 32-byte vendor root: an explicit value, else AYONIX_MODEL_ROOT, else
    the build-injected one, else the development root."""
    if explicit is not None:
        if len(explicit) != 32:
            raise ModelBoxError("the model root must be 32 bytes")
        return explicit
    env = os.environ.get("AYONIX_MODEL_ROOT", "").strip()
    if env:
        return _parse_root(env)
    try:  # a sibling of this module, whatever the package is named
        from . import modelbox_root as _sib  # type: ignore

        if getattr(_sib, "ROOT_HEX", ""):
            return _parse_root(_sib.ROOT_HEX)
    except Exception:  # noqa: BLE001
        pass
    for mod in ("modelbox_root", "app.modelbox_root", "service.edge.modelbox_root"):
        try:
            injected = __import__(mod, fromlist=["ROOT_HEX"])
        except Exception:  # noqa: BLE001
            continue
        hexed = getattr(injected, "ROOT_HEX", "") or ""
        if hexed:
            return _parse_root(hexed)
    return _DEV_ROOT


# ── crypto helpers (cryptography is a hard dependency of the agent) ───────────

def _hkdf(ikm: bytes, salt: bytes, info: bytes, length: int = 32) -> bytes:
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF

    return HKDF(algorithm=hashes.SHA256(), length=length, salt=salt, info=info).derive(ikm)


def _aead(cipher: str, key: bytes):
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM, ChaCha20Poly1305

    if cipher == CIPHER_AESGCM:
        return AESGCM(key)
    if cipher == CIPHER_CHACHA:
        return ChaCha20Poly1305(key)
    raise ModelBoxError(f"unknown cipher {cipher!r}")


def default_cipher() -> str:
    """AES-GCM where the processor accelerates it (x86), ChaCha20 on ARM boxes."""
    machine = (os.uname().machine if hasattr(os, "uname") else "").lower()
    return CIPHER_CHACHA if machine.startswith(("arm", "aarch")) else CIPHER_AESGCM


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def _unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


# ── machine binding ───────────────────────────────────────────────────────────

class Machine:
    """How a machine identifies itself for machine-bound files: its licence
    machine-code now, and whether a stored machine's parts are still this one.

    The inference server builds this from ``licence.py``; the edge boxes, which
    have no licence module, use shared-mode files and never need it."""

    def __init__(self, code: str, matches: Optional[Callable[[Sequence[Sequence[str]]], bool]] = None):
        self.code = code
        self._matches = matches

    def matches(self, stored_parts: Sequence[Sequence[str]]) -> bool:
        return bool(self._matches(stored_parts)) if self._matches else False


def machine_from_licence() -> Optional[Machine]:
    """A Machine from the server's licence module, or None where there is none."""
    for mod in ("licence", "app.licence"):
        try:
            lic = __import__(mod, fromlist=["this_machine"])
        except Exception:  # noqa: BLE001
            continue
        try:
            ident = lic.this_machine()
            parts = lic.machine_parts(ident)
            code = lic.machine_code(parts, ident.platform)

            def matches(stored: Sequence[Sequence[str]], _lic=lic, _parts=parts) -> bool:
                return bool(_lic.match(stored, _parts).get("ok"))

            return Machine(code, matches)
        except Exception:  # noqa: BLE001
            return None
    return None


# ── reading a container ───────────────────────────────────────────────────────

class Box:
    """A container opened from bytes: its signed manifest and a way to get each
    member's plaintext. Nothing is decrypted until a member is asked for."""

    def __init__(self, manifest: Dict[str, Any], signature: bytes, body: bytes, signed: bytes):
        self.manifest = manifest
        self.signature = signature
        self._body = body
        self._signed = signed
        self.members: List[Dict[str, Any]] = list(manifest.get("members") or [])

    # -- construction --
    @classmethod
    def from_bytes(cls, blob: bytes) -> "Box":
        if blob[: len(MAGIC)] != MAGIC:
            raise ModelBoxError("not an Ayonix model file")
        off = len(MAGIC)
        (mlen,) = struct.unpack(">I", blob[off : off + 4])
        off += 4
        manifest_bytes = blob[off : off + mlen]
        if len(manifest_bytes) != mlen:
            raise ModelBoxError("the model file is truncated")
        signed = blob[: off + mlen]
        off += mlen
        signature = blob[off : off + 64]
        off += 64
        body = blob[off:]
        try:
            manifest = json.loads(manifest_bytes.decode("utf-8"))
        except Exception as exc:  # noqa: BLE001
            raise ModelBoxError("the model file's manifest is not readable") from exc
        if manifest.get("format") != "AyonixMLW" or int(manifest.get("version", 0)) != VERSION:
            raise ModelBoxError("this model file is a version this engine does not read")
        return cls(manifest, signature, body, signed)

    @classmethod
    def open(cls, path: str) -> "Box":
        with open(path, "rb") as f:
            return cls.from_bytes(f.read())

    # -- authenticity --
    def verify(self, public_key: bytes) -> None:
        """Raise unless the manifest carries the vendor's signature."""
        if not _verify_ed25519(public_key, self._signed, self.signature):
            raise ModelBoxError("the model file is not signed by Ayonix, or has been changed")

    @property
    def model_version(self) -> str:
        return str(self.manifest.get("model_version") or "")

    @property
    def binding(self) -> str:
        return str(self.manifest.get("binding") or "shared")

    def roles(self) -> Dict[str, str]:
        return {str(m["role"]): str(m["name"]) for m in self.members if m.get("role")}

    # -- the content key --
    def content_key(self, root: bytes, machine: Optional[Machine] = None) -> bytes:
        key_id = _unb64(self.manifest["key_id"])
        wrap = _unb64(self.manifest["wrap"])
        nonce, ct = wrap[:12], wrap[12:]
        for kek in self._keks(root, key_id, machine):
            try:
                return _aead(CIPHER_AESGCM, kek).decrypt(nonce, ct, _WRAP_AAD)
            except Exception:  # noqa: BLE001 - wrong KEK: try the next
                continue
        if self.binding == "machine":
            raise ModelBoxError("this model file is locked to another machine")
        raise ModelBoxError("this engine cannot unlock the model file (wrong build)")

    def _keks(self, root: bytes, key_id: bytes, machine: Optional[Machine]):
        if self.binding == "machine":
            # The live machine's code first (true binding); then the signed
            # code the file was packed for, but only if this really is that
            # machine (hardware may have drifted since it was packed).
            if machine is not None and machine.code:
                yield _hkdf(root, machine.code.encode("utf-8"), _MACHINE_INFO + key_id)
            stored = self.manifest.get("machine") or {}
            code = str(stored.get("code") or "")
            parts = stored.get("parts") or []
            if code and machine is not None and machine.matches(parts):
                yield _hkdf(root, code.encode("utf-8"), _MACHINE_INFO + key_id)
        else:
            yield _hkdf(root, _SHARED_SALT, key_id)

    # -- a member's plaintext --
    def member(self, role_or_name: str, content_key: bytes) -> bytes:
        m = next((x for x in self.members if x.get("role") == role_or_name or x.get("name") == role_or_name), None)
        if m is None:
            raise ModelBoxError(f"the model file has no {role_or_name!r}")
        start = int(m["offset"])
        ct = self._body[start : start + int(m["length"])]
        if len(ct) != int(m["length"]):
            raise ModelBoxError("the model file is truncated")
        cipher = str(self.manifest.get("cipher") or CIPHER_AESGCM)
        aad = b"%s|%s|%s" % (MAGIC, m["name"].encode("utf-8"), str(m.get("role") or "").encode("utf-8"))
        try:
            plain = _aead(cipher, content_key).decrypt(_unb64(m["nonce"]), ct, aad)
        except Exception as exc:  # noqa: BLE001
            raise ModelBoxError(f"{m['name']} did not decrypt (wrong key or changed file)") from exc
        if hashlib.sha256(plain).hexdigest() != m.get("sha256"):
            raise ModelBoxError(f"{m['name']} is not what the manifest says")
        return plain


def load(path: str, *, root: Optional[bytes] = None, public_key: Optional[bytes] = None,
         machine: Optional[Machine] = None, verify: bool = True) -> Dict[str, bytes]:
    """Every member of the container at ``path`` as role -> plaintext bytes,
    verified and decrypted in memory. ``public_key`` defaults to the licence
    public key when the licence module is importable."""
    box = Box.open(path)
    if verify:
        pub = public_key if public_key is not None else _licence_public_key()
        if pub is None:
            raise ModelBoxError("no public key to check the model file's signature")
        box.verify(pub)
    key = box.content_key(vendor_root(root), machine)
    return {str(m["role"] or m["name"]): box.member(m["name"], key) for m in box.members}


def _licence_public_key() -> Optional[bytes]:
    env = os.environ.get("AYONIX_LICENSE_PUBLIC_KEY", "").strip()
    if env:
        return _unb64(env)
    for mod in ("licence", "app.licence"):
        try:
            lic = __import__(mod, fromlist=["public_key"])
            return lic.public_key()
        except Exception:  # noqa: BLE001
            continue
    return _unb64(_LICENCE_PUBLIC_KEY)


def _verify_ed25519(public: bytes, message: bytes, signature: bytes) -> bool:
    try:
        from cryptography.exceptions import InvalidSignature
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
    except Exception:  # noqa: BLE001
        return False
    try:
        Ed25519PublicKey.from_public_bytes(public).verify(signature, message)
        return True
    except InvalidSignature:
        return False
    except Exception:  # noqa: BLE001
        return False


# ── handing plaintext to a network loader without touching disk ───────────────

def ort_session(model: bytes, providers: Optional[Sequence[str]] = None, sess_options: Any = None):
    """An onnxruntime session from model bytes (never a file)."""
    import onnxruntime as ort

    provs = list(providers) if providers else ["CPUExecutionProvider"]
    if sess_options is not None:
        return ort.InferenceSession(model, sess_options=sess_options, providers=provs)
    return ort.InferenceSession(model, providers=provs)


def cv_net(model: bytes):
    """An OpenCV DNN net from model bytes: from the buffer where this OpenCV
    takes one, else through a path that never reaches the disk."""
    import cv2

    try:
        return cv2.dnn.readNetFromONNX(bytearray(model))
    except Exception:  # noqa: BLE001 - older OpenCV: go through a no-disk path
        with model_path(model) as p:
            return cv2.dnn.readNetFromONNX(p)


class MemFile:
    """A filesystem path to some bytes for a loader that takes only a path (such
    as cv2.FaceDetectorYN). On Linux it is an anonymous in-memory file
    (/proc/self/fd/N) that never appears in the filesystem; elsewhere a 0600
    temp file. Use it as a context manager for a loader that reads the file at
    once, or keep it and ``close()`` it when the loader no longer needs the
    path. The plaintext is never left on disk after ``close()``."""

    def __init__(self, data: bytes):
        self._fd: Optional[int] = None
        self._tmp: Optional[str] = None
        if hasattr(os, "memfd_create"):
            self._fd = os.memfd_create("ayonix-mlw", getattr(os, "MFD_CLOEXEC", 0))
            with os.fdopen(os.dup(self._fd), "wb", closefd=True) as w:
                w.write(data)
            self.path = f"/proc/self/fd/{self._fd}"
        else:
            tmp = tempfile.NamedTemporaryFile(prefix="ayonix-mlw-", suffix=".onnx", delete=False)
            tmp.write(data)
            tmp.flush()
            tmp.close()
            with contextlib.suppress(OSError):
                os.chmod(tmp.name, 0o600)
            self.path = tmp.name
            self._tmp = tmp.name

    def close(self) -> None:
        if self._fd is not None:
            with contextlib.suppress(OSError):
                os.close(self._fd)
            self._fd = None
        if self._tmp is not None:
            with contextlib.suppress(OSError):
                os.unlink(self._tmp)
            self._tmp = None

    def __enter__(self) -> str:
        return self.path

    def __exit__(self, *exc: Any) -> None:
        self.close()

    def __del__(self) -> None:  # pragma: no cover - best effort
        self.close()


def model_path(model: bytes) -> MemFile:
    """A MemFile for ``model``; usable as a context manager or kept and closed."""
    return MemFile(model)


# ── packing (vendor side: needs the signing key and the vendor root) ──────────

def pack(members: Sequence[Tuple[str, str, bytes]], *, sign_seed: bytes, root: Optional[bytes] = None,
         model_version: str = "", cipher: Optional[str] = None, machine_code: Optional[str] = None,
         machine_parts: Optional[Sequence[Sequence[str]]] = None, created: Optional[float] = None) -> bytes:
    """Build a ``.AyonixMLW`` from ``(name, role, plaintext)`` members.

    ``sign_seed`` is the 32-byte Ed25519 private seed (the vendor's licence
    key). With ``machine_code`` the file is locked to that machine; otherwise
    it opens on any licensed install (shared)."""
    import secrets

    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

    root = vendor_root(root)
    cipher = cipher or default_cipher()
    content_key = secrets.token_bytes(32)
    key_id = secrets.token_bytes(8)

    blobs: List[bytes] = []
    descs: List[Dict[str, Any]] = []
    offset = 0
    aead = _aead(cipher, content_key)
    for name, role, plain in members:
        nonce = secrets.token_bytes(12)
        aad = b"%s|%s|%s" % (MAGIC, name.encode("utf-8"), (role or "").encode("utf-8"))
        ct = aead.encrypt(nonce, plain, aad)
        descs.append({"name": name, "role": role, "size": len(plain),
                      "sha256": hashlib.sha256(plain).hexdigest(),
                      "nonce": _b64(nonce), "offset": offset, "length": len(ct)})
        blobs.append(ct)
        offset += len(ct)

    if machine_code:
        binding = "machine"
        kek = _hkdf(root, machine_code.encode("utf-8"), _MACHINE_INFO + key_id)
    else:
        binding = "shared"
        kek = _hkdf(root, _SHARED_SALT, key_id)
    wrap_nonce = secrets.token_bytes(12)
    wrap = wrap_nonce + _aead(CIPHER_AESGCM, kek).encrypt(wrap_nonce, content_key, _WRAP_AAD)

    manifest: Dict[str, Any] = {
        "format": "AyonixMLW", "version": VERSION, "model_version": model_version,
        "created": _iso(created if created is not None else time.time()),
        "cipher": cipher, "binding": binding, "key_id": _b64(key_id), "wrap": _b64(wrap),
        "members": descs,
    }
    if binding == "machine":
        manifest["machine"] = {"code": machine_code, "parts": [list(p) for p in (machine_parts or [])]}

    manifest_bytes = json.dumps(manifest, separators=(",", ":"), sort_keys=True).encode("utf-8")
    head = MAGIC + struct.pack(">I", len(manifest_bytes)) + manifest_bytes
    signature = Ed25519PrivateKey.from_private_bytes(sign_seed).sign(head)
    return head + signature + b"".join(blobs)


def _iso(t: float) -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(t))
