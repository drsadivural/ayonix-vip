"""
The server's copy of the encrypted model container (app/modelbox.py): it packs
and opens again, refuses the wrong key, catches tampering, and OpenCV loads a
decrypted model. onnxruntime is not in the test image, so the onnxruntime load
is covered by the gateway's copy; here OpenCV stands in for "a loader takes the
decrypted bytes".
"""
from __future__ import annotations

import os

import pytest

from app import modelbox

ROOT = bytes(range(32))


@pytest.fixture
def signer(monkeypatch):
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

    sk = Ed25519PrivateKey.generate()
    seed = sk.private_bytes(serialization.Encoding.Raw, serialization.PrivateFormat.Raw, serialization.NoEncryption())
    pub = sk.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    monkeypatch.setenv("AYONIX_LICENSE_PUBLIC_KEY", modelbox._b64(pub))
    return seed, pub


def test_pack_and_open(signer, tmp_path, monkeypatch):
    seed, _ = signer
    det, rec = os.urandom(2048), os.urandom(4096)
    path = tmp_path / modelbox.DEFAULT_NAME
    path.write_bytes(modelbox.pack([("det_10g.onnx", "detector", det), ("w600k_r50.onnx", "recogniser", rec)],
                                   sign_seed=seed, root=ROOT, model_version="arcface-v1.0"))
    monkeypatch.setenv("AYONIX_MODEL_ROOT", ROOT.hex())
    out = modelbox.load(str(path))
    assert out["detector"] == det and out["recogniser"] == rec


def test_wrong_root_and_tamper(signer):
    seed, pub = signer
    blob = modelbox.pack([("w600k_r50.onnx", "recogniser", os.urandom(2048))], sign_seed=seed, root=ROOT)
    with pytest.raises(modelbox.ModelBoxError):
        modelbox.Box.from_bytes(blob).content_key(os.urandom(32))
    bad = bytearray(blob)
    i = bad.index(b'"sha256":"') + 10
    bad[i] = ord("0") if bad[i] != ord("0") else ord("1")
    with pytest.raises(modelbox.ModelBoxError):
        modelbox.Box.from_bytes(bytes(bad)).verify(pub)


def test_opencv_loads_a_decrypted_model(signer):
    cv2 = pytest.importorskip("cv2")
    onnx = pytest.importorskip("onnx")
    from onnx import TensorProto, helper

    x = helper.make_tensor_value_info("X", TensorProto.FLOAT, [1, 3])
    y = helper.make_tensor_value_info("Y", TensorProto.FLOAT, [1, 3])
    m = helper.make_model(helper.make_graph([helper.make_node("Sigmoid", ["X"], ["Y"])], "g", [x], [y]),
                          opset_imports=[helper.make_opsetid("", 13)])
    m.ir_version = 10
    seed, _ = signer
    box = modelbox.Box.from_bytes(modelbox.pack([("w.onnx", "recogniser", m.SerializeToString())], sign_seed=seed, root=ROOT))
    net = modelbox.cv_net(box.member("recogniser", box.content_key(ROOT)))
    assert net is not None
