"""Local-only origin checks and per-node status/management endpoints."""

import asyncio
import json
import time
import aiohttp
from enroll import STATE, api, save_json
from pool import accounts
from transport import ORIGIN, relay, reject, listen, make_app


def local(req, port):
    host = f"127.0.0.1:{port}"
    if req.host != host or req.headers.get("Origin", "http://" + host) != "http://" + host:
        return False
    site = req.headers.get("Sec-Fetch-Site")
    if site in ("same-origin", None):
        return True
    # Direct user navigation and the link from the launcher may open the UI.
    return (
        req.method == "GET"
        and req.headers.get("Sec-Fetch-Mode") == "navigate"
        and req.headers.get("Sec-Fetch-Dest") == "document"
        and site in ("none", "same-site")
        and not req.path.startswith("/api/")
    )


async def admin(source, port):
    async def handle(req):
        if not local(req, port):
            return reject(403, "forbidden", "只允许本机管理")
        if not source.online:
            return reject(503, "offline", "需要 SSH 私有连接")
        path = req.rel_url.raw_path
        if req.path.startswith("/api/") and (
            req.headers.get("Sec-Fetch-Site") != "same-origin"
            or "/export/" in req.path
            or req.path.startswith("/api/backup")
        ):
            return reject(403, "forbidden", "请从本机账号管理页访问，禁止导出登录凭据")
        if req.method not in ("GET", "HEAD") and req.headers.get("Origin") != f"http://127.0.0.1:{port}":
            return reject(403, "forbidden", "只能通过管理页面更改设置")
        if req.path.rstrip("/") == "/api/settings" and req.method in ("PUT", "PATCH", "POST"):
            settings = await req.json()
            if (
                settings.get("apiKeyAuthEnabled") is False
                or settings.get("guestAccessEnabled")
                or settings.get("api_key_auth_enabled") is False
                or settings.get("guest_access_enabled")
            ):
                return reject(403, "forbidden", "Dual 的模型接口必须使用密钥，不能开启访客权限")
        if req.path.startswith(("/v1/", "/backend-api/")):
            return reject(404, "not_found", "请使用模型接口")
        if req.method not in ("GET", "HEAD"):
            source.invalidate_probe()
        return await relay(req, source.client, ORIGIN, path, admin=True)

    source.admin = await listen(make_app(handle), port)
    source.admin_port = port


_DRAIN = {
    "routingStrategy": "sequential_drain",
    "stickyThreadsEnabled": True,
    "stickyReallocationPrimaryBudgetThresholdPct": 100,
    "stickyReallocationSecondaryBudgetThresholdPct": 100,
}
_PREVIOUS = STATE / "local-routing.json"


def _routing_fields(settings):
    return {key: settings[key] for key in _DRAIN}


def _previous_routing():
    if _PREVIOUS.is_file():
        return _routing_fields(json.loads(_PREVIOUS.read_text()))
    # The native dashboard may have enabled sequential drain before Mio did.
    return {**_DRAIN, "routingStrategy": "capacity_weighted", "stickyReallocationPrimaryBudgetThresholdPct": 95}


def _routing_view(settings):
    active = _routing_fields(settings) == _DRAIN
    return {
        "mode": "drain" if active else "original",
        "strategy": settings["routingStrategy"],
        "originalStrategy": (_previous_routing() if active else settings)["routingStrategy"],
        "version": settings["version"],
    }


async def local_routing(source, body):
    """Change the Mac broker's account selection, never the gateway's source."""
    if not source or not source.local:
        raise ValueError("只能设置这台 Mac 上的账号池")
    if body.get("mode") not in ("drain", "original") or type(body.get("version")) is not int:
        raise ValueError("请刷新后选择本机账号池策略")
    try:
        async with source.status_lock, asyncio.timeout(4):
            settings = await api(source.client, "GET", "/api/settings")
            if settings["version"] != body["version"]:
                source.cache = None
                raise ValueError("账号池设置已在其他窗口修改，请刷新后重新选择")
            current = _routing_fields(settings)
            if (current == _DRAIN) == (body["mode"] == "drain"):
                return _routing_view(settings)
            if body["mode"] == "drain":
                # Save only what this switch replaces, before dispatching the
                # write. A lost response must not lose the previous policy.
                save_json(_PREVIOUS, current)
                target = _DRAIN
            else:
                target = _previous_routing()
            source.cache = None
            saved = await api(source.client, "PUT", "/api/settings",
                              json={"expectedVersion": settings["version"], **target})
            if _routing_fields(saved) != target:
                raise ValueError("本机账号池未应用所选策略，请刷新后检查")
            return _routing_view(saved)
    except (aiohttp.ClientError, OSError, RuntimeError) as exc:
        raise ValueError("无法确认本机账号池策略，请刷新后核对") from exc


def supports_fast(model):
    meta = model.get("metadata") or {}
    return ("fast" in (meta.get("additional_speed_tiers") or []) or
            any(t.get("id") == "priority" for t in meta.get("service_tiers") or []))


def source_status(source):
    cfg = source.cfg
    return {
        "id": source.id,
        "name": cfg["name"],
        "local": source.local,
        "via": source.via,
        "host": cfg.get("host", ""),
        "online": False,
        "loading": False,
        "refreshing": False,
        "slow": False,
        "admin": None,
        "manageable": False,
        "shared": bool(cfg.get("publish")),
        "issuable": False,
        "keys": [],
        "error": "",
        "quotaError": "",
        "models": [],
        "fastModels": [],
        "accounts": [],
        "latency": None,
        "publicUrl": source.url + "/v1" if source.url else None,
    }


