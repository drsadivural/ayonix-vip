"""
What a device sends when the console asks for diagnostics or the end of its
log: nothing secret, and never more than a bounded excerpt.
"""
from __future__ import annotations

import asyncio
import logging

from gateway.service import remote_support as rs


def test_passwords_tokens_and_keys_are_masked():
    assert rs.scrub("Opening rtsp://admin:S3cret!@192.168.1.64:554/Streaming/Channels/101") == \
        "Opening rtsp://***@192.168.1.64:554/Streaming/Channels/101"
    assert "hunter2" not in rs.scrub('login {"password": "hunter2"}')
    assert "abc.def.ghi-jkl" not in rs.scrub("Authorization: Bearer abc.def.ghi-jkl")
    assert rs.scrub("token=ZXhhbXBsZQ rest") == "token=*** rest"
    assert "0123456789abcdef0123456789abcdef" not in rs.scrub("gateway key 0123456789abcdef0123456789abcdef saved")


def test_ordinary_lines_are_left_alone():
    line = "2027-01-08 10:00:00 [INFO] Camera Gate: 25 fps, 3 faces"
    assert rs.scrub(line) == line


def test_the_tail_is_the_last_lines_within_the_limit(tmp_path):
    path = tmp_path / "agent.log"
    path.write_text("\n".join(f"line {i} rtsp://u:p@cam/{i}" for i in range(1000)) + "\n", encoding="utf-8")
    out = rs.tail(path, max_lines=50)
    assert len(out["lines"]) == 50
    assert out["lines"][-1] == "line 999 rtsp://***@cam/999"
    assert out["truncated"] is True
    small = rs.tail(path, max_lines=400, max_bytes=300)
    assert sum(len(x) + 1 for x in small["lines"]) <= 300
    assert small["lines"][-1].startswith("line 999")


def test_debug_lines_do_not_push_out_the_rest(tmp_path):
    path = tmp_path / "agent.log"
    noise = "2026-12-27 09:17:42,896 [httpcore.http11] DEBUG response_closed.complete\n" * 900
    path.write_text("2026-12-27 09:17:00,001 [agent] INFO DEBUG mode is off\n2026-12-27 09:17:01,001 [agent] WARNING no picture\n" + noise
                    + "2026-12-27T09:17:42.896 [PID 7] [Main Thread] [httpcore] DEBUG closed\n", encoding="utf-8")
    assert [x[-10:] for x in rs.tail(path)["lines"]] == ["ode is off", "no picture"]


def test_a_long_line_is_cut(tmp_path):
    path = tmp_path / "agent.log"
    path.write_text("word " * 1000 + "\n", encoding="utf-8")
    assert len(rs.tail(path)["lines"][0]) == rs.MAX_LINE_CHARS


def test_logs_come_from_the_file_the_process_writes(tmp_path):
    path = tmp_path / "service.log"
    handler = logging.FileHandler(path, encoding="utf-8")
    root = logging.getLogger()
    root.addHandler(handler)
    try:
        logging.getLogger("t").warning("stream failed for rtsp://admin:pw@10.0.0.9/1")
        handler.flush()
        assert path in rs.log_files()
        out = asyncio.run(rs.collect_logs({}))
    finally:
        root.removeHandler(handler)
        handler.close()
    assert "error" not in out
    assert any("rtsp://***@10.0.0.9/1" in line for line in out["lines"])
    assert not any("admin:pw" in line for line in out["lines"])


def test_no_log_file_is_said_plainly(monkeypatch):
    monkeypatch.setattr(rs, "log_files", lambda: [])
    out = asyncio.run(rs.collect_logs({}))
    assert "journalctl" in out["error"]


def test_diagnostics_describe_the_device_without_secrets(tmp_path):
    stats = {
        "cameras": {
            "a": {"state": "running", "fps": 5},
            "b": {"state": "error", "last_error": "401 from rtsp://admin:pw@10.0.0.9/1"},
        },
        "gallery": {"size": 12, "model_version": "r100"},
        "config_error": None,
    }
    out = rs.diagnostics(
        version="1.2.3", paired=True, server="https://user:pw@frs.example.test:8443/api", relay=True,
        system=lambda: {"cpu": {"percent": 12}}, stats=lambda: stats, data_dir=tmp_path,
    )
    assert out["agent"]["version"] == "1.2.3"
    assert out["server"] == {"paired": True, "address": "frs.example.test", "relay": True}
    assert out["cameras"]["total"] == 2 and out["cameras"]["running"] == 1
    assert out["cameras"]["failing"] == [{"id": "b", "state": "error", "error": "401 from rtsp://***@10.0.0.9/1"}]
    assert out["storage"]["free"] > 0
    assert "pw" not in str(out)


def test_a_reading_that_fails_is_reported_not_hidden():
    def broken():
        raise RuntimeError("sensor gone")

    out = rs.diagnostics(version="1", paired=False, server=None, relay=False, system=broken, edge_missing="numpy")
    assert out["system"] == {"error": "sensor gone"}
    assert out["face_processing"] == {"installed": False, "detail": "numpy"}
