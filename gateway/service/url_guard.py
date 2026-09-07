"""Validation for camera URLs before they are handed to ffmpeg/ffprobe.

This is deliberately *not* a conventional SSRF filter. The whole purpose of the
gateway is to reach cameras on the operator's own LAN, so blocking private
address ranges — the usual advice — would break the product entirely. The
question is not "is this address internal" but "is this something a camera URL
could legitimately ever be".

Three things are never legitimate:

* **A non-RTSP scheme.** ffmpeg and ffprobe accept dozens of protocols. The
  sharpest edge is ``file:``: handing ``file:///etc/passwd`` to ffprobe reads a
  local file and returns what it finds. ``http:``, ``concat:`` and friends are
  similarly not camera URLs. Restricting the scheme closes that entire class.
* **Link-local addresses.** ``169.254.0.0/16`` holds the cloud instance
  metadata endpoint (``169.254.169.254``); ``fe80::/10`` is its IPv6
  counterpart. No camera is ever there.
* **Control characters.** Arguments reach ffmpeg through ``exec`` rather than a
  shell, so there is no injection, but a URL carrying newlines is malformed and
  worth rejecting outright.

Deployments that want a tighter boundary can set ``AYONIX_RTSP_ALLOWED_HOSTS``
to a comma-separated list of hosts and/or CIDR ranges; when set, a URL must
match one of them.

Known limit, stated plainly: hostnames are not resolved. A DNS name pointing at
a link-local address is not caught unless an allowlist is configured. Resolving
here would be security theatre — ffmpeg resolves the name again when it
connects, so any check would be trivially defeated by a DNS entry that changes
between the two lookups. The allowlist is the answer where certainty matters.
"""
from __future__ import annotations

import ipaddress
import os
from typing import Iterable, Optional
from urllib.parse import urlsplit

ALLOWED_SCHEMES = ("rtsp", "rtsps")

ALLOWLIST_ENV_VAR = "AYONIX_RTSP_ALLOWED_HOSTS"


class UnsafeUrlError(ValueError):
    """Raised when a URL must not be handed to ffmpeg."""


def _configured_allowlist() -> list[str]:
    raw = os.environ.get(ALLOWLIST_ENV_VAR, "")
    return [entry.strip() for entry in raw.split(",") if entry.strip()]


def _host_matches(host: str, entry: str) -> bool:
    """True when `host` is `entry`, or falls inside `entry` read as a CIDR."""
    if host.lower() == entry.lower():
        return True
    try:
        network = ipaddress.ip_network(entry, strict=False)
    except ValueError:
        return False
    try:
        return ipaddress.ip_address(host) in network
    except ValueError:
        # A hostname cannot be inside a CIDR without resolving it, and this
        # module deliberately does not resolve. See the module docstring.
        return False


def _reject_reserved_ip(host: str) -> None:
    """Reject IP literals no camera would ever legitimately live on."""
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return  # A hostname, not an IP literal.

    if address.is_link_local:
        raise UnsafeUrlError(
            f"Refusing link-local address {host}: this range holds the cloud "
            "instance metadata endpoint and never a camera."
        )
    if address.is_unspecified:
        raise UnsafeUrlError(f"Refusing unspecified address {host}.")
    if address.is_multicast:
        raise UnsafeUrlError(f"Refusing multicast address {host}.")


def validate_rtsp_url(url: Optional[str], *, allowlist: Optional[Iterable[str]] = None) -> str:
    """Return `url` unchanged if it is safe to hand to ffmpeg, else raise.

    `allowlist` overrides the environment, for tests and for callers that carry
    their own policy.
    """
    if not url or not isinstance(url, str):
        raise UnsafeUrlError("A camera URL is required.")

    candidate = url.strip()
    if not candidate:
        raise UnsafeUrlError("A camera URL is required.")

    if any(ch in candidate for ch in "\r\n\t\x00"):
        raise UnsafeUrlError("Camera URL contains control characters.")

    try:
        parts = urlsplit(candidate)
    except ValueError as exc:
        raise UnsafeUrlError(f"Camera URL is not parseable: {exc}") from exc

    scheme = parts.scheme.lower()
    if scheme not in ALLOWED_SCHEMES:
        raise UnsafeUrlError(
            f"Camera URL scheme {scheme or '(none)'!r} is not allowed; "
            f"expected one of {', '.join(ALLOWED_SCHEMES)}. "
            "ffmpeg accepts many other protocols — including file:, which would "
            "read local files — and none of them are camera streams."
        )

    try:
        host = parts.hostname
    except ValueError as exc:
        raise UnsafeUrlError(f"Camera URL has an invalid host: {exc}") from exc

    if not host:
        raise UnsafeUrlError("Camera URL has no host.")

    _reject_reserved_ip(host)

    entries = list(allowlist) if allowlist is not None else _configured_allowlist()
    if entries and not any(_host_matches(host, entry) for entry in entries):
        raise UnsafeUrlError(
            f"Host {host} is not in {ALLOWLIST_ENV_VAR}."
        )

    return candidate
