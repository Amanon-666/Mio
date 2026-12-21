"""Revalidate the native model catalog before reusing it across an SSH hop."""

import asyncio
from hashlib import sha256
from starlette.datastructures import Headers, MutableHeaders
import zstandard

PATHS = {"/v1/models", "/backend-api/codex/models"}


class CatalogEncoding:
    """Only the two pinned non-streaming JSON endpoints use this encoding."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope["method"] != "GET" or scope["path"] not in PATHS:
            return await self.app(scope, receive, send)
        request = Headers(scope=scope)
        if request.get("accept-encoding") != "zstd" or "range" in request:
            return await self.app(scope, receive, send)

        start = None
        chunks = []

        async def encode(event):
            nonlocal start
            if event["type"] == "http.response.start" and event["status"] == 200 and "content-encoding" not in Headers(scope=event):
                start = event
                return
            if start is not None:
                # A JSONResponse can arrive as data followed by an empty
                # final frame after passing through the upstream middleware.
                chunks.append(event["body"])
                if event.get("more_body"):
                    return
                headers = MutableHeaders(scope=start)
                # The upstream checked the credential and built THIS key's
                # visible models before we compare representations.
                body = b"".join(chunks)
                tag = 'W/"mio-' + sha256(body).hexdigest() + '"'
                headers["etag"] = tag
                headers.add_vary_header("Accept-Encoding")
                if request.get("if-none-match") == tag:
                    start["status"] = 304
                    del headers["content-length"]
                    event["body"] = b""
                else:
                    event["body"] = await asyncio.to_thread(zstandard.ZstdCompressor(level=3).compress, body)
                    headers["content-encoding"] = "zstd"
                    headers["content-length"] = str(len(event["body"]))
                await send(start)
                start = None
            await send(event)

        await self.app(scope, receive, encode)
