"""Public model ingress. Public API keys only reach explicitly shared accounts."""

import asyncio
from hmac import compare_digest
import json
import aiohttp
from enroll import api
import invitations
from node import GUARD_PREFIX
from share_policy import POLICY, PEER, fingerprint
from transport import ORIGIN, TIMEOUT, bearer, reject, relay, valid, is_usage
from pool import usage_view


async def guarded(req, source, path, token, owner=None, *, tunnel=False, authorized=None):
    client = source.client
    # A namespace unknown to older brokers fails closed even if the broker
    # is rolled back while its authenticated SSH master remains connected.
    if source.shared_guard:
        return await relay(req, client, ORIGIN + GUARD_PREFIX, path, token,
                           owner=owner, tunnel=tunnel, authorized=authorized)
    async with asyncio.timeout(TIMEOUT.connect):
        settings = await api(client, "GET", "/api/settings")
    if not settings.get("apiKeyAuthEnabled"):
        return reject(503, "unavailable", "API access is disabled")
    return await relay(req, client, ORIGIN, path, token, owner=owner, tunnel=tunnel, authorized=authorized)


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
        if path == invitations.PATH and req.method == "GET":
            return invitations.landing()
        if path == invitations.PATH and req.method == "POST":
            if not PEER.is_socket():
                return reject(503, "controller_offline", "请在签发设备在线时重试")
            return await relay(req, self.peer, ORIGIN, path, bearer(req), delegate=True)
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
            return await guarded(req, self.source, path, token)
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
        scope = policy.get("usageScopes", {}).get(digest, [])
        if is_usage(req, path):
            return await usage_view({self.source.id: self.source}, {self.source.id: scope})

        def authorized(established=False):
            # The local replica can keep serving a socket across policy updates.
            if not POLICY.is_file():
                return False
            current = json.loads(POLICY.read_text())
            return (current["clients"].get(digest) == entry
                    and current.get("usageScopes", {}).get(digest, []) == scope
                    and (established or digest not in current.get("fixed", ())))

        return await guarded(req, self.source, path, entry, authorized=authorized)
