"""
Gateway configuration — persisted to ~/.ayonix-gateway/config.json
"""

import functools
import json
import logging
import os
import ssl
import stat
import time
from pathlib import Path
from dataclasses import dataclass, asdict
from typing import Optional
from urllib.parse import urlsplit, urlunsplit

logger = logging.getLogger("ayonix.config")

# Owner-only permissions for the files under CONFIG_DIR. The gateway token,
# the local API key and the camera database all sit there in cleartext, so on a
# shared machine the defaults (0644 under a 0755 directory) would expose them
# to every other local account.
DIR_MODE = stat.S_IRWXU                      # 0o700
FILE_MODE = stat.S_IRUSR | stat.S_IWUSR      # 0o600

try:
    from build_info import APP_VERSION
except Exception:
    APP_VERSION = "1.0.82"


def _config_dir() -> Path:
    """Where the gateway keeps its token, API key and camera database.

    `~/.ayonix-gateway` of the account the service runs as, unless
    AYONIX_GATEWAY_HOME says otherwise: the Linux installer sets it to
    /var/lib/ayonix-gateway, for the service and the `ayonix-gateway` command
    alike, so both always read the same state.
    """
    override = os.environ.get("AYONIX_GATEWAY_HOME", "").strip()
    return Path(override) if override else Path.home() / ".ayonix-gateway"


CONFIG_DIR = _config_dir()
CONFIG_FILE = CONFIG_DIR / "config.json"
LOG_FILE = CONFIG_DIR / "gateway.log"

# Bind to loopback by default. Cloud streaming does not need an inbound port —
# the gateway dials out to the Cloudflare relay (see relay/control_ws.py) — so
# the only local consumer is the bundled web UI on this same machine.
# Set AYONIX_GATEWAY_HOST=0.0.0.0 to manage the gateway from elsewhere on the
# LAN; requests are authenticated either way (see service/auth.py).
SERVICE_HOST = os.environ.get("AYONIX_GATEWAY_HOST", "127.0.0.1")


def is_loopback_host(host: str) -> bool:
    return host in ("127.0.0.1", "::1", "localhost")


SERVICE_PORT = int(os.environ.get("AYONIX_GATEWAY_PORT", "17610"))
# Companion HTTPS listener so cloud (HTTPS) browsers can reach the gateway
# without mixed-content blocking. Uses a self-signed cert auto-generated on
# first launch (see gateway/service/tls.py). Operators accept the cert once
# per browser. Set AYONIX_GATEWAY_TLS=0 to disable.
SERVICE_TLS_PORT = int(os.environ.get("AYONIX_GATEWAY_TLS_PORT", "17611"))
SERVICE_TLS_ENABLED = os.environ.get("AYONIX_GATEWAY_TLS", "1").lower() not in ("0", "false", "no", "off")
POLL_INTERVAL_SEC = 2
HEARTBEAT_INTERVAL_SEC = 30
VERSION = APP_VERSION

# The console's gateway-api edge function. frs.ayonix.com serves the console
# and its API on one address (deploy/tencent). Can be overridden via the
# CLOUD_API_BASE env var, `ayonix-gateway pair --api`, or stored config.
DEFAULT_CLOUD_API_BASE = "https://frs.ayonix.com/functions/v1/gateway-api"

# Where gateways pointed while the backend was a hosted Supabase project
# (Lovable Cloud) that no longer exists. A saved config still naming it reads
# as the default above, so pairing again with a code from the new server
# reaches it.
LEGACY_CLOUD_API_BASES = frozenset({
    "https://uixndefeaygcalhomppw.supabase.co/functions/v1/gateway-api",
})

# Cloudflare relay edge Worker base URL (no trailing slash, no path).
# Override via AYONIX_RELAY_WORKER_URL env var or stored config.
# Once you deploy `cloudflare/relay-edge/`, set this to the Worker hostname
# (e.g. https://relay.ayonix.com or https://ayonix-relay-edge.<acct>.workers.dev).
DEFAULT_RELAY_WORKER_URL = os.environ.get(
    "AYONIX_RELAY_WORKER_URL",
    "https://ayonix-relay-edge.ayonix-official-account.workers.dev",
)


def server_relay_url(cloud_api_base: Optional[str], offered: Optional[str]) -> Optional[str]:
    """The server's live view relay, at the address this device reaches the server at.

    A self-hosted server names its relay by its own idea of its address
    (its PUBLIC_URL), which need not be the one this device uses: an IP
    address on another network, say. So only the relay's path is taken from
    what the server says; the scheme, host and port are those of
    `cloud_api_base`, which work from here. None when either is missing.
    """
    if not offered or not cloud_api_base:
        return None
    try:
        o, b = urlsplit(str(offered)), urlsplit(str(cloud_api_base))
    except ValueError:
        return None
    if o.scheme not in ("https", "http") or b.scheme not in ("https", "http") or not b.netloc:
        return None
    path = o.path.rstrip("/")
    if not path.startswith("/") or ".." in path or len(path) > 200:
        return None
    return urlunsplit((b.scheme, b.netloc, path, "", ""))


