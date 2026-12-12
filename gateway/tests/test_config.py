"""
The saved config: a gateway set up while the backend was the old hosted
Supabase project must reach the self-hosted one when it is paired again.
"""
from __future__ import annotations

import json

from gateway.service.config import DEFAULT_CLOUD_API_BASE, GatewayConfig

LEGACY = "https://uixndefeaygcalhomppw.supabase.co/functions/v1/gateway-api"


def _saved(tmp_path, **fields):
    GatewayConfig(**fields).save(tmp_path)
    return GatewayConfig.load(tmp_path)


def test_default_is_the_console_address():
    assert DEFAULT_CLOUD_API_BASE == "https://frs.ayonix.com/functions/v1/gateway-api"
    assert GatewayConfig().cloud_api_base == DEFAULT_CLOUD_API_BASE


def test_old_hosted_backend_reads_as_the_default(tmp_path):
    assert _saved(tmp_path, cloud_api_base=LEGACY).cloud_api_base == DEFAULT_CLOUD_API_BASE
    assert _saved(tmp_path, cloud_api_base=LEGACY + "/").cloud_api_base == DEFAULT_CLOUD_API_BASE


def test_a_chosen_server_is_kept(tmp_path):
    own = "https://frs.example.com/functions/v1/gateway-api"
    assert _saved(tmp_path, cloud_api_base=own).cloud_api_base == own


def test_missing_address_reads_as_the_default(tmp_path):
    GatewayConfig(gateway_id="g").save(tmp_path)
    path = next(tmp_path.iterdir())
    data = json.loads(path.read_text())
    data.pop("cloud_api_base")
    path.write_text(json.dumps(data))
    assert GatewayConfig.load(tmp_path).cloud_api_base == DEFAULT_CLOUD_API_BASE
