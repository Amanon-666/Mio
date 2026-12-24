"""Responses, streaming and WebSocket passthrough. No retries once a user turn is sent."""

import asyncio
from weakref import WeakKeyDictionary
from hashlib import sha256
from itertools import count
import os
import re
import json
import sys
import time
import gzip
import zlib
import io
import zstandard
import brotli
import aiohttp
from aiohttp import web, WSMsgType
from catalog import PATHS as CATALOG_PATHS

ORIGIN = "http://localhost"
TIMEOUT = aiohttp.ClientTimeout(total=None, connect=8, sock_read=660)
LIMIT = 128 * 1024 * 1024
AFFINITY_LIMIT = 2_000_000
# No admin, authorization callbacks or shell routes on the API listener.
ROUTES = {
    "models": {"GET"},
    "responses": {"POST", "GET"},
    "responses/compact": {"POST"},
    "chat/completions": {"POST"},
    "embeddings": {"POST"},
    "images/generations": {"POST"},
    "images/edits": {"POST"},
    "usage": {"GET"},
    "web_search": {"POST"},
    "files": {"POST"},
    "files/complete": {"POST"},
    "responses/input_tokens": {"POST"},
}
FAST_PREFIXES = ("/fast/v1/", "/fast/backend-api/codex/")
for_api = re.compile(r"^/(v1|backend-api/codex)/([a-z0-9_./-]+)$")
DROP = {
    "host",
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
    "content-length",
    "cookie",
    "authorization",
    "x-api-key",
    "origin",
    "referer",
    "forwarded",
    "x-real-ip",
    "x-openai-authorization",
    "x-inference-authorization",
    "remote-user",
    "x-dual",
    "chatgpt-account-id",
    "openai-organization",
    "openai-project",
}


def headers(request, token=None):
    out = {}
    for name, value in request.headers.items():
        k = name.lower()
        if k in DROP or k.startswith(
            ("cf-", "x-forwarded-", "sec-", "proxy-", "x-auth-", "x-original-", "x-rewrite-")
        ):
            continue
        out[name] = value
    if token:
        out["Authorization"] = "Bearer " + token
    return out


def response_headers(src, ws=False):
    out = {"cache-control": "no-store"}
    for k, v in src.items():
        name = k.lower()
        if name.startswith(("x-codex-", "x-ratelimit-", "openai-")) or name in {
            "x-request-id",
            "retry-after",
            "etag",
            "last-modified",
            "x-models-etag",
            "x-reasoning-included",
        }:
            out[name] = v
        if not ws and name in {
            "content-disposition",
            "content-type",
            "content-encoding",
            "content-language",
        }:
            out[name] = v
    return out


def reject(status, code, message):
    result = web.json_response(
        {"error": {"message": message, "code": code, "type": "gateway_error"}},
        status=status,
        headers={"Cache-Control": "no-store"},
    )
    result["mio_rejection"] = code
    return result


def is_usage(request, path):
    return request.method == "GET" and path in ("/v1/mio/usage", "/fast/v1/mio/usage")


def api_path(path):
    # CC Switch appends /v1/models to any base without a version segment.
    # Resolve only this exact nested path, then apply normal key and scope checks.
    if path in ("/backend-api/codex/v1/models", "/fast/backend-api/codex/v1/models"):
        return "/backend-api/codex/models"
    return path


def valid(request, path):
    path = api_path(path)
    if is_usage(request, path):
        return True
    if path.startswith(FAST_PREFIXES):
        path = path.removeprefix("/fast")
    m = for_api.fullmatch(path)
    if not m or request.method not in ROUTES.get(m[2], ()):
        return False
    if request.method == "GET" and m[2] == "responses":
        return request.headers.get("Upgrade", "").lower() == "websocket"
    return True


def bearer(req):
    kind, _, token = req.headers.get("Authorization", "").partition(" ")
    if kind.lower() != "bearer" or not token.isascii() or len(token) > 512:
        return ""
    return token


async def response_body(req, *, limit=LIMIT):
    """Bound each read, including compressed request bodies used for affinity."""
    data = await req.read()
    encoding = req.headers.get("Content-Encoding", "identity").lower()
    try:
        if encoding == "zstd":
            with zstandard.ZstdDecompressor().stream_reader(data) as stream:
                data = stream.read(limit + 1)
        elif encoding == "gzip":
            with gzip.GzipFile(fileobj=io.BytesIO(data)) as stream:
                data = stream.read(limit + 1)
        elif encoding != "identity":
            return None
        if len(data) > limit:
            if limit < LIMIT:
                return None
            raise web.HTTPRequestEntityTooLarge(max_size=LIMIT, actual_size=len(data))
        body = json.loads(data)
        return body if isinstance(body, dict) else None
    except (ValueError, gzip.BadGzipFile, zlib.error, zstandard.ZstdError, EOFError):
        return None


