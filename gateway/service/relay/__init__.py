"""Cloud relay client — pushes JPEG frames from the local FFmpeg fan-out to
the Lovable Cloud `relay-publish` edge function so remote browsers can view
LAN cameras without port forwarding.

The relay client is OUTBOUND ONLY: it makes HTTPS POST requests to the cloud.
Cameras are never exposed to the internet.
"""
from .manager import handle_stream_start, handle_stream_stop, RelayPublisher  # noqa: F401