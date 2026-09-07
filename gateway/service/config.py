"""
Gateway configuration — persisted to ~/.ayonix-gateway/config.json
"""

import json
import os
from pathlib import Path
from dataclasses import dataclass, asdict
from typing import Optional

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
        CONFIG_DIR.mkdir(parents=True, exist_ok=True)
        with open(CONFIG_FILE, "w") as f:
            json.dump(asdict(self), f, indent=2)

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
