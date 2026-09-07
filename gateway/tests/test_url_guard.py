"""Tests for camera URL validation (audit F4).

F1 put the RTSP probe endpoints behind an API key, which removed the
*unauthenticated* SSRF. What remained is that an authenticated caller could
still point `rtspUrl` anywhere, and ffmpeg/ffprobe accept far more than RTSP.

The rules under test are deliberately narrow. Cameras live on the operator's
LAN, so refusing private address ranges — the usual SSRF advice — would break
the product. These assert the things that are never a camera URL.
"""
from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
SERVICE_DIR = ROOT / "gateway" / "service"


def _load(name: str, filename: str):
    """Import a service module under its real package name, bypassing stubs."""
    qualified = f"gateway.service.{name}"
    if qualified in sys.modules:
        return sys.modules[qualified]
    spec = importlib.util.spec_from_file_location(qualified, SERVICE_DIR / filename)
    module = importlib.util.module_from_spec(spec)
    module.__package__ = "gateway.service"
    sys.modules[qualified] = module
    spec.loader.exec_module(module)
    return module


url_guard = _load("url_guard", "url_guard.py")
validate_rtsp_url = url_guard.validate_rtsp_url
UnsafeUrlError = url_guard.UnsafeUrlError


# ── What must keep working ────────────────────────────────────
# Cameras are on the LAN. If any of these break, the product breaks.


@pytest.mark.parametrize(
    "url",
    [
        "rtsp://192.168.1.50:554/Streaming/Channels/101",
        "rtsp://10.0.0.5/live",
        "rtsp://172.16.4.9:8554/cam",
        "rtsp://admin:hunter2@192.168.1.50:554/stream1",  # credentials in URL
        "rtsps://192.168.1.50:322/secure",
        "rtsp://camera-lobby.local/stream",              # hostname
        "rtsp://camera-lobby.local:554/stream?channel=2",
        "RTSP://192.168.1.50/UPPERCASE-SCHEME",
        "rtsp://[fd00::1]:554/ipv6-ula",                 # IPv6 literal
        "rtsp://127.0.0.1:8554/loopback",                # local test stream
    ],
)
def test_legitimate_camera_urls_are_accepted(url):
    assert validate_rtsp_url(url) == url.strip()


def test_private_ranges_are_not_blocked():
    # The point of the gateway is to reach these. A conventional SSRF filter
    # would reject them and break every deployment.
    for url in ("rtsp://192.168.0.1/a", "rtsp://10.1.2.3/b", "rtsp://172.20.0.4/c"):
        assert validate_rtsp_url(url)


# ── Scheme: the sharpest edge ─────────────────────────────────


@pytest.mark.parametrize(
    "url",
    [
        "file:///etc/passwd",
        "file:///C:/Windows/win.ini",
        "http://internal-admin/api/keys",
        "https://169.254.169.254/latest/meta-data/",
        "ftp://host/file",
        "concat:/etc/passwd|/etc/shadow",
        "data:text/plain;base64,SGVsbG8=",
        "/etc/passwd",          # no scheme at all
        "srt://host:1234",
        "udp://239.0.0.1:1234",
    ],
)
def test_non_rtsp_schemes_are_rejected(url):
    # ffprobe would happily open several of these and return what it found.
    with pytest.raises(UnsafeUrlError, match="scheme"):
        validate_rtsp_url(url)


def test_file_scheme_rejection_names_the_risk():
    with pytest.raises(UnsafeUrlError, match="file:"):
        validate_rtsp_url("file:///etc/passwd")


# ── Link-local: cloud instance metadata ───────────────────────


@pytest.mark.parametrize(
    "url",
    [
        "rtsp://169.254.169.254/latest/meta-data/",
        "rtsp://169.254.1.1:554/stream",
        "rtsp://[fe80::1]:554/stream",
    ],
)
def test_link_local_addresses_are_rejected(url):
    with pytest.raises(UnsafeUrlError, match="link-local"):
        validate_rtsp_url(url)


def test_unspecified_and_multicast_addresses_are_rejected():
    with pytest.raises(UnsafeUrlError, match="unspecified"):
        validate_rtsp_url("rtsp://0.0.0.0/stream")
    with pytest.raises(UnsafeUrlError, match="multicast"):
        validate_rtsp_url("rtsp://224.0.0.1/stream")


# ── Malformed input ───────────────────────────────────────────


@pytest.mark.parametrize("url", [None, "", "   "])
def test_empty_urls_are_rejected(url):
    with pytest.raises(UnsafeUrlError, match="required"):
        validate_rtsp_url(url)


@pytest.mark.parametrize(
    "url",
    [
        "rtsp://host/stream\nX-Injected: 1",
        "rtsp://host/stream\r\nmore",
        "rtsp://host/stream\x00",
        "rtsp://host/a\tb",
    ],
)
def test_control_characters_are_rejected(url):
    with pytest.raises(UnsafeUrlError, match="control characters"):
        validate_rtsp_url(url)


def test_scheme_without_a_host_is_rejected():
    with pytest.raises(UnsafeUrlError, match="no host"):
        validate_rtsp_url("rtsp:///stream")


# ── Optional allowlist, for deployments that want certainty ───


def test_allowlist_accepts_an_exact_host():
    assert validate_rtsp_url("rtsp://192.168.1.50/s", allowlist=["192.168.1.50"])


def test_allowlist_accepts_a_host_inside_a_cidr():
    assert validate_rtsp_url("rtsp://192.168.1.50/s", allowlist=["192.168.1.0/24"])


def test_allowlist_rejects_a_host_outside_it():
    with pytest.raises(UnsafeUrlError, match="not in"):
        validate_rtsp_url("rtsp://10.9.9.9/s", allowlist=["192.168.1.0/24"])


def test_allowlist_accepts_a_named_host():
    assert validate_rtsp_url("rtsp://cam.local/s", allowlist=["cam.local"])


def test_empty_allowlist_means_no_host_restriction():
    # An unset env var must not lock the operator out of their own cameras.
    assert validate_rtsp_url("rtsp://192.168.1.50/s", allowlist=[])


def test_allowlist_is_read_from_the_environment(monkeypatch):
    monkeypatch.setenv(url_guard.ALLOWLIST_ENV_VAR, "192.168.1.0/24, cam.local")
    assert validate_rtsp_url("rtsp://192.168.1.7/s")
    assert validate_rtsp_url("rtsp://cam.local/s")
    with pytest.raises(UnsafeUrlError, match="not in"):
        validate_rtsp_url("rtsp://8.8.8.8/s")


def test_documented_limit_hostnames_are_not_resolved():
    """A DNS name pointing at link-local is NOT caught without an allowlist.

    Asserted so the limitation is explicit rather than an accidental gap:
    ffmpeg resolves the name again when it connects, so validating a resolved
    address here would be defeated by any DNS entry that changes in between.
    """
    assert validate_rtsp_url("rtsp://metadata.example.com/latest")
    with pytest.raises(UnsafeUrlError, match="not in"):
        validate_rtsp_url("rtsp://metadata.example.com/latest", allowlist=["192.168.1.0/24"])
