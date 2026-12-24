"""Codex-lb 1.24 transport contracts for Lite, rejected IDs and disconnects.

Upstream #1550 preserves the classifier for native WebSockets. In the HTTP
bridge (#1921), rebinding to the same rejected ID can repeat until cooldown.
Leave the retry to the client, and allow a verified complete resend to use
the bridge's existing no-anchor path. Never replay a turn here.
"""

import asyncio
from contextlib import aclosing
from contextvars import ContextVar

import anyio
from anyio.lowlevel import checkpoint_if_cancelled
from starlette.responses import Response


def _complete_history(payload, record):
    """Check only the input. Never replace the request or its provider settings."""
    from app.modules.proxy import replay_safety
    from app.modules.proxy._service.http_bridge import streaming

    items = payload.input
    count = record.latest_input_item_count
    if not isinstance(items, list) or not record.account_id or not count or not streaming._input_prefix_matches_stored_context(
        items, stored_count=count, stored_fingerprint=record.latest_input_full_fingerprint
    ):
        return False

    # Codex Desktop can prepend additional_tools and several developer messages
    # with IDs. Their exact contents are covered by the prefix fingerprint. They
    # are not part of the tool-call sequence, but stay in the transmitted input.
    start = 0
    for i, item in enumerate(items):
        if not isinstance(item, dict):
            return False
        kind = item.get("type", "message")
        if item.get("role") == "developer":
            if i != start or i >= count or not (kind == "message" or i == 0 and kind == "additional_tools"):
                return False
            start += 1
        elif kind not in {"message", "function_call", "function_call_output", "custom_tool_call", "custom_tool_call_output"}:
            return False
        if kind == "message":
            parts = item.get("content")
            if not isinstance(parts, list) or not parts or not all(
                isinstance(part, dict) and (
                    part.get("type") in ("input_text", "output_text") and isinstance(part.get("text"), str)
                    or i >= start and part.get("type") == "input_image" and not part.get("file_id")
                    and str(part.get("image_url", "")).startswith("data:image/")
                ) for part in parts
            ):
                return False
    if start >= count:
        return False
    projection = replay_safety.project_responses_input_for_account_neutral_fresh_replay(
        items[start:], stored_count=count - start
    )
    if not projection or not replay_safety.responses_input_items_are_self_contained_fresh_replay(projection.input_items):
        return False
    if record.latest_pending_tool_calls:
        return replay_safety.responses_input_suffix_matches_pending_tool_calls(
            projection.input_items, stored_count=projection.stored_prefix_count,
            pending_tool_calls=record.latest_pending_tool_calls,
        )
    return replay_safety.responses_input_suffix_retains_prior_output(
        projection.input_items, stored_count=projection.stored_prefix_count
    )


async def _finish_cleanup(task):
    """Wait for the owned task once even if the caller keeps getting cancelled."""
    # Backport the HTTP cleanup fix from Soju06/codex-lb#1969 (MIT).
    # A disconnected ASGI client cancels every unshielded checkpoint. Use
    # the broker's shared waiter so direct cancel() calls cannot pile up
    # callbacks on a slow settlement, and surface cancellation to its owner.
    from app.core.utils.shared_future import wait_on_shared_future

    deferred = None
    with anyio.CancelScope(shield=True):
        while not task.done():
            try:
                await wait_on_shared_future(task)
            except asyncio.CancelledError as exc:
                deferred = deferred or exc
    result = task.result()  # Owned cancellation or failure must propagate.
    if deferred is None:
        try:
            await checkpoint_if_cancelled()
        except asyncio.CancelledError as exc:
            deferred = exc
    return result, deferred


