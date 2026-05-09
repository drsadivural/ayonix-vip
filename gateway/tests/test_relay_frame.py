"""Verify the gateway's frame envelope is byte-identical to the Cloudflare
Worker's `encodeFrame()` (see cloudflare/relay-edge/src/frame.ts and the
matching golden test in cloudflare/relay-edge/test/frame.test.ts)."""
from __future__ import annotations

import struct

from gateway.service.relay.ingest_ws import _frame_envelope


def _decode(buf: bytes):
    ts_ms, seq, fps, codec_len = struct.unpack_from("<IIHH", buf, 0)
    codec = buf[12 : 12 + codec_len].decode()
    payload = buf[12 + codec_len :]
    return ts_ms, seq, fps, codec, payload


def test_envelope_round_trip():
    jpeg = b"\xff\xd8\xff\xe0\x00\x10JFIF"
    buf = _frame_envelope(jpeg, seq=42, fps=15, codec="mjpeg")
    ts_ms, seq, fps, codec, payload = _decode(buf)
    assert seq == 42
    assert fps == 15
    assert codec == "mjpeg"
    assert payload == jpeg
    assert ts_ms > 0  # set from time.time()


def test_golden_layout_matches_worker():
    # Same fixture as cloudflare/relay-edge/test/frame.test.ts
    # We can't pin ts_ms (time-based) — patch it out with monkeypatch.
    import gateway.service.relay.ingest_ws as ingest

    # Recompute manually with deterministic ts_ms to compare against the JS
    # golden expected sequence.
    codec = b"mjpeg"
    jpeg = bytes([0x01, 0x02, 0x03, 0x04])
    manual = struct.pack("<IIHH", 0x01020304, 0x05060708, 0x0A0B, len(codec)) + codec + jpeg
    expected = bytes([
        0x04, 0x03, 0x02, 0x01,
        0x08, 0x07, 0x06, 0x05,
        0x0B, 0x0A,
        0x05, 0x00,
        0x6D, 0x6A, 0x70, 0x65, 0x67,
        0x01, 0x02, 0x03, 0x04,
    ])
    assert manual == expected
    # And the live encoder produces the same shape (header layout identical,
    # only ts_ms differs).
    live = ingest._frame_envelope(jpeg, seq=0x05060708, fps=0x0A0B, codec="mjpeg")
    assert live[4:] == expected[4:]
    assert len(live) == len(expected)