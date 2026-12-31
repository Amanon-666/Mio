"""One stable local API and private workbench. Multiple independently enrolled model nodes."""

import asyncio
from pool import Pool, SourceUnavailable, availability, best, ident, model_routes, ranked, set_account, usage_view
from login import Logins
from contextlib import suppress
from hmac import compare_digest
import json
import os
import re
import secrets
import signal
import sys
import time

from aiohttp import web
import aiohttp
from edge import Edge
from view import StudioView
from access import Sharing, configuration, import_cc
from share_policy import fingerprint, HOST_POLICY
from actions import desktop_action, pair_workspace
from enroll import CLIENT_KEY, STATE, save, save_json
from links import Source, ROOT, REGISTRY, IDENT, STUDIO, hosts, origin, studio_registry
from management import status, local, admin, local_routing, supports_fast
from monitor import Monitor
import routes
from sync_login import sync_login
from catalog import PATHS as CATALOG_PATHS
from transport import api_path, bearer, listen, make_app, reject, relay, valid, is_usage

MAC = sys.platform == "darwin"
PORT = 19420
ASSETS = {
    "/": "index.html",
    "/app.js": "app.js",
    "/appearance.js": "appearance.js",
    "/app.css": "app.css",
    "/downloads/dual-client.zip": "dual-client.zip",
    "/guide.mp4": "dual-guide.mp4",
    "/team-guide.mp4": "mio-team-guide.mp4",
    "/guide.vtt": "guide.vtt",
}
for asset in (
    "characters.css",
    "mio.css",
    "mio.svg",
    "fonts/nunito.woff2",
    "fonts/yuan-regular.woff2",
    "fonts/yuan-medium.woff2",
    "fonts/yuan-bold.woff2",
    "fonts/nunito-OFL.txt",
    "fonts/yuan-OFL.txt",
    *(f"scenes/{name}-{mode}.svg"
      for name in ("mio", "hoshi", "ramune", "houkago", "neon", "sakura", "forest", "paper", "studio")
      for mode in ("light", "dark")),
):
    ASSETS["/arts/" + asset] = "arts/" + asset
# Serve any locally installed private character artwork (e.g. *-chibi.webp)
# without listing private filenames in the public repository.
if (ROOT / "ui/arts").is_dir():
    for _art in (ROOT / "ui/arts").glob("*.webp"):
        if re.fullmatch(r"[a-z0-9][a-z0-9._-]{0,63}\.webp", _art.name):
            ASSETS["/arts/" + _art.name] = "arts/" + _art.name
UI_HEADERS = {
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; frame-src http://127.0.0.1:19421/arts/backdrop.html; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
}


async def cc_state():
    if not (ROOT / "clients/ccswitch.py").exists():
        return "none"
    p = await asyncio.create_subprocess_exec(
        sys.executable,
        "-B",
        str(ROOT / "clients/ccswitch.py"),
        "status",
        stdout=-1,
        stderr=-3,
    )
    out = (await p.communicate())[0].decode()
    if p.returncode:
        return "unknown"
    if "尚未启用" in out:
        return "ready"
    return "active" if "已启用" in out else "none"


async def studio_state():
    pid, registry = await studio_registry()
    online = {h["hostId"] for h in registry["hosts"] if h["online"]} if registry else set()
    return STUDIO if pid else None, online