def install():
    from app import __version__

    if __version__ != "1.24.0":
        raise RuntimeError("Review Mio HTTP continuity handling before changing codex-lb")

    from app.core.clients import proxy as client
    from app.core.clients.proxy import ProxyResponseError, _is_native_codex_request
    from app.core.errors import PREVIOUS_RESPONSE_NOT_FOUND_CODE, openai_error
    from app.modules.proxy import api
    from app.modules.proxy._service.http_bridge import (
        helpers as bridge_helpers, request_submit, session_registry, streaming, upstream_events,
    )
    from app.modules.proxy._service.streaming import retry
    from app.modules.proxy._service.websocket import helpers
    from app.modules.proxy.durable_bridge_repository import durable_bridge_api_key_scope

    # 1.24's finalizer is shared by HTTP and WebSocket. Keep its own
    # classification, including the trusted marker on incremental turns.
    # Remove when the pinned release sets both Lite fields upstream.
    finalize = client._finalize_responses_lite_reasoning_context

    def finalize_lite(payload, *, responses_lite):
        if responses_lite:
            payload["parallel_tool_calls"] = False
        finalize(payload, responses_lite=responses_lite)

    client._finalize_responses_lite_reasoning_context = finalize_lite

    # 1.24 imports these helpers by value, including a separate retry copy.
    for module in (bridge_helpers, request_submit, session_registry, upstream_events, retry):
        module._await_task_deferring_cancellation = _finish_cleanup

    bridge = streaming._HTTPBridgeStreamingMixin
    upstream = bridge._stream_http_bridge_session_events
    mask = api._mask_previous_response_not_found_error
    startup = api._stream_startup_error_response
    verify = streaming._verify_durable_full_resend
    quarantined = streaming._http_bridge_session_key_quarantined
    marker = "mio_http_missing_predecessor"
    message = (
        "Previous response was not found. Resend the full conversation history "
        "without previous_response_id. Do not retry a delta alone."
    )

    class RequestHistory(ProxyResponseError):
        """First definite rejection of this ID, before any output."""

    def rejected_before_output(state):
        return (
            state.previous_response_not_found_rewritten
            and state.upstream_error_code_override == PREVIOUS_RESPONSE_NOT_FOUND_CODE
            and state.previous_response_id and state.response_id is None
            and not state.response_event_count and state.latency_response_created_ms is None
            and not state.downstream_visible and not state.upstream_model_output_seen
            and not state.pending_function_call_ids and not state.pending_tool_call_types
        )

    rewrite = upstream_events._maybe_rewrite_websocket_previous_response_not_found_event

    def retire_rejected_connection(*, request_state, upstream_control, **kwargs):
        result = rewrite(request_state=request_state, upstream_control=upstream_control, **kwargs)
        if rejected_before_output(request_state):
            # Mark before waking the client. A new request must not borrow a
            # socket the upstream is closing. The reader owns drain and close.
            upstream_control.reconnect_requested = True
            upstream_control.retire_after_drain = True
        return result

    async def events(self, session, *, request_state, **options):
        state = request_state
        scope = dict(previous_response_id=state.previous_response_id, api_key_id=session.key.api_key_id)
        known = helpers._is_websocket_stale_previous_response(**scope)
        emitted = False
        async with aclosing(upstream(self, session, request_state=state, **options)) as stream:
            try:
                async for block in stream:
                    emitted = True
                    yield block
            except ProxyResponseError as exc:
                # This internal classification requires an unambiguous match
                # with no concurrent pending requests and no upstream ID.
                if (
                    emitted or not rejected_before_output(state)
                    or exc.payload["error"]["code"] != "bridge_previous_response_not_found"
                ):
                    raise
                # Avoid the bridge's local rebind. Only a fresh client request
                # can supply missing history. Keep all other masks intact.
                helpers._remember_websocket_stale_previous_response(**scope)
                # The broker counts an explicit rejected injection as a
                # transport timeout. Retire that failure on the same key once,
                # or its cooldown rejects the client's next full-history turn.
                # A caller-specified ID or an ambiguous drop cannot reset it.
                if not known and state.proxy_injected_previous_response_id and not session.pending_requests:
                    await self._clear_http_bridge_retry_circuit(session)
                error = ProxyResponseError if known else RequestHistory
                raise error(400, openai_error(marker, message)) from exc

    def public_error(envelope, **options):
        if envelope.error and envelope.error.code == marker:
            error = streaming._http_bridge_client_full_history_recovery_error()
            error["error"]["message"] = message
            return 400, api._parse_error_envelope(error)
        return mask(envelope, **options)

    def startup_error(request, error, *, headers, **options):
        # A JSON 400 stops Codex 0.179. A failed event on the same streaming
        # request lets Codex rebuild its input. Do not prompt it repeatedly.
        if isinstance(error, RequestHistory) and _is_native_codex_request(request.headers):
            event = api.response_failed_event(
                PREVIOUS_RESPONSE_NOT_FOUND_CODE, message, "invalid_request_error", error_param="previous_response_id"
            )
            return Response(api.format_sse_event(event), media_type="text/event-stream",
                            headers={**headers, "Cache-Control": "no-store", "X-Accel-Buffering": "no"})
        return startup(request, error, headers=headers, **options)

    # The bridge evaluates its full-history proof before deciding whether
    # to inject an ID. Pass only the verified key to that decision in this
    # task. Never quarantine a whole thread based on a single rejection.
    skip = ContextVar("mio_verified_resend", default=None)

    def verified(payload, durable_lookup):
        proof = verify(payload, durable_lookup)
        skip.set(None)
        if (
            durable_lookup and not payload.previous_response_id and not payload.conversation
            and helpers._is_websocket_stale_previous_response(
                previous_response_id=durable_lookup.latest_response_id, api_key_id=durable_lookup.api_key_scope
            )
            and _complete_history(payload, durable_lookup)
        ):
            # This local skip only suppresses injection. Return the original
            # proof unchanged: no new cross-account or replay permission.
            skip.set((durable_lookup.canonical_kind, durable_lookup.canonical_key,
                      durable_lookup.api_key_scope, durable_lookup.latest_response_id))
        return proof

    def skip_injection(service, key):
        candidate = skip.get()
        skip.set(None)
        if candidate and candidate[:3] == (
            key.affinity_kind, key.affinity_key, durable_bridge_api_key_scope(key.api_key_id)
        ):
            if helpers._is_websocket_stale_previous_response(
                previous_response_id=candidate[3], api_key_id=key.api_key_id
            ):
                return True
        return quarantined(service, key)

    upstream_events._maybe_rewrite_websocket_previous_response_not_found_event = retire_rejected_connection
    bridge._stream_http_bridge_session_events = events
    api._mask_previous_response_not_found_error = public_error
    api._stream_startup_error_response = startup_error
    streaming._verify_durable_full_resend = verified
    streaming._http_bridge_session_key_quarantined = skip_injection
