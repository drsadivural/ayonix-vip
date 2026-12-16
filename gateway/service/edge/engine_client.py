"""
The device's own recognition engine: an Ayonix FRS engine (inference-server)
at `config.engine_url`, set on the device with `ayonix-gateway engine --url`.
Only the device's administrator sets it, never the server.
"""
from __future__ import annotations

import logging
from typing import Any, Dict, Optional, Tuple

import httpx

logger = logging.getLogger("ayonix.edge.engine")


class EngineClient:
    """`await client(method, path, json=None)` -> (status, JSON body or None).

    Status 0 when no engine is set or it did not answer. The address and key
    are read from the config on every call, so `ayonix-gateway engine` takes
    effect without a restart.
    """

    def __init__(self, config, timeout: float = 30.0, transport: Optional[httpx.AsyncBaseTransport] = None):
        self.config = config
        self._timeout = timeout
        self._transport = transport
        self._client: Optional[httpx.AsyncClient] = None

    @property
    def configured(self) -> bool:
        return bool((getattr(self.config, "engine_url", None) or "").strip())

    async def __call__(self, method: str, path: str, json: Optional[Dict[str, Any]] = None) -> Tuple[int, Any]:
        base = (getattr(self.config, "engine_url", None) or "").strip().rstrip("/")
        if not base:
            return 0, None
        if self._client is None:
            self._client = httpx.AsyncClient(timeout=self._timeout, transport=self._transport)
        token = getattr(self.config, "engine_token", None)
        headers = {"X-Ayonix-Token": token} if token else None
        try:
            resp = await self._client.request(method, f"{base}{path}", json=json, headers=headers)
        except Exception as exc:
            logger.debug("engine %s %s: %s", method, path, exc)
            return 0, None
        try:
            return resp.status_code, resp.json()
        except ValueError:
            return resp.status_code, None

    async def aclose(self) -> None:
        if self._client is not None:
            client, self._client = self._client, None
            await client.aclose()
