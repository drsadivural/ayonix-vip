#!/usr/bin/env python3
"""
Pack a face engine's model files into one encrypted ``models.AyonixMLW``.

The vendor runs this on the machine that holds the signing key (the same key
that issues licences, ``~/.ayonix-license-keys.json``). It encrypts every
model, signs the manifest and writes one container the engines load in memory;
the plaintext ``.onnx`` files are never shipped.

Usage
-----
    # Encrypt a folder of .onnx into models.AyonixMLW beside them:
    python3 packaging/pack-models.py --in /path/to/models

    # Name the output and the engine's model version:
    python3 packaging/pack-models.py --in ./models --out ./models.AyonixMLW \\
        --model-version arcface-v1.0

    # Lock the file to one machine (its licence machine-code):
    python3 packaging/pack-models.py --in ./models --machine FRM-LINUX-...

    # One-time: make the 32-byte model root and store it in the keys file
    # (every build and every pack must use the same root):
    python3 packaging/pack-models.py --keygen-root

Well-known file names map to roles the engines ask for: yunet.onnx -> yunet,
det_10g.onnx -> detector, w600k_r50.onnx -> recogniser, 2d106det.onnx ->
landmark. Any other .onnx keeps its stem as its role.

The signing key and the model root never ship. ``--model-root`` (hex) or the
``AYONIX_MODEL_ROOT`` environment variable override the keys file; with none,
the development root is used (dev/test only — it will not open on a build that
has the real root injected).
"""
from __future__ import annotations

import argparse
import base64
import importlib.util
import json
import os
import secrets
import sys
from pathlib import Path
from typing import Dict, List, Optional, Tuple

ROLES = {"yunet.onnx": "yunet", "det_10g.onnx": "detector", "w600k_r50.onnx": "recogniser", "2d106det.onnx": "landmark"}
REPO = Path(__file__).resolve().parents[1]


def _load(path: Path, name: str):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


modelbox = _load(REPO / "gateway" / "service" / "edge" / "modelbox.py", "modelbox")
try:
    licence = _load(REPO / "inference-server" / "app" / "licence.py", "licence")
except Exception:  # noqa: BLE001
    licence = None


def _keys_file(arg: Optional[str]) -> Path:
    return Path(arg) if arg else Path.home() / ".ayonix-license-keys.json"


def _load_keys(path: Path) -> dict:
    if not path.is_file():
        sys.exit(f"No signing key at {path}. Issue a licence once to make it, or pass --keys.")
    try:
        return json.loads(path.read_text())
    except Exception as exc:  # noqa: BLE001
        sys.exit(f"{path} is not a key file: {exc}")


def _seed(keys: dict) -> bytes:
    # tweetnacl's 64-byte secret (seed + public), stored as a base64url or hex
    # string, or a list of byte values. The Ed25519 seed is its first 32 bytes.
    secret = keys.get("secretKey") or keys.get("secret_key")
    if not secret:
        sys.exit("the key file has no Ed25519 secret key")
    if isinstance(secret, str):
        s = secret.strip()
        try:
            raw = bytes.fromhex(s) if all(c in "0123456789abcdefABCDEF" for c in s) and len(s) % 2 == 0 else modelbox._unb64(s)
        except Exception as exc:  # noqa: BLE001
            sys.exit(f"the key file's secret key is not readable: {exc}")
    else:
        raw = bytes(secret)
    if len(raw) < 32:
        sys.exit("the key file's secret key is too short")
    return raw[:32]


def _root(args, keys: dict) -> bytes:
    if args.model_root:
        return modelbox._parse_root(args.model_root)
    env = os.environ.get("AYONIX_MODEL_ROOT", "").strip()
    if env:
        return modelbox._parse_root(env)
    hexed = keys.get("modelRoot") or ""
    if hexed:
        return bytes.fromhex(hexed)
    print("! no model root set: using the development root (dev/test only). Run --keygen-root once.", file=sys.stderr)
    return modelbox._DEV_ROOT


