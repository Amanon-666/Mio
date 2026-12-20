"""Public model ingress. Public API keys only reach explicitly shared accounts."""

from hmac import compare_digest
import json
import aiohttp
from enroll import api
from share_policy import POLICY, PEER, fingerprint
from transport import ORIGIN, TIMEOUT, bearer, reject, relay, valid, is_usage
from pool import usage_view


async def guarded(req, client, path, token, owner=None):
    settings = await api(client, "GET", "/api/settings")
    if not settings.get("apiKeyAuthEnabled"):
        return reject(503, "unavailable", "API access is disabled")
    return await relay(req, client, ORIGIN, path, token, owner=owner)


class Edge:
    def __init__(self, source):
        self.source = source
        self.peer = aiohttp.ClientSession(
            connector=aiohttp.UnixConnector(path=str(PEER)),
            cookie_jar=aiohttp.DummyCookieJar(),
            timeout=TIMEOUT,
            trust_env=False,
            auto_decompress=False,
        )

    async def close(self):
        await self.peer.close()

    async def handle(self, req):
        path = req.rel_url.raw_path
        if not valid(req, path):
            return reject(404, "not_found", "Unknown API route")
        token = bearer(req)
        denied = reject(401, "invalid_api_key", "A valid client API key is required")
        if not token or not POLICY.exists():
            return denied
        policy = json.loads(POLICY.read_text())
        digest = fingerprint(token)
        # The paired machine's own key remains valid over HTTPS during SSH reconnect.
        if compare_digest(digest, policy["private"]):
            return await guarded(req, self.source.client, path, token)
        if digest not in policy["clients"]:
            return denied
        entry = policy["clients"][digest]
        if policy.get("delegate") and PEER.is_socket():
            try:
                # Only a failure to open the socket may select the local replica.
                # Do not replay a request whose first bytes have already left.
                return await relay(req, self.peer, ORIGIN, path, token)
            except aiohttp.ClientConnectorError:
                pass
        if not entry:
            return reject(503, "no_shared_account", "No connected shared account")
        if is_usage(req, path):
            scope = policy.get("usageScopes", {}).get(digest, [])
            return await usage_view({self.source.id: self.source}, {self.source.id: scope})
        return await guarded(req, self.source.client, path, entry)