def priority(body):
    # The Fast endpoint is opt-in. Preserve explicit lower-cost choices.
    if body.get("service_tier") in (None, "auto", "default"):
        body["service_tier"] = "priority"
    return json.dumps(body, separators=(",", ":"), ensure_ascii=False)


class _WsTrace:
    """Opt-in hop diagnostics. Never include payloads, peer IDs or error strings."""

    connections = count(1)
    terminal = re.compile(r'"type"\s*:\s*"(response\.(?:completed|failed|incomplete)|error)"')

    def __init__(self, hop):
        self.hop = hop
        self.number = next(self.connections)
        self.started = time.monotonic()
        self.frames = self.received = self.sent = 0
        self.log("open")

    def log(self, status):
        elapsed = round((time.monotonic() - self.started) * 1000)
        try:
            print(f"ws hop={self.hop} conn={self.number} ms={elapsed} frames={self.frames}"
                  f" received={self.received} sent={self.sent} {status}", file=sys.stderr, flush=True)
        except OSError:
            pass  # A broken diagnostic stream must not interrupt a response.

    @classmethod
    def event(cls, data):
        first = data.startswith('{"type"')
        match = cls.terminal.match(data, 1) if first else cls.terminal.search(data, 0, 512)
        if not match:
            return
        # The broker normally emits type first. Verify a later match belongs
        # to the event itself, not to a nested item.
        if not first:
            try:
                event = json.loads(data)
            except (ValueError, RecursionError):
                return
            if not isinstance(event, dict) or event.get("type") != match[1]:
                return
        return match[1]


async def pipe_frames(src, dest, owner=None, *, fast=False, authorized=None, outbound=None,
                      trace=None, sending=None, receiving=None):
    async for msg in src:
        if authorized and not authorized(established=True):
            return 1008
        if msg.type == WSMsgType.TEXT:
            terminal = _WsTrace.event(msg.data) if trace or receiving else None
            if trace:
                trace.frames += 1
                if terminal:
                    trace.received += 1
                    trace.log("recv=" + terminal)
            if owner:
                owner.frame(msg.data)
            data = msg.data
            # Model/source labels are optional. Never parse a large context
            # again just to find the per-turn identifier.
            if outbound and outbound.session:
                outbound.turn_id = None
            if fast or ((sending or (outbound and outbound.session)) and len(data) < 262144):
                try:
                    frame = json.loads(data)
                except ValueError:
                    if fast:
                        raise
                    frame = None
                if isinstance(frame, dict) and frame.get("type") == "response.create":
                    if sending and frame.get("generate") is not False:
                        sending.start(frame.get("model"))
                    meta = frame.get("client_metadata")
                    if outbound and outbound.session and isinstance(meta, dict):
                        outbound.turn_id = meta.get("turn_id")
                    if fast:
                        data = priority(frame)
            elif sending:
                # Only inspect the type near the start of a large frame.
                # The small response.created event supplies the actual model.
                if '"response.create"' in data[:256]:
                    sending.start()
        elif msg.type == WSMsgType.ERROR:
            raise ConnectionError("WebSocket transport error")
        elif msg.type != WSMsgType.BINARY:
            continue
        try:
            if msg.type == WSMsgType.TEXT:
                await dest.send_str(data)
                if terminal and receiving:
                    receiving.finish()
                if trace and terminal:
                    trace.sent += 1
                    trace.log("sent_event=" + terminal)
            else:
                await dest.send_bytes(msg.data)
        except (TimeoutError, aiohttp.ClientError, ConnectionError):
            if sending or receiving:
                (sending or receiving).interrupted = "upstream" if sending else "downstream"
            raise
    return src.close_code


