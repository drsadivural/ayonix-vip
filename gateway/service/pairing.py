"""
Pairing: exchange a one-time code from the FRS console for gateway credentials.

An admin creates the code in frs.ayonix.com (Settings → Gateways → Generate
Pairing Code); it works once and expires after 10 minutes. The gateway sends
it to the cloud API's `POST /gateways/pair` and gets back its gateway id and
token.

Shared by the local API (`POST /pair`, used by the gateway web console and the
tray) and the command line (`pair`, used by the Windows setup wizard and the
Linux installer), so both send the same request and fail the same way.
"""

import platform
import re
from typing import Any, Dict, Optional
from urllib.parse import urlparse

import httpx

from .config import VERSION, server_relay_url

# The console's codes are 8 characters from an unambiguous alphabet. Accept a
# little more than that so a server-side change of length does not strand
# installed gateways; the server is the authority on validity.
_CODE_RE = re.compile(r"^[A-Z0-9]{4,32}$")
# The long key of the console's add-device command (AYX_KEY): "ayx_" and 43 characters.
_KEY_RE = re.compile(r"^ayx_[A-Za-z0-9_-]{32,64}$")
_LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1"}


class PairingError(Exception):
    """Pairing did not happen. `exit_code` is what the command line returns."""

    exit_code = 1
    kind = "failed"


class PairingRejected(PairingError):
    """The server refused the code: mistyped, already used, or expired."""

    exit_code = 2
    kind = "rejected"


class PairingUnreachable(PairingError):
    """The cloud API could not be reached at all."""

    exit_code = 3
    kind = "unreachable"


def normalize_code(code: str) -> str:
    """Codes are read off a screen: tolerate case, spaces and dashes."""
    return re.sub(r"[\s-]+", "", code or "").upper()


def default_gateway_name() -> str:
    return f"Gateway-{platform.node()[:20]}"


def check_api_base(api_base: str) -> str:
    """The credentials come back over this URL, so it must be HTTPS.

    Plain HTTP is allowed to a loopback address only (local testing).
    """
    api_base = (api_base or "").strip().rstrip("/")
    parsed = urlparse(api_base)
    if parsed.scheme == "https" and parsed.netloc:
        return api_base
    if parsed.scheme == "http" and (parsed.hostname or "") in _LOOPBACK_HOSTS:
        return api_base
    raise PairingError(f"Cloud API URL must start with https:// — got {api_base or '(empty)'}")


def redeem(
    api_base: str,
    code: Optional[str] = None,
    name: Optional[str] = None,
    *,
    key: Optional[str] = None,
    kind: Optional[str] = None,
    verify: Any = True,
    timeout: float = 20.0,
    transport: Optional[httpx.BaseTransport] = None,
) -> Dict[str, Any]:
    """Redeem `code` (or the add-device command's `key`) and return the server's credentials.

    `verify` is what the server's certificate is checked against: a CA file
    for a server with a self-signed certificate. Raises PairingRejected,
    PairingUnreachable or PairingError. Never logs or returns the code or key
    anywhere but the request itself.
    """
    api_base = check_api_base(api_base)
    body: Dict[str, Any] = {
        "name": (name or "").strip()[:100] or default_gateway_name(),
        "os": platform.system(),
        "platform": platform.system(),
        "hostname": platform.node()[:200],
        "version": VERSION,
    }
    if kind:
        body["kind"] = kind
    if key:
        key = key.strip()
        if not _KEY_RE.match(key):
            raise PairingRejected(
                "That does not look like a connection key (ayx_…). Copy the whole "
                "command from Gateways → Add NVR / AI box."
            )
        body["key"] = key
    else:
        normalized = normalize_code(code or "")
        if not _CODE_RE.match(normalized):
            raise PairingRejected(
                "That does not look like a pairing code. Copy the code shown in "
                "frs.ayonix.com → Settings → Gateways."
            )
        body["code"] = normalized
    host = urlparse(api_base).netloc
    try:
        with httpx.Client(timeout=timeout, transport=transport, follow_redirects=False, verify=verify) as client:
            resp = client.post(f"{api_base}/gateways/pair", json=body)
    except httpx.TimeoutException as exc:
        raise PairingUnreachable(f"{host} did not answer in time ({type(exc).__name__})") from exc
    except httpx.TransportError as exc:
        raise PairingUnreachable(f"could not connect to {host} ({type(exc).__name__}: {exc})") from exc

    detail = _error_detail(resp)
    if resp.status_code in (401, 410):
        what = "connection key" if key else "pairing code"
        raise PairingRejected(
            f"The server did not accept this {what}. It may be mistyped, "
            "already used, or expired (pairing codes are valid for 10 minutes, "
            "connection codes for 24 hours). "
            f"Generate a new one and try again. ({detail})"
        )
    if resp.status_code >= 400:
        raise PairingError(f"HTTP {resp.status_code} from {host}: {detail}")
    try:
        data = resp.json()
    except ValueError as exc:
        raise PairingError(f"{host} answered with something other than JSON") from exc
    if not isinstance(data, dict) or not data.get("gateway_id") or not data.get("gateway_token"):
        raise PairingError(f"{host} did not return gateway credentials")
    return data


def apply(config, result: Dict[str, Any], api_base: str) -> None:
    """Store redeemed credentials on a GatewayConfig (the caller saves it)."""
    config.gateway_id = result["gateway_id"]
    config.gateway_token = result["gateway_token"]
    config.tenant_name = result.get("tenant_name") or "Unknown"
    # The address this device just reached the server at works from here. The
    # server's own idea of its address is taken only for the same host: a
    # self-hosted server may know itself by a name this network cannot resolve.
    offered = result.get("cloud_api_base")
    try:
        offered = check_api_base(offered) if offered else None
    except PairingError:
        offered = None
    if offered and urlparse(offered).netloc != urlparse(api_base).netloc:
        offered = None
    config.cloud_api_base = offered or api_base
    if result.get("kind"):
        config.kind = result["kind"]
    # Live view goes through the server's own relay, where it runs one.
    relay = server_relay_url(config.cloud_api_base, result.get("relay_url"))
    if relay:
        config.relay_worker_url = relay


def _error_detail(resp: httpx.Response) -> str:
    try:
        body = resp.json()
        if isinstance(body, dict) and body.get("error"):
            return str(body["error"])[:300]
    except ValueError:
        pass
    return (resp.text or resp.reason_phrase or "").strip()[:300]