async def status(source, preview=False):
    now = time.monotonic()
    if source.cache and source.cache[0] > now:
        return source.cache[1]
    if source.local:
        return await _probe(source)

    # A preview, refresh and select can all share one request. Closing the UI
    # or timing out a short poll must not cancel a slow model lookup.
    task = source.status_probe
    if not task or task.done():
        source.probe_started = now
        task = source.status_probe = asyncio.create_task(_probe(source))
    if not preview:
        remaining = max(0, source.probe_started + 1 - now)
        done, _ = await asyncio.wait([task], timeout=remaining)
        if done and not task.cancelled() and task is source.status_probe:
            result = task.result()
            if result is not None:
                return result

    now = time.monotonic()
    slow = task is source.status_probe and now - source.probe_started >= 2
    cached = source.cache
    if cached and now < cached[0] + 15:
        # links.invalidate_probe clears this as soon as the transport changes.
        return dict(cached[1], refreshing=True, slow=slow)
    return dict(source_status(source), loading=True, slow=slow)


async def _probe(source):
    async with source.status_lock:
        if source.cache and source.cache[0] > time.monotonic():
            return source.cache[1]
        result = source_status(source)
        deadline = time.monotonic() + 15
        private, master = source.online, source.proc
        task = asyncio.current_task()

        def current():
            return source.local or (
                source.status_probe is task
                and private == source.online
                and (not private or master is source.proc)
            )

        async def inventory():
            t = time.monotonic()
            try:
                async with asyncio.timeout(3 if source.local else deadline - t):
                    s, base = source.address()
                    # The native endpoint also returns data[] using the
                    # same visibility and retirement rules as the CLI.
                    path = "/backend-api/codex/models" if private else "/v1/models"
                    async with s.get(
                        base + path,
                        headers={"Authorization": "Bearer " + source.token()},
                        allow_redirects=False,
                        auto_decompress=True,
                    ) as resp:
                        if resp.status == 200:
                            models = (await resp.json()).get("data", [])
                            names = [m["id"] for m in models if m.get("id")]
                            latency = max(1, round(1000 * (time.monotonic() - t)))
                            fast = [m["id"] for m in models if m.get("id") and supports_fast(m)]
                            result.update(models=names, fastModels=fast, online=True, latency=latency)
                        else:
                            result["error"] = (
                                "模型接口返回 HTTP "
                                + str(resp.status)
                                + (
                                    "，请检查调用授权"
                                    if resp.status in (401, 403)
                                    else "，请检查节点连接"
                                )
                            )
            except asyncio.TimeoutError:
                result["error"] = "模型接口响应超时，请检查节点网络"
            except (aiohttp.ClientError, OSError, RuntimeError, ValueError):
                result["error"] = source.error or "节点暂不可达，请检查网络或重新连接"

        async def usage():
            try:
                async with asyncio.timeout(3):
                    result["accounts"] = await accounts(source, fresh=True)
                    result["admin"] = f"http://127.0.0.1:{source.admin_port}/"
                    result["manageable"] = True
            except asyncio.TimeoutError:
                result["quotaError"] = "额度未刷新，查询超时"
            except (aiohttp.ClientError, OSError, RuntimeError, ValueError):
                result["quotaError"] = "额度未刷新，暂时无法读取账号信息"

        async def routing():
            if not source.local:
                return
            try:
                async with asyncio.timeout(3):
                    result["localRouting"] = _routing_view(await api(source.client, "GET", "/api/settings"))
            except (aiohttp.ClientError, OSError, RuntimeError, ValueError):
                result["localRoutingError"] = "无法读取本机账号池策略，请刷新后重试"

        catalog = source.catalog
        if private and source.admin_port:
            if catalog and catalog[0] > time.monotonic():
                await asyncio.gather(usage(), routing())
                if result["quotaError"]:
                    # A cached list alone cannot confirm that the node is still reachable.
                    await inventory()
                else:
                    result.update(models=catalog[1], online=True, latency=catalog[2], fastModels=catalog[3])
            else:
                catalog = None
                await asyncio.gather(inventory(), usage(), routing())
            if result["manageable"] and not result["accounts"] and not result["error"]:
                result.update(online=False, needsAccount=True, latency=None, error="尚未添加账号，请在账号池中添加。")
        else:
            await inventory()
        if not current():
            return None
        if not result["online"] or result["quotaError"]:
            source.catalog = None
        elif private and not catalog:
            source.catalog = (time.monotonic() + 300, result["models"], result["latency"], result["fastModels"])
            source.seen_models = frozenset(result["models"])
        result["slow"] = (result["latency"] or 0) >= 2000
        if not result["manageable"] and source.last_accounts:
            result["accounts"] = [
                dict(
                    a,
                    status="stale" if result["online"] and result["quotaError"] else "offline",
                    primary=None,
                    weekly=None,
                    monthly=None,
                    resetPrimary=None,
                    resetWeekly=None,
                )
                for a in source.last_accounts
            ]
        # A sleeping host may be pointing back to this very tunnel. Avoid
        # repeated public probes while SSH reconnects. A new SSH master or
        # an explicit reconnect invalidates the result immediately.
        ttl = 4
        if not result["online"]:
            if source.local:
                ttl = 1
            elif source.cfg.get("host") and not private:
                ttl = 30
        source.cache = (time.monotonic() + ttl, result)
        return result