class Gateway:
    def __init__(self):
        self.nodes = {}
        self.servers = []
        self.pool = Pool() if MAC else None
        self.logins = Logins()
        self.sharing = Sharing(self.nodes, self.pool) if MAC else None
        self.monitor = Monitor(self.nodes, self.sharing) if MAC else None
        self.edge = None
        self.view = StudioView()
        self.control_lock = asyncio.Lock()
        self.client_key = CLIENT_KEY.read_text().strip()
        self.studio_key = STATE / "studio-access.key"
        self.registry = (
            json.loads(REGISTRY.read_text())
            if MAC
            else {
                "selected": "local",
                "sources": [{"id": "local", "name": "本机", "local": True}],
            }
        )
        self.default = self.registry["selected"]
        self.auto = self.registry.get("automatic", False)

    async def add(self, cfg):
        # A user may reuse a deleted source's short name. Bind Studio runs
        # to this registration, independent of account or credential rotation.
        if MAC and "apiRef" not in cfg:
            cfg["apiRef"] = "api-" + secrets.token_hex(16)
        src = Source(cfg)
        try:
            if MAC and (src.local or cfg.get("host")):
                ports = {n.admin_port for n in self.nodes.values()}
                port = cfg.get("port") or next(
                    i for i in range(19430, 19530) if i not in ports
                )
                await admin(src, port)
                cfg["port"] = port
                src.on_connect = self.sharing.connected
                src.on_disconnect = self.disconnected
            src.start()
            self.nodes[src.id] = src
        except BaseException:
            await src.stop()
            raise

    def disconnected(self, src):
        self.view.disconnected(src)
        self.sharing.disconnected(src)

    def store(self):
        self.registry.update(
            selected=self.default,
            automatic=self.auto,
            sources=[s.cfg for s in self.nodes.values()],
        )
        save_json(REGISTRY, self.registry)

    async def run(self):
        for cfg in self.registry["sources"]:
            await self.add(cfg)
        if MAC:
            self.store()
        self.servers.append(await listen(make_app(self.main, self.monitor), PORT))
        if MAC:
            self.servers.append(await listen(make_app(self.studio_only, self.monitor), 19428))
            self.servers.append(await listen(make_app(self.sharing.handle, self.monitor, public=True), 19426))
            await self.sharing.replica_tunnel()
            async with self.sharing.lock:
                await self.sharing.flush()
        elif (STATE / "edge.yml").exists():
            if HOST_POLICY.is_file():
                from hosted import HostedSharing
                self.edge = HostedSharing(self.nodes["local"])
                await self.edge.start()
            else:
                self.edge = Edge(self.nodes["local"])
            self.servers.append(await listen(make_app(self.edge.handle, getattr(self.edge, "monitor", None), public=True), 19426))

    async def stop(self):
        await asyncio.gather(*(r.cleanup() for r in self.servers))
        self.view.disconnected(self.view.source)
        await self.logins.close()
        if self.edge:
            await self.edge.close()
        if self.sharing:
            await self.monitor.close()
            await self.sharing.close()
        await asyncio.gather(*(s.stop() for s in self.nodes.values()))
        if self.pool:
            self.pool.close()

    def device_model(self, body):
        model = body.get("model") or self.registry.get("model", "gpt-6.3-astra")
        available = self.sharing.public_models()
        if self.sharing.standalone and not available:
            raise ValueError("常驻服务器模型列表尚未同步，请稍后重试")
        if (not isinstance(model, str) or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}", model)
                or model in ("codex-auto-review", "gpt-reserve") or (available and model not in available)):
            raise ValueError("请在共享账号可用的模型中选择")
        return model

    def active_device(self, body):
        entry = next((k for k in self.sharing.plan["keys"] if k["id"] == body.get("id")), None)
        if not entry or not entry["active"] or not self.sharing.home:
            raise ValueError("设备已停用或共享入口不可用")
        return entry

    def connection_download(self, body):
        from package import connection_update
        entry = self.active_device(body)
        archive = connection_update(entry["digest"], self.sharing.home.url, entry.get("serviceTier", "default"))
        return web.Response(body=archive, content_type="application/zip",
                            headers={**UI_HEADERS, "Content-Disposition": 'attachment; filename="Mio-Update.zip"'})

    def device_profile(self, body):
        # Only the one-time result dialog has the key. Bind imports to the
        # issuer and credential here, never to a client-supplied address.
        entry = self.active_device(body)
        key = body.get("key")
        if not isinstance(key, str) or not compare_digest(fingerprint(key), entry["digest"]):
            raise ValueError("设备密钥无效或已停用")
        model = self.device_model(body)
        if entry.get("serviceTier") == "fast":
            allowed = self.sharing.public_models(fast=True)
            if model not in allowed:
                raise ValueError("请刷新可用的 Fast 模型")
        return key, entry, model

    def device_download(self, body):
        key, entry, model = self.device_profile(body)
        data = configuration(key, entry, self.sharing.home, model)
        config = "\n".join((
            "OPENAI_BASE_URL=" + data["baseUrl"],
            "OPENAI_API_KEY=" + key,
            "CODEX_BASE_URL=" + data["codexUrl"],
            "MODEL=" + data["model"],
            *(["SERVICE_TIER=fast"] if data["serviceTier"] == "fast" else []),
            "WIRE_API=responses",
        ))
        from package import device_package
        return web.Response(
            body=device_package(config, cc_link=data["ccLink"]),
            content_type="application/zip",
            headers={**UI_HEADERS, "Content-Disposition": 'attachment; filename="Mio-device.zip"'},
        )

    async def handle_control(self, req):
        if req.headers.get("X-Dual") != "1":
            return web.json_response({"error": "仅限控制台"}, status=403)
        action = req.path[9:]
        if req.method == "GET" and action == "ready":
            studio, registered = await studio_state()
            data = {
                "studio": studio,
                "pending": bool(self.sharing.pending),
                "agentPorts": {
                    s.id: s.gateway_port if s.id in registered else None
                    for s in self.nodes.values()
                    if s.cfg.get("agent")
                },
            }
        elif req.method == "GET" and action == "device-ready":
            entry = next((k for k in self.sharing.plan["keys"] if k["id"] == req.query.get("id")), None)
            data = {"pending": not (entry and self.sharing.device_ready(entry))}
        elif req.method == "GET" and action == "studio-served":
            data = self.pool.served(req.query.get("thread"), self.nodes)
        elif req.method == "GET" and action == "studio-route":
            previous = self.pool.find([ident("session", req.query.get("thread"))])
            automatic = self.auto and previous is None
            try:
                choices = await self.pool.choices(self.nodes, self.default, self.auto, previous)
                default_model = self.registry.get("model", "gpt-6.3-astra")
                preferred = model_routes(choices, self.nodes, default_model) if automatic else choices
                chosen = next(iter(preferred), choices[0])
            except ConnectionError:
                return web.json_response({"error": "账号池暂无可用授权", **availability(self.nodes)}, status=503)
            data = {
                "source": chosen,
                "sourceLabel": "自动优选" if automatic else self.nodes[chosen].cfg["name"],
                "defaultModel": default_model,
                "automatic": automatic,
            }
            if previous in self.nodes:
                data["lastSourceLabel"] = self.nodes[previous].cfg["name"]
        elif req.method == "GET" and action == "monitor":
            data = await self.monitor.snapshot(req.query)
        elif req.method == "GET" and action == "status":
            snapshot = list(self.nodes.values())
            preview = req.headers.get("X-Dual-Preview") == "1"
            # Unscoped clients still get the full status. The pool and source
            # pages need neither a CC Switch subprocess nor device usage I/O.
            view = req.headers.get("X-Dual-View")
            check_cc = view not in ("pool", "share")
            recent = not preview and view not in ("pool", "connect")
            rows, cc, (studio, registered), _ = await asyncio.gather(
                asyncio.gather(*(status(s, preview) for s in snapshot)),
                cc_state() if check_cc else asyncio.sleep(0),
                studio_state(),
                self.sharing.recent() if recent else asyncio.sleep(0),
            )
            for row, src in zip(rows, snapshot):
                row["routes"] = routes.describe(src)
                row["sshOnline"] = bool(src.cfg.get("host")) and src.online
                row["execution"] = src.local or bool(src.cfg.get("agent"))
                row["executionOnline"] = src.local or (bool(src.gateway_port) and src.id in registered)
            self.sharing.annotate(rows)
            data = {
                "selected": self.default,
                "model": self.registry.get("model", "gpt-6.3-astra"),
                "sources": rows,
                "studioView": self.view.status(),
                "cc": cc,
                "studio": studio,
                "guide": (ROOT / "ui" / ASSETS["/guide.mp4"]).is_file(),
                "teamGuide": (ROOT / "ui" / ASSETS["/team-guide.mp4"]).is_file(),
                "guideChapters": (ROOT / "ui" / ASSETS["/guide.vtt"]).is_file(),
                "pool": {
                    "pending": [
                        s.cfg["name"]
                        for s in snapshot
                        if s.id in self.sharing.pending and self.sharing.plan["keys"]
                    ],
                    "enabled": self.auto,
                    "preferred": next(iter(model_routes(
                        ranked(rows, self.default), self.nodes, self.registry.get("model"))), best(rows, self.default)),
                    "home": self.sharing.home.id if self.sharing.home else self.default,
                },
            }
        elif req.method == "GET" and action == "hosts":
            data = {"hosts": hosts()}
        elif req.method == "POST" and req.content_type == "application/json":
            try:
                body = await req.json()
                if not isinstance(body, dict):
                    raise ValueError("需要 JSON 对象")
                if action == "routes" and body.get("op") == "test":
                    result = await routes.update(
                        self.nodes.get(str(body.get("id"))), body, self.store
                    )
                    return web.json_response(result, headers=UI_HEADERS)
                if action in ("pick-directory", "launch-terminal", "open-cc"):
                    result = await desktop_action(action, body, self.nodes)
                    return web.json_response(result, headers=UI_HEADERS)
                async with self.control_lock:
                    if action == "device-package":
                        return self.device_download(body)
                    if action == "connection-update":
                        return self.connection_download(body)
                    if action == "import-device-cc":
                        key, entry, model = self.device_profile(body)
                        data = await import_cc(key, model, entry.get("serviceTier", "default"),
                                               entry=entry, origin=self.sharing.home.url)
                    elif action == "local-routing":
                        data = await local_routing(self.nodes.get("mac"), body)
                    elif action == "studio-view":
                        src = self.nodes.get(str(body.get("id", "")))
                        if body.get("enabled") is True:
                            if not src or not src.online or not src.cfg.get("host") or not src.cfg.get("agent"):
                                raise ValueError("请选择已接入工作台的在线 SSH 主机")
                            studio, registered = await studio_state()
                            if not studio or src.id not in registered:
                                raise ValueError("工作台或目标主机尚未在线")
                            await self.view.open(src)
                        elif body.get("enabled") is False:
                            await self.view.close()
                        else:
                            raise ValueError("请选择开启或关闭")
                        data = {"studioView": self.view.status()}
                    elif action == "import-cc":
                        model = body.get("model")
                        if not isinstance(model, str) or not model:
                            raise ValueError("先选一个模型")
                        chosen = await self.pool.resolve(self.nodes, self.default, self.auto, None, model=model)
                        inventory = await status(self.nodes[chosen])
                        tier = body.get("serviceTier", "default")
                        available = inventory["fastModels" if tier == "fast" else "models"]
                        if model not in available or model in ("gpt-reserve", "codex-auto-review"):
                            raise ValueError("请刷新当前来源的可用模型后重试")
                        data = await import_cc(self.client_key, model, tier)
                    elif action == "routes":
                        data = await routes.update(
                            self.nodes.get(str(body.get("id"))), body, self.store
                        )
                    elif action in ("login", "login-status", "login-close", "account"):
                        source = self.nodes.get(str(body.get("id", "")))
                        if not source:
                            raise ValueError("请先选择账号所在的节点")
                        if action == "account":
                            await set_account(
                                source, body.get("account"), body.get("action")
                            )
                            data = {"ok": True}
                        else:
                            data = await self.logins.handle(action, source, body)
                            if data.get("status") == "success":
                                source.invalidate_probe()
                    elif action == "share":
                        source = self.nodes.get(str(body.get("id", "")))
                        if not source:
                            raise ValueError("未找到该来源")
                        await self.sharing.share(
                            source, body.get("account"), body.get("enabled")
                        )
                        data = {"ok": True, "pending": bool(self.sharing.pending)}
                    elif action in ("issue", "revoke"):
                        source = self.nodes.get(str(body.get("id", "")))
                        if not source:
                            raise ValueError("请先选择共享来源")
                        if action == "issue":
                            data = await self.sharing.issue(
                                body.get("name", ""),
                                self.device_model(body),
                                body.get("serviceTier", "default"),
                            )
                        else:
                            await self.sharing.revoke(body.get("keyId"))
                            data = {"ok": True, "pending": bool(self.sharing.pending)}
                    else:
                        await self.change(action, body)
                        data = {"ok": True}
            except ValueError as e:
                return web.json_response({"error": str(e)}, status=400)
            except (RuntimeError, aiohttp.ClientError):
                return web.json_response(
                    {"error": "网关操作失败。请刷新密钥列表，确认节点授权状态。"},
                    status=502,
                )
            except OSError:
                return web.json_response(
                    {"error": "未能保存配置或建立本机连接"}, status=503
                )
        else:
            return web.json_response({"error": "操作不存在"}, status=404)
        return web.json_response(data, headers=UI_HEADERS)

    async def change(self, action, body):
        if action == "auto":
            self.auto = True
            self.store()
            return
        if action in ("copy-key", "copy-invite"):
            value = self.client_key
            if action == "copy-invite":
                key, entry, model = self.device_profile(body)
                value = await self.sharing.create_invite(key, entry, model)
            p = await asyncio.create_subprocess_exec("/usr/bin/pbcopy", stdin=-1)
            await p.communicate(value.encode())
            if p.returncode:
                raise ValueError("无法复制到剪贴板")
            return
        name = body.get("id")
        if not isinstance(name, str) or not IDENT.fullmatch(name):
            raise ValueError("请使用小写字母开头的标识")
        src = self.nodes.get(name)
        if action == "add":
            if src:
                raise ValueError("此标识已经被使用")
            label = str(body.get("name", "")).strip()
            if not label or len(label) > 60:
                raise ValueError("请输入 1 至 60 个字符的名称")
            cfg = {"id": name, "name": label}
            if body.get("host"):
                if body["host"] not in hosts():
                    raise ValueError("请使用已有 SSH 别名")
                cfg.update(host=body["host"])
            else:
                endpoint = str(body.get("url", ""))
                cfg.update(url=origin(endpoint), apiPrefix="/v1")
                token = body.get("key")
                if not isinstance(token, str) or not re.fullmatch(
                    r"[!-~]{12,512}", token
                ):
                    raise ValueError("请输入此网关签发的模型密钥")
                save(STATE / ("source-" + name + ".key"), token + "\n")
            await self.add(cfg)
        elif not src:
            raise ValueError("未找到模型来源")
        elif action == "pair":
            await pair_workspace(src)
        elif action == "select":
            checked = await status(src)
            if checked.get("loading"):
                raise ValueError("正在检查模型服务，请稍后再试")
            if not checked["online"]:
                raise ValueError("该来源暂时不可用")
            self.default = name
            self.auto = False
        elif action == "remove":
            if (
                src.cfg.get("publish")
                or self.sharing.plan["members"].get(name)
                or name in self.sharing.pending
            ):
                raise ValueError("请先迁移公网入口或关闭该来源的共享授权")
            if src.local or name == self.default:
                raise ValueError("不可移除本机或当前默认来源")
            self.view.disconnected(src)
            del self.nodes[name]
            await src.stop()
            if src.cfg.get("agent"):
                directory = STATE / "studio/agents"
                if not (directory / (name + ".binding")).exists():
                    (directory / (name + ".retired")).touch(mode=0o600)
                for suffix in (".token", ".key"):
                    (directory / (name + suffix)).unlink(missing_ok=True)
            src.keyfile.unlink(missing_ok=True)
            self.pool.forget(name)
        elif action == "reconnect":
            # Re-probe both endpoints on refresh without dropping multiplexed terminals.
            if not src.status_probe or src.status_probe.done():
                src.invalidate_probe()
            src.reconnect()
            return
        else:
            raise ValueError("不支持的操作")
        self.store()

    async def main(self, req):
        if MAC and (req.path in ASSETS or req.path.startswith("/control/")):
            if not local(req, PORT):
                return reject(403, "forbidden", "仅限本机")
            if req.path.startswith("/control/"):
                return await self.handle_control(req)
            if req.method in ("GET", "HEAD"):
                path = ROOT / "ui" / ASSETS[req.path]
                if not path.is_file():
                    raise web.HTTPNotFound()
                headers = UI_HEADERS
                if req.path.startswith("/arts/") and path.suffix in (".webp", ".svg", ".woff2"):
                    # FileResponse supplies ETag and revalidates before serving.
                    headers = {**UI_HEADERS, "Cache-Control": "private, no-cache"}
                return web.FileResponse(path, headers=headers)
        return await self.model(req, self.client_key)

    async def studio_only(self, req):
        supplied = bearer(req)
        if supplied.startswith("mio."):
            name = supplied.split(".", 2)[1]
            src = self.nodes.get(name)
            if not src or not src.cfg.get("paired") or not src.online:
                return reject(403, "forbidden", "工作台主机尚未连接")
            key = STATE / "studio/agents" / (name + ".key")
            if not key.is_file():
                return reject(403, "forbidden", "未配置工作台主机密钥")
            return await self.model(req, key.read_text().strip())
        if not self.studio_key.exists():
            return reject(403, "forbidden", "未配置调用权限")
        return await self.model(req, self.studio_key.read_text().strip())

    async def merged_catalog(self, req, nodes):
        """Fetch the eligible sources' catalogs within the Studio read budget."""
        deadline = asyncio.get_running_loop().time() + 4
        try:
            eligible = await self.pool.choices(nodes, self.default, True, None)
        except ConnectionError:
            return None
        # Each part is parsed here, so ask for plain, complete bodies.
        plain = req.clone(headers={k: v for k, v in req.headers.items()
                                   if k.lower() not in ("accept-encoding", "if-none-match")})
        path = api_path(req.rel_url.raw_path)

        async def read(src):
            started, master, before = time.monotonic(), src.proc, src.catalog
            async with asyncio.timeout_at(deadline):
                client, base = src.address()
                target = path.replace("/backend-api/codex/", "/v1/", 1) if src.cfg.get("apiPrefix") == "/v1" else path
                part = await relay(plain, client, base, target, src.token(), tunnel=not src.local and client is src.client)
            if part.status != 200 or self.nodes.get(src.id) is not src or src.proc is not master:
                return None
            doc = json.loads(part.body)
            if not isinstance(doc, dict):
                return None
            lists = {field: rows for field in ("models", "data") if isinstance(rows := doc.get(field), list)}
            if path == "/backend-api/codex/models" and lists and src.catalog is before:
                names = {row["id"] for row in lists.get("data", ()) if row.get("id")}
                names.update(row["slug"] for row in lists.get("models", ())
                             if row.get("slug") and row.get("visibility") != "hide" and not row.get("hidden"))
                fast = [row["id"] for row in lists.get("data", ()) if row.get("id") and supports_fast(row)]
                src.catalog = (time.monotonic() + 300, sorted(names), max(1, round(1000 * (time.monotonic() - started))), fast)
                src.seen_models = frozenset(names)
            return lists

        # Prefer the selected source's catalog order for the default model.
        # Keep the remaining order steady as quotas change.
        order = [src for name, src in nodes.items() if name in eligible]
        order.sort(key=lambda src: src.id != self.default)
        parts = await asyncio.gather(*(read(src) for src in order), return_exceptions=True)
        merged = {}
        for part in parts:
            if not isinstance(part, dict):
                continue
            for field, rows in part.items():
                unique = merged.setdefault(field, {})
                for row in rows:
                    name = row.get("slug") or row.get("id")
                    if not name:
                        continue
                    prior = unique.get(name)
                    if prior is None or (prior.get("visibility") == "hide" and row.get("visibility") != "hide"):
                        unique[name] = row
        if not merged:
            return None
        result = {field: list(rows.values()) for field, rows in merged.items()}
        if "data" in result:
            result["object"] = "list"
        return web.json_response(result, headers={"Cache-Control": "private, no-cache"})

    async def model(self, req, key):
        path = req.rel_url.raw_path
        fixed = None
        if path.startswith("/n/"):
            _, _, fixed, rest = (
                path.split("/", 3) if path.count("/") >= 3 else ("", "", "", "")
            )
            path = "/" + rest
        path = api_path(path)
        if not valid(req, path):
            return reject(404, "not_found", "Unknown API route")
        if not key or not compare_digest(bearer(req), key):
            return reject(401, "invalid_api_key", "请输入此客户端的网关密钥")
        if is_usage(req, path):
            if not self.pool or key != self.client_key:
                return reject(403, "forbidden", "仅限本机客户端")
            return await usage_view(self.nodes)
        nodes = self.nodes.copy()

        async def send(name, owner):
            if activity := req.get("mio_activity"):
                activity.source = name
            src = nodes.get(name)
            if not src or self.nodes.get(name) is not src:
                return reject(404, "unknown_node", "来源不存在")
            try:
                client, base = src.address()
                token = src.token()
            except OSError as exc:
                raise SourceUnavailable("来源暂不可用") from exc
            if not token:
                raise SourceUnavailable("来源未配置调用权限")
            target = path.replace("/backend-api/codex/", "/v1/", 1) if src.cfg.get("apiPrefix") == "/v1" else path
            return await relay(req, client, base, target, token, owner=owner,
                               tunnel=not src.local and client is src.client)

        if fixed is not None and re.fullmatch(r"api-[a-f0-9]{32}", fixed):
            if not self.pool or key != self.client_key:
                return reject(403, "forbidden", "仅限本机工作台")
            name = next((s.id for s in self.nodes.values() if s.cfg.get("apiRef") == fixed), None)
        elif fixed is not None:
            name = fixed
        elif self.pool:
            if (self.auto and len(nodes) > 1 and path in CATALOG_PATHS and "Range" not in req.headers):
                merged = await self.merged_catalog(req, nodes)
                if merged is not None:
                    return merged
            return await self.pool.forward(req, nodes, self.default, self.auto, send)
        else:
            name = self.default
        owner = await self.pool.fixed_owner(req, name) if self.pool and name in nodes else None
        return await send(name, owner)


async def main():
    os.umask(0o077)
    stop = asyncio.Event()
    for sig in (signal.SIGTERM, signal.SIGINT):
        asyncio.get_running_loop().add_signal_handler(sig, stop.set)
    gateway = Gateway()
    sync = asyncio.create_task(sync_login())
    try:
        await gateway.run()
        await stop.wait()
    finally:
        sync.cancel()
        with suppress(asyncio.CancelledError):
            await sync
        await gateway.stop()


if __name__ == "__main__":
    asyncio.run(main())
