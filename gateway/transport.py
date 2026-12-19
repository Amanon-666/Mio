"""Responses, streaming and WebSocket passthrough. No retries once a user turn is sent."""

import asyncio
import re
import aiohttp
from aiohttp import web, WSMsgType

ORIGIN = "http://localhost"
TIMEOUT = aiohttp.ClientTimeout(total=None, sock_connect=8, sock_read=660)
LIMIT = 128 * 1024 * 1024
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
    return web.json_response(
        {"error": {"message": message, "code": code, "type": "gateway_error"}},
        status=status,
        headers={"Cache-Control": "no-store"},
    )


def valid(request, path):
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


async def pipe_frames(src, dest, owner=None):
    async for msg in src:
        if msg.type == WSMsgType.TEXT:
            if owner:
                owner.frame(msg.data)
            await dest.send_str(msg.data)
        elif msg.type == WSMsgType.BINARY:
            await dest.send_bytes(msg.data)
        elif msg.type == WSMsgType.ERROR:
            raise ConnectionError("WebSocket transport error")
    return src.close_code


async def stream_ws(req, client, url, hdrs, owner):
    try:
        async with client.ws_connect(
            url,
            headers=hdrs,
            autoping=True,
            heartbeat=28,
            max_msg_size=LIMIT,
            timeout=aiohttp.ClientWSTimeout(ws_close=3),
        ) as remote:
            ws = web.WebSocketResponse(max_msg_size=LIMIT, compress=False, timeout=3, heartbeat=28)
            ws.headers.update(response_headers(remote._response.headers, ws=True))
            if owner:
                owner.headers(ws.headers)
            await ws.prepare(req)
            pumps = [
                asyncio.create_task(pipe_frames(ws, remote)),
                asyncio.create_task(pipe_frames(remote, ws, owner)),
            ]
            try:
                done, _ = await asyncio.wait(pumps, return_when=asyncio.FIRST_COMPLETED)
                code = next(iter(done)).result() or 1000
                if code in {1005, 1006, 1015}:
                    code = 1011
                await ws.close(code=code)
            finally:
                for task in pumps:
                    task.cancel()
                await asyncio.gather(*pumps, return_exceptions=True)
                if not ws.closed:
                    await ws.close(code=1011)
            return ws
    except aiohttp.WSServerHandshakeError as exc:
        return reject(
            exc.status if 400 <= exc.status <= 599 else 502,
            "upstream_ws",
            "模型网关拒绝了 WebSocket 连接",
        )


async def relay(req, client, base, path, token=None, admin=False, owner=None):
    # Paths are validated before selecting the target. No incoming URL controls the origin.
    url = base + path
    if req.rel_url.raw_query_string:
        url += "?" + req.rel_url.raw_query_string
    hdrs = headers(req, token)
    if req.headers.get("Upgrade", "").lower() == "websocket":
        return await stream_ws(req, client, url, hdrs, owner)
    data = await req.read() if req.body_exists else None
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
        if owner:
            owner.headers(rh)
        capture = (
            owner
            and path.endswith("/responses")
            and res.status == 200
            and not res.headers.get("Content-Encoding")
        )
        if res.content_length is not None:
            rh["Content-Length"] = str(res.content_length)
        out = web.StreamResponse(status=res.status, headers=rh)
        await out.prepare(req)
        try:
            async for chunk in res.content.iter_any():
                if capture:
                    owner.first(chunk)
                await out.write(chunk)
        except (asyncio.TimeoutError, aiohttp.ClientError, ConnectionError):
            # Never turn an interrupted SSE stream into a completed response.
            if req.transport:
                req.transport.close()
        else:
            await out.write_eof()
        return out


@web.middleware
async def unavailable(req, handler):
    try:
        return await handler(req)
    except (aiohttp.ClientConnectionError, asyncio.TimeoutError, ConnectionError):
        return reject(503, "unavailable", "所选节点暂不可达。请检查连接或在控制台选择其他来源。")
    except aiohttp.ClientError:
        return reject(502, "upstream_error", "上游请求失败，请检查所选节点。")


def make_app(handler):
    app = web.Application(
        client_max_size=LIMIT, middlewares=[unavailable], handler_args={"auto_decompress": False}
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
