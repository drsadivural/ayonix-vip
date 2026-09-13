"""
Gateway configuration — persisted to ~/.ayonix-gateway/config.json
"""

import json
import logging
import os
import stat
from pathlib import Path
from dataclasses import dataclass, asdict
from typing import Optional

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

CONFIG_DIR = Path.home() / ".ayonix-gateway"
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

# Default cloud API base — points to FRSHUB Lovable Cloud edge function.
# Can be overridden via CLOUD_API_BASE env var or stored config.
DEFAULT_CLOUD_API_BASE = "https://uixndefeaygcalhomppw.supabase.co/functions/v1/gateway-api"

# Cloudflare relay edge Worker base URL (no trailing slash, no path).
# Override via AYONIX_RELAY_WORKER_URL env var or stored config.
# Once you deploy `cloudflare/relay-edge/`, set this to the Worker hostname
# (e.g. https://relay.ayonix.com or https://ayonix-relay-edge.<acct>.workers.dev).
DEFAULT_RELAY_WORKER_URL = os.environ.get(
    "AYONIX_RELAY_WORKER_URL",
    "https://ayonix-relay-edge.ayonix-official-account.workers.dev",
)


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


def ensure_config_dir() -> Path:
    """Create ~/.ayonix-gateway if needed and keep it owner-only."""
    CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    restrict_path(CONFIG_DIR, DIR_MODE)
    return CONFIG_DIR


@dataclass
class GatewayConfig:
    gateway_id: Optional[str] = None
    gateway_token: Optional[str] = None
    cloud_api_base: Optional[str] = DEFAULT_CLOUD_API_BASE
    tenant_name: Optional[str] = None
    relay_worker_url: Optional[str] = DEFAULT_RELAY_WORKER_URL

    @property
    def is_paired(self) -> bool:
        return bool(self.gateway_id and self.gateway_token and self.cloud_api_base)

    def save(self):
        ensure_config_dir()
        # Open with 0600 rather than writing then chmod'ing, so the token is
        # never briefly readable by other accounts. The mode only applies when
        # the file is created, so chmod afterwards as well to repair configs
        # written by older versions at 0644.
        fd = os.open(CONFIG_FILE, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, FILE_MODE)
        with os.fdopen(fd, "w") as f:
            json.dump(asdict(self), f, indent=2)
        restrict_path(CONFIG_FILE, FILE_MODE)

    @classmethod
    def load(cls) -> "GatewayConfig":
        if CONFIG_FILE.exists():
            try:
                with open(CONFIG_FILE) as f:
                    data = json.load(f)
                inst = cls(**{k: v for k, v in data.items() if k in cls.__dataclass_fields__})
                # Backfill new defaults for fields that were absent or null in
                # configs written by older gateway versions (e.g. relay_worker_url
                # was null before cloud relay rollout).
                if not inst.relay_worker_url:
                    inst.relay_worker_url = DEFAULT_RELAY_WORKER_URL
                if not inst.cloud_api_base:
                    inst.cloud_api_base = DEFAULT_CLOUD_API_BASE
                return inst
            except Exception:
                pass
        return cls()

    def clear(self):
        self.gateway_id = None
        self.gateway_token = None
        self.cloud_api_base = None
        self.tenant_name = None
        self.save()