async def stream_ws(req, client, url, hdrs, owner, fast, tunnel, authorized=None, delegate=False):
    try:
        # ClientWSTimeout does not cover the HTTP upgrade. End this
        # deadline at the 101 so it cannot interrupt a live conversation.
        async with asyncio.timeout(TIMEOUT.connect):
            remote = await client.ws_connect(
                url,
                headers=hdrs,
                # Each connection has its own compression context. Local
                # broker calls skip the extra encode/decode step.
                compress=15 if tunnel else 0,
                autoping=True,
                heartbeat=28,
                max_msg_size=LIMIT,
                timeout=aiohttp.ClientWSTimeout(ws_close=3),
            )
        async with remote:
            if authorized and not authorized():
                return reject(403, "access_changed", "Sharing policy changed")
            # Native Codex offers permessage-deflate. Negotiate it on the
            # public and SSH hops so large tool inputs need less bandwidth.
            compress = bool(tunnel or (owner and owner.ns) or "CF-Ray" in req.headers)
            ws = web.WebSocketResponse(max_msg_size=LIMIT, compress=compress, timeout=3, heartbeat=28)
            ws.headers.update(response_headers(remote._response.headers, ws=True))
            if owner:
                owner.headers(ws.headers)
            await ws.prepare(req)
            trace = None
            if os.environ.get("DUAL_WS_TRACE") == "1":
                trace = _WsTrace("delegate" if delegate else "ssh" if tunnel else "direct")
            activity = req.get("mio_activity")
            pumps = [
                asyncio.create_task(pipe_frames(ws, remote, fast=fast, authorized=authorized,
                                                outbound=owner, sending=activity)),
                asyncio.create_task(pipe_frames(remote, ws, owner, trace=trace, receiving=activity)),
            ]
            ended = "handler"
            try:
                done, _ = await asyncio.wait(pumps, return_when=asyncio.FIRST_COMPLETED)
                ended = "both" if len(done) == 2 else "upstream" if pumps[1] in done else "downstream"
                try:
                    code = next(iter(done)).result() or 1000
                except (ValueError, RecursionError):
                    code = 1007
                except (TimeoutError, aiohttp.ClientError, ConnectionError):
                    # The 101 is committed. Close this WS, never send an
                    # HTTP fallback or replay a partially transmitted turn.
                    code = 1011
                await ws.close(code=1011 if code in {1005, 1006, 1015} else code)
            finally:
                if activity and activity.turns and not activity.interrupted:
                    activity.interrupted = "downstream" if req.transport is None else ended
                if trace:
                    # aiohttp can cancel the handler on downstream disconnect
                    # before wait() returns. Cancelling a reader can add a
                    # synthetic 1006, so take both codes before cleanup.
                    if ended == "handler" and (ws.closed or req.transport is None):
                        ended = "downstream"
                    status = f"ended={ended} upstream_code={remote.close_code} downstream_code={ws.close_code}"
                for task in pumps:
                    task.cancel()
                await asyncio.gather(*pumps, return_exceptions=True)
                if not ws.closed:
                    await ws.close(code=1011)
                if trace:
                    trace.log(status)
            return ws
    except aiohttp.WSServerHandshakeError as exc:
        refusal = reject(
            exc.status if 400 <= exc.status <= 599 else 502,
            "upstream_ws",
            "模型网关拒绝了 WebSocket 连接",
        )
        if exc.headers and "Retry-After" in exc.headers:
            refusal.headers["Retry-After"] = exc.headers["Retry-After"]
        return refusal


# One recent response per representation and content encoding, per live node.
_recent = WeakKeyDictionary()


def catalog_encoding(req):
    # Cloudflare advertises br/gzip to the origin even when the desktop
    # requested zstd. Compress before the slow link, leaving edge negotiation on.
    choices = {}
    for value in req.headers.get("Accept-Encoding", "").lower().split(","):
        coding, _, params = value.strip().partition(";")
        weight = re.search(r"\bq\s*=\s*([0-9.]+)", params)
        if coding.strip() in ("zstd", "br", "gzip"):
            try:
                choices[coding.strip()] = float(weight[1]) if weight else 1
            except ValueError:
                continue
    selected = max(("zstd", "br", "gzip"), key=lambda k: choices.get(k, 0))
    return selected if choices.get(selected, 0) > 0 else None


