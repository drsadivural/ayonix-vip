"""
The encrypted model container (service/edge/modelbox.py): what it packs opens
again only with the right key, is bound to its machine where asked, and cannot
be tampered with; and the engines load their networks from it in memory.

The crypto tests use random bytes as stand-in "models" — the container does not
care what the members are. The load tests need onnxruntime / OpenCV and a real
little ONNX, so they are skipped where those are not installed.
"""
from __future__ import annotations

import os
from pathlib import Path

import pytest

from gateway.service.edge import modelbox

REPO = Path(__file__).resolve().parents[2]


# ── a throwaway signing key, and the public key the loader checks against ─────

@pytest.fixture
def signer(monkeypatch):
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

    sk = Ed25519PrivateKey.generate()
    seed = sk.private_bytes(serialization.Encoding.Raw, serialization.PrivateFormat.Raw, serialization.NoEncryption())
    pub = sk.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    monkeypatch.setenv("AYONIX_LICENSE_PUBLIC_KEY", modelbox._b64(pub))
    return seed, pub


ROOT = bytes(range(32))


def _members():
    return [("det_10g.onnx", "detector", os.urandom(4096)),
            ("w600k_r50.onnx", "recogniser", os.urandom(8192))]


# ── packing and opening ───────────────────────────────────────────────────────

def test_a_shared_file_opens_with_the_root_and_hides_the_models(signer):
    seed, pub = signer
    members = _members()
    blob = modelbox.pack(members, sign_seed=seed, root=ROOT, model_version="arcface-v1.0")
    # The weights themselves are not in the file (they are encrypted); the
    # signed manifest still lists each member's name and role, which is not
    # secret and is needed to load.
    assert members[0][2] not in blob and members[1][2] not in blob

    box = modelbox.Box.from_bytes(blob)
    box.verify(pub)
    assert box.binding == "shared" and box.model_version == "arcface-v1.0"
    assert box.roles() == {"detector": "det_10g.onnx", "recogniser": "w600k_r50.onnx"}
    key = box.content_key(ROOT)
    assert box.member("detector", key) == members[0][2]
    assert box.member("recogniser", key) == members[1][2]


def test_load_verifies_and_returns_every_member(signer, tmp_path, monkeypatch):
    seed, _ = signer
    members = _members()
    path = tmp_path / modelbox.DEFAULT_NAME
    path.write_bytes(modelbox.pack(members, sign_seed=seed, root=ROOT))
    monkeypatch.setenv("AYONIX_MODEL_ROOT", ROOT.hex())
    out = modelbox.load(str(path))
    assert out["detector"] == members[0][2] and out["recogniser"] == members[1][2]


def test_a_file_the_wrong_root_cannot_open(signer):
    seed, _ = signer
    blob = modelbox.pack(_members(), sign_seed=seed, root=ROOT)
    with pytest.raises(modelbox.ModelBoxError):
        modelbox.Box.from_bytes(blob).content_key(os.urandom(32))


def test_a_changed_manifest_fails_the_signature(signer):
    seed, pub = signer
    blob = bytearray(modelbox.pack(_members(), sign_seed=seed, root=ROOT))
    i = blob.index(b'"sha256":"') + 10
    blob[i] = ord("0") if blob[i] != ord("0") else ord("1")
    with pytest.raises(modelbox.ModelBoxError):
        modelbox.Box.from_bytes(bytes(blob)).verify(pub)


def test_a_changed_member_fails_to_decrypt(signer):
    seed, pub = signer
    members = _members()
    blob = bytearray(modelbox.pack(members, sign_seed=seed, root=ROOT))
    box = modelbox.Box.from_bytes(bytes(blob))
    box.verify(pub)  # the manifest is untouched, so the signature still holds
    det = next(m for m in box.members if m["role"] == "detector")
    import struct
    mlen = struct.unpack(">I", bytes(blob[7:11]))[0]
    body = 7 + 4 + mlen + 64
    blob[body + det["offset"] + 1] ^= 1
    with pytest.raises(modelbox.ModelBoxError):
        modelbox.Box.from_bytes(bytes(blob)).member("detector", box.content_key(ROOT))


def test_not_an_ayonix_file():
    with pytest.raises(modelbox.ModelBoxError):
        modelbox.Box.from_bytes(b"PK\x03\x04 not ours")


# ── machine binding ───────────────────────────────────────────────────────────