def _members(args) -> List[Tuple[str, str, bytes]]:
    out: List[Tuple[str, str, bytes]] = []
    seen: Dict[str, str] = {}
    paths: List[Path] = []
    if args.in_dir:
        d = Path(args.in_dir)
        if not d.is_dir():
            sys.exit(f"{d} is not a folder")
        paths += sorted(p for p in d.iterdir() if p.suffix.lower() == ".onnx")
    for spec in args.member or []:
        role, _, p = spec.partition("=")
        if not p:
            sys.exit(f"--member wants role=path, got {spec!r}")
        paths.append(Path(p))
        seen[Path(p).name] = role
    if not paths:
        sys.exit("no models to pack: give --in DIR or --member role=path")
    for p in paths:
        if not p.is_file():
            sys.exit(f"model not found: {p}")
        role = seen.get(p.name) or ROLES.get(p.name.lower()) or p.stem
        out.append((p.name, role, p.read_bytes()))
    return out


def keygen_root(keys_path: Path, keys: dict) -> None:
    if keys.get("modelRoot"):
        sys.exit(f"{keys_path} already has a model root; it opens the files already packed, so it is kept.")
    keys["modelRoot"] = secrets.token_bytes(32).hex()
    keys_path.write_text(json.dumps(keys, indent=2))
    try:
        os.chmod(keys_path, 0o600)
    except OSError:
        pass
    print(f"\u2713 model root stored in {keys_path} (back it up with the signing key).")
    print("  Build the customer package so it injects this root (build-package.sh reads --model-root or the keys file).")


def main() -> None:
    ap = argparse.ArgumentParser(description="Pack model files into one encrypted .AyonixMLW")
    ap.add_argument("--in", dest="in_dir", help="a folder of .onnx files")
    ap.add_argument("--member", action="append", help="role=path, repeatable")
    ap.add_argument("--out", help="output file (default: models.AyonixMLW beside --in)")
    ap.add_argument("--keys", help="the signing key file (default ~/.ayonix-license-keys.json)")
    ap.add_argument("--model-root", help="the 32-byte vendor root (hex/base64url); else the keys file or AYONIX_MODEL_ROOT")
    ap.add_argument("--model-version", default="", help="the engine's model version, recorded in the file")
    ap.add_argument("--cipher", choices=[modelbox.CIPHER_AESGCM, modelbox.CIPHER_CHACHA], help="content cipher (default by CPU)")
    ap.add_argument("--machine", help="lock the file to this licence machine-code")
    ap.add_argument("--keygen-root", action="store_true", help="make the model root in the keys file, once")
    args = ap.parse_args()

    keys_path = _keys_file(args.keys)
    keys = _load_keys(keys_path)
    if args.keygen_root:
        keygen_root(keys_path, keys)
        return

    members = _members(args)
    machine_parts = None
    if args.machine and licence is not None:
        try:
            _platform, parts = licence.parse_machine_code(args.machine)
            machine_parts = [list(p) for p in parts]
        except Exception:  # noqa: BLE001
            machine_parts = None

    blob = modelbox.pack(members, sign_seed=_seed(keys), root=_root(args, keys),
                         model_version=args.model_version, cipher=args.cipher,
                         machine_code=args.machine or None, machine_parts=machine_parts)

    out = Path(args.out) if args.out else (Path(args.in_dir) / modelbox.DEFAULT_NAME if args.in_dir else Path(modelbox.DEFAULT_NAME))
    out.write_bytes(blob)
    try:
        os.chmod(out, 0o644)
    except OSError:
        pass
    roles = ", ".join(f"{r}={n}" for n, r, _ in members)
    binding = f"machine ({args.machine})" if args.machine else "shared"
    print(f"\u2713 wrote {out} ({len(blob):,} bytes): {roles}; binding {binding}; "
          f"root {'dev' if _root(args, keys) == modelbox._DEV_ROOT else 'set'}")


if __name__ == "__main__":
    main()
