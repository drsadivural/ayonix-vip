"""
A stand-in for the cloud gateway API (supabase/functions/gateway-api), on
loopback, for pairing tests: the unit tests import FakeCloud, and the Windows
installer CI job runs this file to pair a really-installed gateway against it.

Speaks the same contract: `POST /gateways/pair` answers 401 with
`{"error": ...}` for a wrong or already-used code and credentials otherwise;
the paired-gateway routes (heartbeat, commands, camera sync) answer 200 and
record whether the gateway presented its token.

    python fake_cloud.py <port> <events.jsonl>     # run until killed
"""
from __future__ import annotations

import json
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

VALID_CODE = "ABCD2345"
# The connection key of the console's Add NVR / AI box command.
VALID_KEY = "ayx_" + "Kq3-x_9" * 6 + "Z"
GATEWAY_ID = "gw-123"
GATEWAY_TOKEN = "secret-token"
PREFIX = "/functions/v1/gateway-api"


class FakeCloud:
    """One valid, single-use code. `events` lists every request seen."""

    def __init__(self, port: int = 0, events_file: str | None = None):
        self.requests: list[dict] = []
        self.claimed = False
        self.status_override: int | None = None
        # The address the server says it has, when not the one it was reached at.
        self.offered_base: str | None = None
        self.events_file = events_file
        cloud = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):  # noqa: N802
                length = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(length) or b"{}")
                cloud.requests.append({"path": self.path, "body": body})
                if cloud.status_override:
                    return self._send(cloud.status_override, {"error": "boom"})
                route = self.path[len(PREFIX):] if self.path.startswith(PREFIX) else None
                if route == "/gateways/pair":
                    by_key = "key" in body
                    ok = (body.get("key") == VALID_KEY if by_key else body.get("code") == VALID_CODE) \
                        and not cloud.claimed
                    cloud.record("pair", code_ok=ok, name=body.get("name"))
                    if not ok:
                        return self._send(401, {"error": "Invalid or expired pairing code"})
                    cloud.claimed = True
                    return self._send(200, {
                        "gateway_id": GATEWAY_ID,
                        "gateway_token": GATEWAY_TOKEN,
                        "tenant_id": "t-1",
                        "tenant_name": "Acme Corp",
                        "name": body.get("name"),
                        "kind": body.get("kind") or ("aibox" if by_key else "gateway"),
                        "cloud_api_base": cloud.offered_base or cloud.api_base,
                    })
                if route and route.startswith("/gateways/"):
                    cloud.record(route.rsplit("/", 1)[-1], auth_ok=self._authorized())
                    return self._send(200, {"ok": True})
                return self._send(404, {"error": "Not found"})

            def do_GET(self):  # noqa: N802
                if self.path.startswith(PREFIX + "/gateways/") and self.path.endswith("/commands/pull"):
                    cloud.record("pull", auth_ok=self._authorized())
                    return self._send(200, {"commands": []})
                return self._send(404, {"error": "Not found"})

            def _authorized(self) -> bool:
                return self.headers.get("Authorization") == f"Bearer {GATEWAY_TOKEN}"

            def _send(self, status, payload):
                data = json.dumps(payload).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def log_message(self, *args):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
        self.api_base = f"http://127.0.0.1:{self.server.server_address[1]}{PREFIX}"

    def record(self, event: str, **fields) -> None:
        if self.events_file:
            with open(self.events_file, "a", encoding="utf-8") as f:
                f.write(json.dumps({"t": round(time.time(), 2), "ev": event, **fields}) + "\n")

    def start(self) -> "FakeCloud":
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        return self

    def close(self) -> None:
        self.server.shutdown()


if __name__ == "__main__":
    port, events = int(sys.argv[1]), sys.argv[2]
    cloud = FakeCloud(port, events)
    print(f"fake cloud API at {cloud.api_base}", flush=True)
    cloud.server.serve_forever()
