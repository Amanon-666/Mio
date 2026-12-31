"""Run public sharing on the publishing machine, even with the controller asleep."""

from hmac import compare_digest
import json
import asyncio
import aiohttp

from aiohttp import web
from access import Sharing
from enroll import save_json
from pool import Pool
from monitor import Monitor
from share_policy import HOST_SOCKET, HOST_POLICY, fingerprint


class HostedSharing(Sharing):
    def __init__(self, source):
        source.cfg["publish"] = True
        super().__init__({source.id: source}, Pool())
        self.plan = json.loads(HOST_POLICY.read_text())
        source.url = self.plan["origin"]
        self.bridge_ready = True
        self.monitor = Monitor(self.nodes, self)

    def is_owner(self, token):
        return compare_digest(fingerprint(token), self.plan["private"])

    def save(self):
        save_json(HOST_POLICY, self.plan)

    async def start(self):
        # Only the owning OS user can reach the control socket. Never mount
        # these routes on the public or Tailscale listener.
        app = web.Application()
        app.router.add_post("/policy", self.update)
        app.router.add_post("/invite", self.invite)
        app.router.add_get("/activity", self.activity)
        self.control = web.AppRunner(app, access_log=None, handler_cancellation=True)
        await self.control.setup()
        if HOST_SOCKET.is_socket():
            HOST_SOCKET.unlink(missing_ok=True)
        await web.UnixSite(self.control, str(HOST_SOCKET)).start()

    async def activity(self, request):
        monitor = self.monitor
        if request.query.get("after") == str(monitor.revision):
            try:
                await asyncio.wait_for(monitor.changed.wait(), 14)
            except TimeoutError:
                pass
        connections = None
        try:
            async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=.5)) as session:
                async with session.get("http://127.0.0.1:19427/ready", allow_redirects=False) as r:
                    connections = (await r.json(content_type=None)).get("readyConnections")
        except (TimeoutError, aiohttp.ClientError, ValueError):
            pass  # The private endpoint remains usable without the tunnel.
        return web.json_response(dict(
            revision=monitor.revision, connections=connections,
            active=[dict(turn, device=a.device, transport=a.transport)
                    for a in monitor.live for turn in a.turns],
            rejected=list(monitor.rejected), interruption=monitor.interruption))

    async def update(self, request):
        plan = await request.json()
        async with self.lock:
            # Device choices belong to this server. A controller reconnect
            # must not reset them, or re-enable a previously removed grant.
            previous = {item["digest"]: item for item in self.plan["keys"]}
            for item in plan["keys"]:
                old = previous.pop(item["digest"], None)
                if old and old["tokens"] == item["tokens"]:
                    for field in ("choice", "pins"):
                        if field in old:
                            item[field] = old[field]
            save_json(HOST_POLICY, plan)
            for old in previous.values():
                self.invites.forget(old["id"])
            self.plan = plan
            self.home.url = plan["origin"]
        return web.json_response({"ok": True})

    async def invite(self, request):
        try:
            data = await request.json()
        except ValueError as exc:
            raise web.HTTPBadRequest() from exc
        if not isinstance(data, dict) or not isinstance(data.get("key"), str) or not isinstance(data.get("model"), str):
            raise web.HTTPBadRequest()
        digest = fingerprint(data["key"])
        entry = next((k for k in self.plan["keys"] if k["digest"] == digest and k["tokens"]), None)
        if not entry:
            raise web.HTTPConflict()
        link = self.invites.create(self.home.url, data["key"], entry, data["model"])
        return web.json_response({"link": link})

    async def close(self):
        await self.control.cleanup()
        if HOST_SOCKET.is_socket():
            HOST_SOCKET.unlink(missing_ok=True)
        self.pool.close()
        await super().close()
