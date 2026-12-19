"""Owner-initiated logins on a local or SSH-forwarded codex-lb Unix socket."""

import asyncio
from dataclasses import dataclass
from hmac import compare_digest
import logging
import socket
from urllib.parse import parse_qs, urlencode

import aiohttp
from aiohttp import web

from enroll import api
from links import Source


# Pinned by codex-lb in app/core/config/settings.py.
PORT = 1455
PATH = "/auth/callback"
AUTH = "https://auth.openai.com"
BUSY = "本机登录回调端口已被占用。请完成已有登录或改用设备码。"
EXPIRED = "登录已过期或已关闭，请重新发起。"
FAILED = "未能完成授权，请重新登录。"


@dataclass
class Flow:
    src: Source
    id: str
    method: str
    timer: asyncio.TimerHandle
    runner: web.AppRunner | None = None
    status: str = "pending"
    claimed: bool = False


async def _request(src, method, path, **kwargs):
    # Never fall back to a public model URL for owner operations.
    if not src.online or not (src.local or src.cfg.get("host")):
        raise ValueError("请先通过 SSH 连接该节点，公网模型接口不能管理登录。")
    try:
        async with asyncio.timeout(40):
            return await api(src.client, method, "/api/oauth/" + path, **kwargs)
    except (aiohttp.ClientError, RuntimeError, OSError, ValueError):
        raise ValueError("登录服务暂不可用，请检查节点连接和登录方式。") from None


def _reply(text, status=200):
    return web.Response(
        text=text,
        status=status,
        headers={
            "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer",
            "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
        },
    )


class Logins:
    def __init__(self):
        self.flows = {}
        self.stopping = set()

    def _stop_listener(self, flow):
        if flow.runner:
            # The active callback must finish its response before runner cleanup.
            task = asyncio.create_task(flow.runner.cleanup())
            self.stopping.add(task)
            task.add_done_callback(self.stopping.discard)
            flow.runner = None

    def _forget(self, key):
        flow = self.flows.pop(key, None)
        if flow:
            flow.timer.cancel()
            self._stop_listener(flow)

    async def close(self):
        for key in list(self.flows):
            self._forget(key)
        await asyncio.gather(*self.stopping)

    async def handle(self, action: str, src: Source, body: dict) -> dict:
        if body.get("id") != src.id:
            raise ValueError("登录节点不匹配。")
        if action == "login":
            return await self._start(src, body.get("method"))
        if action not in ("login-status", "login-close") or not isinstance(body.get("flow"), str):
            raise ValueError("无效的登录操作。")
        key = (src.id, body["flow"])
        flow = self.flows.get(key)
        if not flow or flow.src is not src:
            return {"ok": True} if action == "login-close" else {"status": "error", "message": EXPIRED}
        if action == "login-close":
            self._forget(key)
            await asyncio.gather(*self.stopping)
            return {"ok": True}
        if flow.status == "pending" and not flow.claimed:
            result = await _request(src, "GET", "status", params={"flowId": flow.id})
            if result["status"] in ("success", "error"):
                flow.status = result["status"]
                self._stop_listener(flow)
        if flow.status == "success":
            src.cache = src.quota = src.catalog = None
        if flow.status == "error":
            return {"status": "error", "message": FAILED}
        return {"status": flow.status}

    async def _start(self, src, method):
        if method not in ("browser", "device"):
            raise ValueError("请选择浏览器或设备码登录。")
        listener = None
        try:
            if method == "browser":
                # Upstream can return a browser URL even when its bind failed.
                # Reserve the port for the SSH bridge, but leave it to local codex-lb.
                listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
                listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                try:
                    listener.bind(("127.0.0.1", PORT))
                except OSError:
                    raise ValueError(BUSY) from None
                if src.local:
                    listener.close()
                    listener = None
            data = await _request(src, "POST", "start", json={"forceMethod": method})
            flow_id, actual = data.get("flowId"), data.get("method")
            if not flow_id or actual not in ("browser", "device"):
                raise ValueError(FAILED)
            ttl = data.get("expiresInSeconds") or 900
            result = {"flow": flow_id, "method": actual, "expiresIn": ttl}
            if actual == "browser":
                url = data.get("authorizationUrl") or ""
                endpoint, _, query = url.partition("?")
                params = parse_qs(query, keep_blank_values=True)
                redirect = data.get("callbackUrl")
                states = params.get("state", [])
                if (
                    endpoint != AUTH + "/oauth/authorize"
                    or redirect
                    not in (f"http://localhost:{PORT}{PATH}", f"http://127.0.0.1:{PORT}{PATH}")
                    or params.get("redirect_uri") != [redirect]
                    or len(states) != 1
                    or not states[0]
                    or not states[0].isascii()
                    or method != "browser"
                ):
                    raise ValueError("登录地址或回调地址不匹配，请改用设备码。")
                result["url"] = url
            else:
                if data.get("verificationUrl") != AUTH + "/codex/device" or not data.get("userCode"):
                    raise ValueError(FAILED)
                result.update(url=data["verificationUrl"], code=data["userCode"])
                # codex-lb starts its own poller and supersedes older device codes.
                for k, previous in list(self.flows.items()):
                    if previous.src is src and previous.method == "device":
                        self._forget(k)
            key = (src.id, flow_id)
            timer = asyncio.get_running_loop().call_later(ttl, self._forget, key)
            flow = self.flows[key] = Flow(src, flow_id, actual, timer)
            if actual == "browser" and listener:
                try:
                    await self._bridge(flow, listener, redirect, states[0])
                except BaseException:
                    self._forget(key)
                    raise
                listener = None  # now owned by the aiohttp site
            return result
        finally:
            if listener:
                listener.close()

    async def _bridge(self, flow, listener, redirect, state):
        async def callback(req):
            q = req.query
            states = q.getall("state", [])
            fields = [(k, v) for k, v in q.items() if k in ("code", "error")]
            if (
                req.host not in (f"localhost:{PORT}", f"127.0.0.1:{PORT}")
                or req.raw_path.partition("?")[0] != PATH
                or len(states) != 1
                or not states[0].isascii()
                or not compare_digest(state, states[0])
                or len(fields) != 1
                or not fields[0][1]
                or flow.claimed
                or flow.status != "pending"
                or self.flows.get((flow.src.id, flow.id)) is not flow
            ):
                return _reply("无效或已使用的登录回调。", 400)
            flow.claimed = True
            url = redirect + "?" + urlencode([("state", state), fields[0]])
            try:
                result = await _request(
                    flow.src, "POST", "manual-callback", json={"flowId": flow.id, "callbackUrl": url}
                )
                flow.status = "success" if result["status"] == "success" else "error"
            except ValueError:
                flow.status = "error"
            finally:
                self._stop_listener(flow)
            if flow.status == "success":
                flow.src.cache = flow.src.quota = flow.src.catalog = None
                return _reply("登录成功。可关闭此页并返回 Dual 控制台。")
            return _reply(FAILED, 400)

        # Callback query strings contain a single-use code, even on malformed requests.
        quiet = logging.Logger("dual.oauth", logging.CRITICAL + 1)
        app = web.Application(logger=quiet, handler_args={"logger": quiet})
        app.router.add_get(PATH, callback, allow_head=False)
        flow.runner = web.AppRunner(app, access_log=None, shutdown_timeout=5)
        await flow.runner.setup()
        await web.SockSite(flow.runner, listener).start()
