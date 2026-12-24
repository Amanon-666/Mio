"""Offline smoke check for the pinned node. Run with its venv Python and -B."""

import asyncio
from collections import deque
import json
import logging
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import time
from types import SimpleNamespace


async def check():
    import anyio
    from starlette.requests import Request
    from app.main import app  # noqa: F401 - load the same router as node.py, without startup
    from app.db.models import Account
    from app.modules.proxy import api, service
    from app.modules.proxy._service.http_bridge import helpers, streaming
    from app.modules.proxy._service.support import (
        _HTTPBridgeSession, _HTTPBridgeSessionKey, _WebSocketRequestState, _WebSocketUpstreamControl,
    )
    import continuity

    continuity.install()
    from app.core.clients import proxy as transport

    # HTTP first turn, incremental WebSocket turn, ordinary parallel tools.
    marker = transport.CODEX_RESPONSES_LITE_WEBSOCKET_METADATA_KEY
    for payload, lite in [
        ({"input": [{"type": "additional_tools"}], "parallel_tool_calls": True}, True),
        ({"client_metadata": {marker: "true"}}, True),
        ({"input": [{"type": "message"}], "parallel_tool_calls": True}, False),
    ]:
        transport._finalize_responses_lite_reasoning_context(
            payload,
            responses_lite=transport._payload_uses_responses_lite(payload)
            or transport._payload_has_responses_lite_websocket_marker(payload),
        )
        assert payload["parallel_tool_calls"] is (not lite)
        assert payload.get("reasoning") == ({"context": "all_turns"} if lite else None)
    key = _HTTPBridgeSessionKey("thread_header", "offline", "device-a")

    class Offline(service.ProxyService):
        def __init__(self):
            self.sends = 0
            self.cleared = []

        async def _clear_http_bridge_retry_circuit(self, session):
            self.cleared.append(session.key)

        async def _http_bridge_precreated_retry_cooldown_seconds(self, session):
            return 0

        async def _finalize_websocket_request_state(self, *args, **kwargs):
            pass  # No billing or log database in this process.

        async def _submit_http_bridge_request(self, session, *, request_state, **options):
            self.sends += 1
            session.pending_requests.append(request_state)
            rejection = dict(type="error", error=streaming._http_bridge_client_full_history_recovery_error()["error"])
            await self._process_http_bridge_upstream_text(session, json.dumps(rejection))

    proxy = Offline()

    async def reject():
        session = _HTTPBridgeSession(
            key=key, headers={}, affinity=None, request_model=None, account=Account(id="test"),
            upstream=None, upstream_control=_WebSocketUpstreamControl(), pending_requests=deque(),
            pending_lock=anyio.Lock(), response_create_gate=asyncio.Semaphore(1), queued_request_count=0,
            last_used_at=time.monotonic(), idle_ttl_seconds=100,
        )
        state = _WebSocketRequestState(
            "req", None, "priority", None, None, time.monotonic(), api_key=SimpleNamespace(id=key.api_key_id),
            transport="http", previous_response_id="resp_old", event_queue=asyncio.Queue(),
            awaiting_response_created=True, proxy_injected_previous_response_id=True,
        )
        stream = proxy._stream_http_bridge_session_events(
            session, request_state=state, text_data="{}", queue_limit=8,
            propagate_http_errors=True, downstream_turn_state=None,
        )
        try:
            await anext(stream)
        except api.ProxyResponseError as exc:
            assert not streaming._http_bridge_should_attempt_local_previous_response_recovery(exc)
            assert session.upstream_control.reconnect_requested
            assert not helpers._http_bridge_session_reusable_for_request(
                session=session, key=key, incoming_turn_state=None, previous_response_id=None,
            )
            return exc
        raise AssertionError("expected a rejected predecessor")

    def response(exc, agent):
        request = Request({"type": "http", "method": "POST", "path": "/v1/responses",
                           "headers": [(b"user-agent", agent)], "query_string": b""})
        result = api._stream_startup_error_response(request, exc, headers={})
        assert b"previous_response_not_found" in result.body and b"resp_old" not in result.body
        return result.status_code, result.media_type

    # Time the bridge itself. A cold import of the pinned app may take
    # longer than its request deadline on a freshly installed Mac.
    async with asyncio.timeout(5):
        first = await reject()
        assert proxy.sends == 1
        assert response(first, b"Codex Desktop/0.179.0") == (200, "text/event-stream")
        assert response(first, b"ordinary-sdk") == (400, "application/json")
        assert response(await reject(), b"codex_exec/0.179.0") == (400, "application/json")

    assert proxy.cleared == [key]
    history = [dict(type="message", role="user", content=[dict(type="input_text", text="Original question")])]
    suffix = [dict(type="message", role="assistant", content=[dict(type="output_text", text="Answer")]),
              dict(type="message", role="user", content=[dict(type="input_text", text="Follow-up")])]
    record = SimpleNamespace(
        account_id="test", session_id="probe", api_key_scope=key.api_key_id, canonical_kind=key.affinity_kind,
        canonical_key=key.affinity_key, latest_response_id="resp_old", latest_input_item_count=len(history),
        latest_input_full_fingerprint=streaming._fingerprint_input_items(history), latest_pending_tool_calls=None,
    )

    def skips(items, target=key):
        payload = SimpleNamespace(previous_response_id=None, conversation=None, input=items)
        streaming._verify_durable_full_resend(payload, record)
        return streaming._http_bridge_session_key_quarantined(proxy, target)

    assert skips(history + suffix)
    assert not skips(suffix) and not skips(suffix[-1:])
    assert not skips(history + suffix, _HTTPBridgeSessionKey("thread_header", "offline", "device-b"))
    # A resumed desktop turn keeps the exact tools/developer preamble, with
    # local IDs, and the original call/output pair. No stripping on the wire.
    history = [
        dict(type="additional_tools", id="bundle", role="developer", tools=[]),
        dict(type="message", id="dev1", role="developer", content=[dict(type="input_text", text="One")]),
        dict(type="message", id="dev2", role="developer", content=[dict(type="input_text", text="Two")]),
        *history,
        dict(type="custom_tool_call", name="fixture", input="input", call_id="prior"),
        dict(type="custom_tool_call_output", output="result", call_id="prior"),
    ]
    record.latest_input_item_count = len(history)
    record.latest_input_full_fingerprint = streaming._fingerprint_input_items(history)
    before = json.dumps(history + suffix)
    assert skips(history + suffix) and json.dumps(history + suffix) == before
    assert not skips(history + [dict(type="item_reference", id="opaque")] + suffix)
    assert not skips(history + [dict(type="custom_tool_call", name="fixture", input="", call_id="open")] + suffix)
    assert not skips([history[0], history[2], history[1], *history[3:], *suffix])
    record.latest_response_id = "resp_new"
    assert not skips(history + suffix)
    print("OK: Responses Lite isolation, rejected ID, one Codex recovery signal, SDK 400, complete history, deltas and key scope")


if __name__ == "__main__":
    logging.disable(logging.WARNING)
    with TemporaryDirectory(prefix="mio-continuity-") as root:
        os.environ.update(HOME=root, CODEX_LB_DATA_DIR=root, CODEX_LB_DATABASE_URL="sqlite+aiosqlite:///:memory:")
        os.chdir(Path(root))
        asyncio.run(check())
