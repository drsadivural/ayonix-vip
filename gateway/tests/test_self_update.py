"""The agent's own update (service/self_update.py): the request it leaves for
the root helper, and what it reports while the helper works."""
from __future__ import annotations

import json
import os
from datetime import datetime, timezone

import pytest

from gateway.service import self_update as su


@pytest.fixture
def paths(tmp_path, monkeypatch):
    state = tmp_path / "state"
    status_dir = tmp_path / "update"
    state.mkdir()
    status_dir.mkdir()
    req = state / "update-request"
    st = status_dir / "status.json"
    monkeypatch.setenv("AYONIX_UPDATE_REQUEST", str(req))
    monkeypatch.setenv("AYONIX_UPDATE_STATUS", str(st))
    monkeypatch.setattr(su.sys, "platform", "linux")
    monkeypatch.setattr(su, "_local", None)
    clock = {"now": 1_800_000_000.0}
    monkeypatch.setattr(su, "_clock", lambda: clock["now"])
    return {"request": req, "status": st, "clock": clock}


def iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, tz=timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def helper_writes(paths, state, at, detail="", version=""):
    paths["status"].write_text(json.dumps({"state": state, "detail": detail, "version": version, "at": iso(at)}))


def test_without_the_helper_it_cannot_update_itself(monkeypatch):
    monkeypatch.delenv("AYONIX_UPDATE_REQUEST", raising=False)
    monkeypatch.delenv("AYONIX_UPDATE_STATUS", raising=False)
    assert su.supported() is False
    assert su.status() is None
    out = su.request({})
    assert "cannot update itself" in out["error"]


def test_only_linux_has_the_helper(paths, monkeypatch):
    monkeypatch.setattr(su.sys, "platform", "darwin")
    assert su.supported() is False
    assert "error" in su.request({})
    assert not paths["request"].exists()


def test_a_request_is_left_for_the_helper(paths):
    out = su.request({"version": "1.0.97"})
    assert out["state"] == "requested"
    assert paths["request"].exists()
    note = json.loads(paths["request"].read_text())
    assert note["version"] == "1.0.97"
    os.utime(paths["request"], (paths["clock"]["now"], paths["clock"]["now"]))
    assert su.status() == {"state": "requested", "at": iso(paths["clock"]["now"])}


def test_a_second_click_joins_the_first(paths):
    su.request({})
    os.utime(paths["request"], (paths["clock"]["now"], paths["clock"]["now"]))
    paths["request"].write_text("first\n")
    os.utime(paths["request"], (paths["clock"]["now"], paths["clock"]["now"]))
    out = su.request({})
    assert out["state"] == "requested"
    assert paths["request"].read_text() == "first\n"


def test_the_helper_report_replaces_the_request(paths):
    t = paths["clock"]["now"]
    su.request({})
    os.utime(paths["request"], (t, t))
    # The helper takes the request up: removes it and says it is running.
    paths["request"].unlink()
    helper_writes(paths, "running", t + 1, "Installing the new agent")
    paths["clock"]["now"] = t + 5
    assert su.status() == {"state": "running", "detail": "Installing the new agent", "at": iso(t + 1)}
    # A click meanwhile does not ask again.
    assert su.request({})["state"] == "running"
    assert not paths["request"].exists()
    helper_writes(paths, "done", t + 90, "Updated", "1.0.97")
    assert su.status() == {"state": "done", "detail": "Updated", "version": "1.0.97", "at": iso(t + 90)}


def test_an_older_report_does_not_hide_a_new_request(paths):
    t = paths["clock"]["now"]
    helper_writes(paths, "done", t - 3600, "Updated", "1.0.96")
    su.request({})
    os.utime(paths["request"], (t, t))
    assert su.status()["state"] == "requested"


def test_a_request_nobody_takes_up_fails_and_is_cleared(paths):
    t = paths["clock"]["now"]
    helper_writes(paths, "done", t - 7200, "Updated", "1.0.96")
    su.request({})
    os.utime(paths["request"], (t, t))
    paths["clock"]["now"] = t + su.STALL_SEC + 1
    out = su.status()
    assert out["state"] == "failed"
    assert "did not start" in out["detail"]
    assert not paths["request"].exists()
    # Still said with the next heartbeat, not replaced by the old report.
    assert su.status()["state"] == "failed"
    # A new request starts over.
    assert su.request({})["state"] == "requested"
    os.utime(paths["request"], (paths["clock"]["now"], paths["clock"]["now"]))
    assert su.status()["state"] == "requested"


def test_a_run_that_never_ends_is_reported_as_stopped(paths):
    t = paths["clock"]["now"]
    helper_writes(paths, "running", t, "Installing the new agent")
    paths["clock"]["now"] = t + su.RUN_LIMIT_SEC + 1
    out = su.status()
    assert out["state"] == "failed"
    assert "stopped before it finished" in out["detail"]
    # And the console may ask again.
    assert su.request({})["state"] == "requested"


@pytest.mark.parametrize("content", ["not json", "[]", '{"state": "exploded", "at": "2027-01-01T00:00:00Z"}', '{"state": "done"}'])
def test_a_report_it_cannot_read_is_ignored(paths, content):
    paths["status"].write_text(content)
    assert su.status() is None


def test_the_report_is_trimmed(paths):
    t = paths["clock"]["now"]
    helper_writes(paths, "failed", t, "x" * 1000, "v" * 100)
    out = su.status()
    assert len(out["detail"]) == 300
    assert len(out["version"]) == 40
