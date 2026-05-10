"""
Outbound HTTPS client for communicating with Ayonix SaaS.
All communication is outbound-only — no inbound firewall rules needed.
"""

import asyncio
import logging
import platform
from typing import Any, Dict, List, Optional

import httpx

from .config import GatewayConfig, VERSION, HEARTBEAT_INTERVAL_SEC, POLL_INTERVAL_SEC

logger = logging.getLogger("ayonix.cloud")


class CloudClient:
    def __init__(self, config: GatewayConfig):
        self.config = config
        self._running = False
        # httpx.AsyncClient binds internal asyncio primitives (locks/events) to
        # the loop that first uses them. The gateway runs uvicorn in one
        # worker thread and background loops may end up on a different loop,
        # which produces "Event ... is bound to a different event loop"
        # errors. Keep one client per event-loop instead of sharing one.
        self._clients: Dict[int, httpx.AsyncClient] = {}

    def _get_client(self) -> httpx.AsyncClient:
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            # Fallback (no running loop) — create a fresh client; caller
            # will await on it inside its own loop.
            return httpx.AsyncClient(timeout=15.0)
        key = id(loop)
        client = self._clients.get(key)
        if client is None:
            client = httpx.AsyncClient(timeout=15.0)
            self._clients[key] = client
        return client

    @property
    def _client(self) -> httpx.AsyncClient:
        return self._get_client()

    @property
    def _headers(self) -> Dict[str, str]:
        return {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {self.config.gateway_token}",
        }

    async def pair(self, code: str) -> Dict[str, Any]:
        """Exchange pairing code for gateway credentials."""
        url = self.config.cloud_api_base or ""
        if not url:
            raise ValueError("cloud_api_base not configured for pairing")

        resp = await self._client.post(
            f"{url}/gateways/pair",
            json={
                "code": code.upper().strip(),
                "name": f"Gateway-{platform.node()[:20]}",
                "os": platform.system(),
                "version": VERSION,
            },
        )
        resp.raise_for_status()
        return resp.json()

    async def heartbeat(self):
        """Send heartbeat to SaaS."""
        if not self.config.is_paired:
            return
        try:
            url = f"{self.config.cloud_api_base}/gateways/{self.config.gateway_id}/heartbeat"
            await self._client.post(url, json={"version": VERSION}, headers=self._headers)
        except Exception as e:
            logger.warning(f"Heartbeat failed: {e}")

    async def pull_commands(self) -> List[Dict[str, Any]]:
        """Pull pending commands from SaaS."""
        if not self.config.is_paired:
            return []
        try:
            url = f"{self.config.cloud_api_base}/gateways/{self.config.gateway_id}/commands/pull"
            resp = await self._client.get(url, headers=self._headers)
            if resp.status_code == 200:
                data = resp.json()
                return data.get("commands", [])
        except Exception as e:
            logger.warning(f"Command pull failed: {e}")
        return []

    async def post_result(self, command_id: str, result: Optional[Dict] = None, error: Optional[str] = None):
        """Post command execution result back to SaaS."""
        if not self.config.is_paired:
            return
        try:
            url = f"{self.config.cloud_api_base}/gateways/{self.config.gateway_id}/commands/{command_id}/result"
            await self._client.post(url, json={"result": result, "error": error}, headers=self._headers)
        except Exception as e:
            logger.warning(f"Result post failed: {e}")

    async def sync_cameras(self, cameras: list) -> dict:
        """Push local camera list to FRS via upsert endpoint."""
        if not self.config.is_paired:
            return {"error": "Not paired"}
        try:
            url = f"{self.config.cloud_api_base}/gateways/{self.config.gateway_id}/cameras/upsert"
            resp = await self._client.post(url, json={"cameras": cameras}, headers=self._headers)
            resp.raise_for_status()
            return resp.json()
        except Exception as e:
            logger.warning(f"Camera sync failed: {e}")
            return {"error": str(e)}

    async def start_background_loops(self, command_handler):
        """Start heartbeat, command polling, and camera sync loops."""
        self._running = True
        asyncio.create_task(self._heartbeat_loop())
        asyncio.create_task(self._poll_loop(command_handler))
        asyncio.create_task(self._sync_loop())

    def stop(self):
        self._running = False

    async def _heartbeat_loop(self):
        while self._running:
            await self.heartbeat()
            await asyncio.sleep(HEARTBEAT_INTERVAL_SEC)

    async def _run_one(self, handler, cmd):
        try:
            result = await handler(cmd["command_type"], cmd.get("params", {}))
            error_msg = result.pop("error", None) if isinstance(result, dict) else None
            await self.post_result(cmd["id"], result=result if not error_msg else None, error=error_msg)
            logger.info(f"Command {cmd['id']} ({cmd['command_type']}): {'ERROR' if error_msg else 'OK'}")
        except Exception as e:
            await self.post_result(cmd["id"], error=str(e))
            logger.error(f"Command {cmd['id']} failed: {e}")

    async def _poll_loop(self, handler):
        while self._running:
            commands = await self.pull_commands()
            for cmd in commands:
                # Run each command concurrently so one slow scan doesn't block others
                asyncio.create_task(self._run_one(handler, cmd))
            await asyncio.sleep(POLL_INTERVAL_SEC)

    async def _sync_loop(self):
        """Periodically sync cameras to FRS (every 30s)."""
        from . import camera_registry
        while self._running:
            await asyncio.sleep(30)
            try:
                cameras = camera_registry.get_sync_payload()
                if cameras:
                    await self.sync_cameras(cameras)
                    logger.info(f"Synced {len(cameras)} camera(s) to FRS")
            except Exception as e:
                logger.warning(f"Auto-sync failed: {e}")

    async def close(self):
        self.stop()
        await self._client.aclose()