def test_a_machine_file_opens_here_and_nowhere_else(signer):
    seed, _ = signer
    code = "FRM-LINUX-abc123"
    parts = [["uuid", "aaaa"], ["disk", "bbbb"], ["mac", "cccc"]]
    members = _members()
    blob = modelbox.pack(members, sign_seed=seed, root=ROOT, machine_code=code, machine_parts=parts)
    box = modelbox.Box.from_bytes(blob)
    assert box.binding == "machine"
    # This machine (its live code is the one it was packed for): opens.
    here = modelbox.Machine(code, matches=lambda stored: True)
    assert box.member("recogniser", box.content_key(ROOT, here)) == members[1][2]
    # Another machine (different code, parts do not match): refused.
    other = modelbox.Machine("FRM-LINUX-other", matches=lambda stored: False)
    with pytest.raises(modelbox.ModelBoxError, match="locked to another machine"):
        box.content_key(ROOT, other)
    # No identity at all (an edge box with no licence module): refused.
    with pytest.raises(modelbox.ModelBoxError):
        box.content_key(ROOT, None)


def test_a_machine_file_still_opens_after_hardware_drifts(signer):
    seed, _ = signer
    code = "FRM-LINUX-abc123"
    parts = [["uuid", "aaaa"], ["disk", "bbbb"], ["mac", "cccc"]]
    blob = modelbox.pack(_members(), sign_seed=seed, root=ROOT, machine_code=code, machine_parts=parts)
    box = modelbox.Box.from_bytes(blob)
    # The live code changed (a disk swap), but it is still this machine: the
    # signed code is used as a fallback and the file opens.
    drifted = modelbox.Machine("FRM-LINUX-drifted", matches=lambda stored: stored == parts)
    assert box.member("detector", box.content_key(ROOT, drifted)) is not None


# ── no plaintext on disk ──────────────────────────────────────────────────────

def test_memfile_gives_a_path_without_leaving_the_bytes_on_disk():
    data = os.urandom(1024)
    mem = modelbox.MemFile(data)
    try:
        assert os.path.exists(mem.path)
        with open(mem.path, "rb") as f:
            assert f.read() == data
        # On Linux it is an anonymous in-memory file, not a real filesystem path.
        if hasattr(os, "memfd_create"):
            assert mem.path.startswith("/proc/self/fd/")
    finally:
        mem.close()
    if hasattr(os, "memfd_create"):
        assert not os.path.exists(mem.path)


def test_default_cipher_is_chacha_on_arm(monkeypatch):
    monkeypatch.setattr(modelbox.os, "uname", lambda: type("u", (), {"machine": "aarch64"})())
    assert modelbox.default_cipher() == modelbox.CIPHER_CHACHA
    monkeypatch.setattr(modelbox.os, "uname", lambda: type("u", (), {"machine": "x86_64"})())
    assert modelbox.default_cipher() == modelbox.CIPHER_AESGCM


# ── the two copies of the module are the same ─────────────────────────────────

def test_the_edge_and_server_copies_are_identical():
    edge = (REPO / "gateway" / "service" / "edge" / "modelbox.py").read_bytes()
    server = (REPO / "inference-server" / "app" / "modelbox.py").read_bytes()
    assert edge == server, "gateway and inference-server modelbox.py have drifted apart"
    edge_root = (REPO / "gateway" / "service" / "edge" / "modelbox_root.py").read_bytes()
    server_root = (REPO / "inference-server" / "app" / "modelbox_root.py").read_bytes()
    assert edge_root == server_root


# ── loading real networks from the container (needs onnxruntime / OpenCV) ─────

def _tiny_onnx(op: str) -> bytes:
    onnx = pytest.importorskip("onnx")
    from onnx import TensorProto, helper

    x = helper.make_tensor_value_info("X", TensorProto.FLOAT, [1, 3])
    y = helper.make_tensor_value_info("Y", TensorProto.FLOAT, [1, 3])
    m = helper.make_model(helper.make_graph([helper.make_node(op, ["X"], ["Y"])], "g", [x], [y]),
                          opset_imports=[helper.make_opsetid("", 13)])
    m.ir_version = 10
    return m.SerializeToString()


def test_onnxruntime_loads_a_decrypted_model(signer, tmp_path, monkeypatch):
    pytest.importorskip("onnxruntime")
    seed, _ = signer
    det = _tiny_onnx("Relu")
    path = tmp_path / modelbox.DEFAULT_NAME
    path.write_bytes(modelbox.pack([("det_10g.onnx", "detector", det)], sign_seed=seed, root=ROOT))
    monkeypatch.setenv("AYONIX_MODEL_ROOT", ROOT.hex())
    members = modelbox.load(str(path))
    import numpy as np

    sess = modelbox.ort_session(members["detector"])
    out = sess.run(None, {"X": np.array([[-1, 2, -3]], np.float32)})[0]
    assert out.tolist() == [[0.0, 2.0, 0.0]]


def test_opencv_loads_a_decrypted_model(signer):
    pytest.importorskip("cv2")
    seed, _ = signer
    rec = _tiny_onnx("Sigmoid")
    box = modelbox.Box.from_bytes(modelbox.pack([("w.onnx", "recogniser", rec)], sign_seed=seed, root=ROOT))
    net = modelbox.cv_net(box.member("recogniser", box.content_key(ROOT)))
    assert net is not None