async def catalog_response(req, client, url, headers):
    # Never skip an upstream GET, including on a warm cache. A revoked
    # credential therefore cannot reuse an earlier successful response.
    # The pinned broker includes a filtered OpenAI-compatible data array
    # alongside the native catalog, including this key's visibility rules.
    compact = req.path.endswith("/codex/v1/models")
    full = req.path.endswith("/codex/models") or bool(req.query.get("client_version"))
    variant = "cc" if compact else "native" if full else "api"
    cache = _recent.setdefault(client, {})
    encoding = catalog_encoding(req)
    previous = cache.get((variant, encoding))
    credential = sha256(headers["Authorization"].encode()).digest()
    out = {k: v for k, v in headers.items() if k.lower() not in ("accept-encoding", "if-none-match")}
    out["Accept-Encoding"] = "zstd"
    if previous and previous[0] == credential:
        out["If-None-Match"] = previous[1]
    else:
        previous = None
    async with client.get(url, headers=out, allow_redirects=False, auto_decompress=False) as res:
        tag = res.headers.get("ETag")
        fields = response_headers(res.headers)
        if tag and tag.startswith('W/"mio-') and res.status in (200, 304):
            # The broker has now authorized this key and hashed its visible
            # catalog. A client revalidating the same copy needs no body.
            fields["cache-control"] = "private, no-cache"
            fields["vary"] = "Authorization, Accept-Encoding"
            if req.headers.get("If-None-Match") == tag:
                return web.Response(status=304, headers=fields)
        if res.status == 304 and previous and tag == previous[1]:
            fields.update(previous[3])
            return web.Response(body=previous[2], headers=fields)
        data = await res.read()
        if fields.get("content-encoding") == "zstd" and (compact or encoding != "zstd"):
            with zstandard.ZstdDecompressor().stream_reader(data) as stream:
                data = stream.read(LIMIT + 1)
            if len(data) > LIMIT:
                return reject(502, "catalog_too_large", "上游模型目录过大")
            del fields["content-encoding"]
        if res.status == 200:
            if compact and "content-encoding" not in fields:
                catalog = json.loads(data)
                if "data" in catalog:
                    data = json.dumps({"object": "list", "data": catalog["data"]},
                                      ensure_ascii=False, separators=(",", ":")).encode()
            if encoding and "content-encoding" not in fields and len(data) > 2048:
                if encoding == "br":
                    data = await asyncio.to_thread(brotli.compress, data, quality=4)
                elif encoding == "gzip":
                    data = await asyncio.to_thread(gzip.compress, data, compresslevel=4)
                else:
                    data = await asyncio.to_thread(zstandard.ZstdCompressor(level=3).compress, data)
                fields["content-encoding"] = encoding
            fields["vary"] = "Authorization, Accept-Encoding"
            if tag and tag.startswith('W/"mio-') and len(data) <= 8 * 1024 * 1024:
                meta = {k: fields[k] for k in ("content-type", "content-encoding", "vary") if k in fields}
                cache[variant, encoding] = (credential, tag, data, meta)
        return web.Response(body=data, status=res.status, headers=fields)


