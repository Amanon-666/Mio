"""Public model ingress. Public API keys only reach explicitly shared accounts."""

import asyncio
from hmac import compare_digest
import json
import aiohttp
from enroll import api
from share_policy import POLICY, PEER, fingerprint
from transport import ORIGIN, TIMEOUT, bearer, reject, relay, valid, is_usage
from pool import usage_view


async def guarded(req, client, path, token, owner=None, *, tunnel=False):
    async with asyncio.timeout(TIMEOUT.connect):
        settings = await api(client, "GET", "/api/settings")
    if not settings.get("apiKeyAuthEnabled"):
        return reject(503, "unavailable", "API access is disabled")
    return await relay(req, client, ORIGIN, path, token, owner=owner, tunnel=tunnel)


class Edge:
    def __init__(self, source):
        self.source = source
        self.peer = aiohttp.ClientSession(
            connector=aiohttp.UnixConnector(path=str(PEER), keepalive_timeout=60),
            cookie_jar=aiohttp.DummyCookieJar(),
            timeout=TIMEOUT,
            trust_env=False,
            auto_decompress=False,
        )

    async def close(self):
        await self.peer.close()

    async def handle(self, req):
        path = req.rel_url.raw_path
        panel = path == "/v1/mio/accounts" and req.method in ("GET", "POST")
        if not panel and not valid(req, path):
            return reject(404, "not_found", "Unknown API route")
        token = bearer(req)
        denied = reject(401, "invalid_api_key", "A valid client API key is required")
        if not token or not POLICY.exists():
            return denied
        policy = json.loads(POLICY.read_text())
        digest = fingerprint(token)
        # The paired machine's own key remains valid over HTTPS during SSH reconnect.
        if not panel and compare_digest(digest, policy["private"]):
            return await guarded(req, self.source.client, path, token)
        if digest not in policy["clients"]:
            return denied
        entry = policy["clients"][digest]
        if (panel or policy.get("delegate")) and PEER.is_socket():
            try:
                # Only a failure to open the socket may select the local replica.
                # Do not replay a request whose first bytes have already left.
                # Older controllers do not recover response ownership from
                # compressed bodies. Wait for this controller's capability.
                return await relay(req, self.peer, ORIGIN, path, token, delegate=True,
                                   tunnel=policy.get("zstdForwarding", False))
            except aiohttp.ClientConnectorError:
                pass
        if panel or digest in policy.get("fixed", []):
            return reject(503, "controller_offline", "账号选择服务离线，未改用其他账号")
        if not entry:
            return reject(503, "no_shared_account", "No connected shared account")
        if is_usage(req, path):
            scope = policy.get("usageScopes", {}).get(digest, [])
            return await usage_view({self.source.id: self.source}, {self.source.id: scope})
        return await guarded(req, self.source.client, path, entry)