def restrict_path(path: Path, mode: int) -> None:
    """Best-effort permission tightening.

    A no-op where chmod is not meaningful (Windows ignores POSIX bits, and the
    path may live on a filesystem that does not carry them). Failure is logged,
    never raised — the gateway must still start.
    """
    try:
        os.chmod(path, mode)
    except (OSError, NotImplementedError):  # pragma: no cover - platform dependent
        logger.debug("Could not set permissions on %s", path)


def ensure_config_dir(directory: Optional[Path] = None) -> Path:
    """Create the config directory if needed and keep it owner-only."""
    directory = directory or CONFIG_DIR
    directory.mkdir(parents=True, exist_ok=True)
    restrict_path(directory, DIR_MODE)
    return directory


@functools.lru_cache(maxsize=4)
def ca_context(path: str, mtime_ns: int = 0) -> ssl.SSLContext:
    """A TLS context trusting only the CA in `path` (one per file version, so
    clients keyed by it are reused)."""
    return ssl.create_default_context(cafile=path)


@dataclass
class GatewayConfig:
    gateway_id: Optional[str] = None
    gateway_token: Optional[str] = None
    cloud_api_base: Optional[str] = DEFAULT_CLOUD_API_BASE
    tenant_name: Optional[str] = None
    relay_worker_url: Optional[str] = DEFAULT_RELAY_WORKER_URL
    # The server's own certificate authority, for a server with a self-signed
    # certificate: the add-device command fetches it from the server, checks
    # its fingerprint, and the installer keeps it in the state directory.
    ca_file: Optional[str] = None
    # What the server lists this device as: gateway, aibox or nvr.
    kind: Optional[str] = None
    # The device's own recognition engine, for the extraction and recognition
    # roles (an Ayonix FRS engine, e.g. http://127.0.0.1:8100) and its key.
    engine_url: Optional[str] = None
    engine_token: Optional[str] = None

    @property
    def is_paired(self) -> bool:
        return bool(self.gateway_id and self.gateway_token and self.cloud_api_base)

    def http_verify(self):
        """What httpx checks the server's certificate against: the server's own
        authority when pairing recorded one, else the system's."""
        if self.ca_file and os.path.isfile(self.ca_file):
            return ca_context(self.ca_file, os.stat(self.ca_file).st_mtime_ns)
        return True

    def save(self, directory: Optional[Path] = None):
        directory = ensure_config_dir(directory)
        target = directory / CONFIG_FILE.name
        # Written to a temporary file and renamed into place: the running
        # service re-reads this file when the command line pairs or unpairs,
        # and must never see it half-written.
        #
        # Open with 0600 rather than writing then chmod'ing, so the token is
        # never briefly readable by other accounts. The mode only applies when
        # the file is created, so chmod afterwards as well to repair configs
        # written by older versions at 0644.
        tmp = directory / f".{CONFIG_FILE.name}.{os.getpid()}.tmp"
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, FILE_MODE)
        with os.fdopen(fd, "w") as f:
            json.dump(asdict(self), f, indent=2)
        restrict_path(tmp, FILE_MODE)
        for attempt in range(10):
            try:
                os.replace(tmp, target)
                break
            except PermissionError:  # pragma: no cover - Windows: reader has it open
                if attempt == 9:
                    raise
                time.sleep(0.05)
        restrict_path(target, FILE_MODE)

    @classmethod
    def load(cls, directory: Optional[Path] = None, *, strict: bool = False) -> "GatewayConfig":
        """Read the saved config; a missing file is an unpaired gateway.

        A file that cannot be parsed also reads as unpaired, unless `strict`,
        which raises instead — for a caller that must not mistake a damaged
        file for an unpair.
        """
        path = (directory / CONFIG_FILE.name) if directory else CONFIG_FILE
        if path.exists():
            try:
                with open(path) as f:
                    data = json.load(f)
                inst = cls(**{k: v for k, v in data.items() if k in cls.__dataclass_fields__})
                # Backfill new defaults for fields that were absent or null in
                # configs written by older gateway versions (e.g. relay_worker_url
                # was null before cloud relay rollout).
                if not inst.relay_worker_url:
                    inst.relay_worker_url = DEFAULT_RELAY_WORKER_URL
                if not inst.cloud_api_base or inst.cloud_api_base.rstrip("/") in LEGACY_CLOUD_API_BASES:
                    inst.cloud_api_base = DEFAULT_CLOUD_API_BASE
                return inst
            except Exception:
                if strict:
                    raise
        return cls()

    def clear(self, directory: Optional[Path] = None):
        self.gateway_id = None
        self.gateway_token = None
        self.cloud_api_base = None
        self.tenant_name = None
        self.save(directory)