async def relay(req, client, base, path, token=None, admin=False, owner=None, *,
                delegate=False, tunnel=False, authorized=None):
    # Paths are validated before selecting the target. No incoming URL controls the origin.
    path = api_path(path)
    fast = not delegate and path.startswith(FAST_PREFIXES)
    if fast:
        path = path.removeprefix("/fast")
    url = base + path
    if req.rel_url.raw_query_string:
        url += "?" + req.rel_url.raw_query_string
    hdrs = headers(req, token)
    catalog_get = not admin and path in CATALOG_PATHS and req.method == "GET" and "Range" not in req.headers
    upgrading = req.headers.get("Upgrade", "").lower() == "websocket"
    # The account may have been removed while awaiting the broker settings.
    if (catalog_get or upgrading) and authorized and not authorized():
        return reject(403, "access_changed", "Sharing policy changed")
    if catalog_get:
        catalog = await catalog_response(req, client, url, hdrs)
        if owner:
            owner.headers(catalog.headers)
        return catalog
    if req.get("mio_rebased"):
        hdrs = {k: v for k, v in hdrs.items() if k.lower() != "x-codex-turn-state"}
    if upgrading:
        return await stream_ws(req, client, url, hdrs, owner, fast, tunnel, authorized, delegate)
    if not admin and path.endswith(("/responses", "/chat/completions")):
        # Streaming compressors can hold the first event until EOF. The
        # owner also needs its response ID to route a later continuation.
        hdrs = {k: v for k, v in hdrs.items() if k.lower() != "accept-encoding"}
        hdrs["Accept-Encoding"] = "identity"
    rewrite = fast and req.method == "POST" and path in ("/backend-api/codex/responses", "/v1/responses", "/v1/chat/completions")
    # Reuse bounded JSON turns already inspected for affinity. Keep files,
    # unknown lengths and large uploads streaming. Never compress headers.
    pack = (
        tunnel and req.method == "POST"
        and req.content_type == "application/json"
        and 8192 <= (req.content_length or 0) < AFFINITY_LIMIT
        and not req.headers.get("Content-Encoding")
    )
    if not pack and req.can_read_body and (delegate or (not admin and not rewrite and req.content_length is not None)):
        if req.content_length is not None:
            if req.content_length > LIMIT:
                raise web.HTTPRequestEntityTooLarge(max_size=LIMIT, actual_size=req.content_length)
            hdrs["Content-Length"] = str(req.content_length)
        data = req.content.iter_any()
    elif rewrite:
        body = await response_body(req)
        if body is None:
            return reject(400, "invalid_request", "Fast 需要 JSON 请求")
        hdrs = {k: v for k, v in hdrs.items() if k.lower() not in ("content-length", "content-encoding")}
        data = priority(body).encode()
    else:
        data = await req.read() if req.body_exists else None
    if pack or (rewrite and tunnel and 8192 <= len(data) < AFFINITY_LIMIT):
        packed = await asyncio.to_thread(zstandard.ZstdCompressor(level=1).compress, data)
        if len(packed) < len(data):
            hdrs["Content-Encoding"] = "zstd"
            data = packed
    # Reading or packing the body can yield while the grant changes.
    if authorized and not authorized():
        return reject(403, "access_changed", "Sharing policy changed")
    activity = req.get("mio_activity")
    if activity:
        activity.submitted = True
    async with client.request(
        req.method,
        url,
        headers=hdrs,
        data=data,
        allow_redirects=False,
        auto_decompress=False,
        timeout=TIMEOUT,
    ) as res:
        rh = response_headers(res.headers)
        if not admin:
            rh["X-Accel-Buffering"] = "no"
        if res.status == 401 and owner and owner.retry_auth:
            # Keep an explicit auth rejection uncommitted until the router
            # chooses whether to return it. Do not bind its turn state.
            return web.Response(status=res.status, headers=rh, body=await res.read())
        events = res.content_type == "text/event-stream"
        if events and not admin:
            rh["cache-control"] = "no-store, no-transform"
        if owner:
            owner.headers(rh)
            if 200 <= res.status < 300 and not events:
                owner.accepted()
        capture = (
            owner
            and (events or path.endswith("/responses"))
            and 200 <= res.status < 300
            and res.headers.get("Content-Encoding", "identity").lower() == "identity"
        )
        if res.content_length is not None:
            rh["Content-Length"] = str(res.content_length)
        if not admin and res.status == 503 and res.content_type == "application/json":
            raw = await res.read()
            if b'"continuity_owner_policy_conflict"' in raw:
                return reject(409, "mio_continuation_unavailable",
                              "原账号已暂停或不再适用于此任务。请恢复原账号，或重新打开对话并带完整上下文继续。")
            return web.Response(status=res.status, headers=rh, body=raw)
        out = web.StreamResponse(status=res.status, headers=rh)
        await out.prepare(req)
        side = "upstream"
        try:
            async for chunk in res.content.iter_any():
                if capture:
                    owner.first(chunk)
                side = "downstream"
                await out.write(chunk)
                side = "upstream"
        except asyncio.CancelledError:
            if activity and req.transport is None:
                activity.interrupted = "downstream"
            raise
        except (asyncio.TimeoutError, aiohttp.ClientError, ConnectionError):
            if activity:
                activity.interrupted = side
            # Never turn an interrupted SSE stream into a completed response.
            if req.transport:
                req.transport.close()
        else:
            await out.write_eof()
        return out


class ContinuationUnavailable(Exception):
    pass


@web.middleware
async def unavailable(req, handler):
    try:
        return await handler(req)
    except ContinuationUnavailable as error:
        return reject(409, "mio_continuation_unavailable", str(error))
    except (aiohttp.ClientConnectorError, aiohttp.ConnectionTimeoutError):
        if activity := req.get("mio_activity"):
            activity.submitted = False
        return reject(503, "unavailable", "无法连接所选节点")
    except (aiohttp.ClientConnectionError, asyncio.TimeoutError, ConnectionError):
        return reject(503, "unavailable", "所选节点暂不可达。请检查连接或在控制台选择其他来源。")
    except aiohttp.ClientError:
        return reject(502, "upstream_error", "上游请求失败，请检查所选节点。")


def make_app(handler, monitor=None, *, public=False):
    middlewares = [unavailable]
    if monitor:
        middlewares.insert(0, monitor.watch(public=public))
    app = web.Application(
        client_max_size=LIMIT, middlewares=middlewares, handler_args={"auto_decompress": False, "keepalive_timeout": 180}
    )
    app.router.add_route("*", "/{path:.*}", handler)
    return app


async def listen(app, port):
    runner = web.AppRunner(app, access_log=None, shutdown_timeout=6, handler_cancellation=True)
    await runner.setup()
    try:
        await web.TCPSite(runner, "127.0.0.1", port).start()
    except BaseException:
        await runner.cleanup()
        raise
    return runner
