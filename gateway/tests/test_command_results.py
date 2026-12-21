"""
A command's result goes to the server with its error when there is more to
it than the error: a camera check that gives no picture still says which
streams the camera offers, so another one can be chosen.
"""
from __future__ import annotations

import asyncio
from types import SimpleNamespace

from gateway.service.cloud_client import CloudClient


def run(handler_result):
    """What the device posts for a command whose handler returns `handler_result`."""
    client = CloudClient(SimpleNamespace())
    posted = []

    async def post_result(command_id, result=None, error=None):
        posted.append({"id": command_id, "result": result, "error": error})

    async def handler(command_type, params):
        return handler_result

    client.post_result = post_result
    asyncio.run(client._run_one(handler, {"id": "c1", "command_type": "CAMERA_PROBE", "params": {}}))
    return posted


def test_a_failed_check_keeps_what_it_found():
    streams = [{"name": "Sub stream", "stream": "rtsp://192.168.1.64:554/Streaming/Channels/102"}]
    posted = run({"error": "The camera's stream opened but sent no picture", "stream": "rtsp://192.168.1.64/main", "streams": streams})
    assert posted == [{
        "id": "c1",
        "result": {"stream": "rtsp://192.168.1.64/main", "streams": streams},
        "error": "The camera's stream opened but sent no picture",
    }]


def test_an_error_alone_has_no_result():
    assert run({"error": "No stream address"}) == [{"id": "c1", "result": None, "error": "No stream address"}]


def test_a_result_without_an_error_goes_as_it_is():
    assert run({"snapshot": "data:image/jpeg;base64,AA=="}) == [
        {"id": "c1", "result": {"snapshot": "data:image/jpeg;base64,AA=="}, "error": None},
    ]
