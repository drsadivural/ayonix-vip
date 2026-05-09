"""Cloudflare cloud-relay client.

The gateway opens a single outbound control WebSocket to the Cloudflare
Worker (`/v1/gateway/control`) and per-camera ingest WebSockets
(`/v1/gateway/ingest`) on demand. RTSP credentials never leave this process.
"""
from .control_ws import start_control_loop, handle_stream_start, handle_stream_stop  # noqa: F401