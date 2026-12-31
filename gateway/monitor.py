"""Read codex-lb's settled turns on demand. Only live work and ingress
failures that never reached the broker are held separately in memory."""

import asyncio
from collections import deque
from datetime import datetime, timezone
from hashlib import sha256
import re
import time
from weakref import WeakKeyDictionary

import aiohttp
from aiohttp import web

from enroll import api
from pool import read_pool, score

WINDOWS = {"1h": (3600, 12), "24h": (86400, 24), "7d": (604800, 7)}
PAGE = 40
# Whitelist fields returned to the console. In particular, errors from an
# upstream can include URLs, account identifiers or parts of the prompt.
REASONS = {
    "client_disconnected": "客户端断开，未收到最终结果",
    "previous_response_not_found": "上游找不到上一轮响应，需带完整上下文继续",
    "previous_response_owner_unavailable": "原对话所在账号不可用",
    "mio_continuation_unavailable": "缺少可接续的上下文，请重开原对话",
    "upstream_request_timeout": "上游响应超时",
    "stream_incomplete": "上游在返回完整结果前断开",
    "upstream_unavailable": "上游暂不可用",
    "upstream_error": "上游请求失败",
    "upstream_ws": "上游未接受 WebSocket 连接",
    "upstream_keepalive_timeout": "上游未响应心跳",
    "stream_idle_timeout": "等待上游输出超时",
    "insufficient_quota": "账号额度不足",
    "invalid_request_error": "上游未接受请求参数",
    "no_accounts": "没有可用账号，请查看额度",
    "no_shared_account": "没有可用的共享账号",
    "rate_limit_exceeded": "请求过于频繁或额度不足",
    "usage_limit_reached": "账号额度已用完",
    "invalid_api_key": "设备密钥无效或已撤销",
    "model_not_found": "当前来源不提供该模型",
    "unavailable": "暂时无法连接所选来源",
    "access_changed": "共享权限已变化",
    "controller_offline": "账号选择服务离线",
}


def iso(stamp):
    return datetime.fromtimestamp(stamp, timezone.utc).isoformat(timespec="milliseconds")


def label(value):
    if isinstance(value, str) and re.fullmatch(r"(?!sk-|dual-(?:api|local)-)[a-zA-Z0-9_.:/-]{1,128}", value):
        return value


def settle(row, source, grants, names):
    device = grants.get((source, row.get("apiKeyId")))
    if not device:
        # Older grants dropped their key id on revoke. Only attribute a
        # historical key name if it still identifies exactly one device.
        name = row.get("apiKeyName") or ""
        device = names.get(name, "former") if name.startswith("Dual · 共享 / ") else "local"
    status = {"ok": "success", "cancelled": "cancelled"}.get(row["status"], "error")
    code = label(row.get("upstreamErrorCode")) or label(row.get("errorCode"))
    at = datetime.fromisoformat(row["requestedAt"]).timestamp()
    key = sha256(f"{source}:{row['requestId']}:{row['requestedAt']}".encode()).hexdigest()[:16]
    return key, dict(
        id=key, at=at, device=device, source=source, model=label(row.get("model")),
        status=status, code=code if status != "success" else None,
        transport=label(row.get("transport")), upstream=label(row.get("upstreamTransport")),
        input=row.get("inputTokens"), output=row.get("outputTokens"), cached=row.get("cachedInputTokens"),
        firstMs=row.get("latencyFirstTokenMs"), latencyMs=row.get("latencyMs"),
    )


class History:
    """Incremental snapshots through the existing private Unix/SSH socket."""

    def __init__(self):
        self.records = {}
        self.through = self.expires = 0
        self.since = None
        self.error = None
        self.lock = asyncio.Lock()

    async def refresh(self, source, grants, names, duration):
        async with self.lock:
            now = time.time()
            first = now - duration
            wider = self.since is None or first < self.since
            if not wider and time.monotonic() < self.expires:
                return
            # A small overlap picks up late writes. Key by both id and time:
            # two attempts can carry the same upstream request id.
            since = first if wider else max(first, self.through - 90)
            params = dict(limit=500, since=iso(since), offset=0)
            updates = {}
            try:
                async with asyncio.timeout(4 if source.local else 7):
                    while True:
                        result = await api(source.client, "GET", "/api/request-logs", params=params)
                        rows = result["requests"]
                        for row in rows:
                            if row.get("requestKind") == "prewarm":
                                continue
                            key, record = settle(row, source.id, grants, names)
                            updates[key] = record
                        if not result.get("hasMore") or not rows:
                            break
                        params["offset"] += len(rows)
                        if params["offset"] >= 20000:
                            break
            except (TimeoutError, OSError, aiohttp.ClientError, RuntimeError, ValueError, KeyError):
                self.error = "用量暂未同步" if not self.records else "暂时显示上次同步的请求"
            else:
                cutoff = now - WINDOWS["7d"][0]
                records = {k: r for k, r in self.records.items() if r["at"] >= cutoff}
                records.update(updates)
                if len(records) > 20000:
                    records = dict(sorted(records.items(), key=lambda v: -v[1]["at"])[:20000])
                self.records = records
                self.error = "仅统计最近两万次请求" if len(records) >= 20000 else None
                if since == first:
                    self.since = first
                self.through = now
            self.expires = time.monotonic() + 3


class Activity:
    """A WebSocket may carry many turns and remain idle between them."""

    def __init__(self, request, public, notify):
        self.notify = notify
        self.device = "unknown" if public else "local"
        self.source = None
        self.ws = request.method == "GET"
        self.interrupted = None
        self.submitted = False
        self.turns = deque()
        self.at = time.time()
        if not self.ws:
            self.start()

    def start(self, model=None):
        self.turns.append({"at": time.time(), "model": label(model)})
        self.notify()

    def finish(self):
        if self.turns:
            self.turns.popleft()
            self.notify(settled=True)

    def model(self, value):
        if self.turns and label(value) and self.turns[0]["model"] != value:
            self.turns[0]["model"] = value
            self.notify()

    @property
    def transport(self):
        return "websocket" if self.ws else "http"


class Monitor:
    def __init__(self, nodes, sharing):
        self.nodes = nodes
        self.sharing = sharing
        self.history = WeakKeyDictionary()
        self.live = set()
        self.rejected = deque(maxlen=250)
        self.ingress = None
        self.probe = None
        self.changed = asyncio.Event()
        self.revision = 0
        self.settled = 0
        self.interruption = None

    def notify(self, *, settled=False):
        if settled:
            self.settled = time.monotonic()
        self.revision += 1
        self.changed.set()
        self.changed.clear()

    def watch(self, *, public=False):
        @web.middleware
        async def observe(req, handler):
            path = req.rel_url.raw_path
            if not path.endswith(("/responses", "/responses/compact", "/chat/completions",
                                   "/embeddings", "/images/generations", "/images/edits")):
                return await handler(req)
            activity = req["mio_activity"] = Activity(req, public, self.notify)
            self.live.add(activity)
            try:
                result = await handler(req)
                code = result.get("mio_rejection")
                if activity.submitted and code in ("unavailable", "upstream_error"):
                    # Headers never arrived, but the broker may have already
                    # logged the POST. Do not count a second request here.
                    activity.interrupted = "upstream"
                if code and code not in ("not_found", "use_http_for_model_routing") and not activity.submitted:
                    if activity.ws:
                        self.notify()
                    self.rejected.append(dict(
                        id=f"mio-{time.time_ns():x}", at=activity.at, status="error", code=code,
                        device=activity.device, source=activity.source,
                        model=activity.turns[0]["model"] if activity.turns else None,
                        transport=activity.transport, upstream=None, input=None, output=None,
                        cached=None, firstMs=None, latencyMs=round((time.time()-activity.at)*1000),
                    ))
                return result
            finally:
                self.live.discard(activity)
                if activity.turns:
                    # A clipped stream can also be in the broker's request log.
                    # Keep one diagnostic, never a duplicate usage record.
                    if activity.interrupted:
                        self.interruption = (time.time(), activity.device, activity.transport, activity.interrupted)
                    self.notify(settled=True)
        return observe

    async def check_ingress(self, home):
        connections = None
        if not home.host_client:
            try:
                async with home.public.get("http://127.0.0.1:19427/ready",
                                           timeout=aiohttp.ClientTimeout(total=.5), allow_redirects=False) as response:
                    health = await response.json(content_type=None)
                    connections = health.get("readyConnections")
            except (ValueError, aiohttp.ClientError, TimeoutError):
                pass  # The other tunnel connector can still serve this address.
        start = time.monotonic()
        online = False
        try:
            # Check the real public hostname, with no credential or billable
            # prompt. Check the JSON code as well as the CDN's HTTP status.
            async with home.public.get(home.url + "/v1/models", allow_redirects=False,
                                       timeout=aiohttp.ClientTimeout(total=7), auto_decompress=True) as response:
                if response.status == 401 and response.content_type == "application/json":
                    data = await response.json()
                    online = data.get("error", {}).get("code") == "invalid_api_key"
                note = "公网入口可达" if online else f"公网入口返回 HTTP {response.status}"
        except aiohttp.ClientConnectorDNSError:
            note = "本机无法解析共享域名"
        except aiohttp.ClientSSLError:
            note = "共享域名证书验证失败"
        except TimeoutError:
            note = "本机访问公网入口超时"
        except (aiohttp.ClientError, ValueError):
            note = "本机未能连通公网入口"
        self.ingress = (home.url, time.monotonic() + 60, dict(
            configured=True, online=online, connections=connections,
            latencyMs=round((time.monotonic()-start)*1000) if online else None, message=note,
        ))
        self.notify()

    def ingress_status(self):
        home = self.sharing.home
        if not home or not home.url:
            return dict(configured=False, online=False, connections=None, latencyMs=None, message="未配置公网入口")
        cached = self.ingress and self.ingress[0] == home.url
        if (not cached or self.ingress[1] <= time.monotonic()) and (not self.probe or self.probe.done()):
            self.probe = asyncio.create_task(self.check_ingress(home))
        if cached:
            return self.ingress[2]
        return dict(configured=True, online=None, connections=None, latencyMs=None, message="正在检查公网入口")

    async def close(self):
        if self.probe:
            self.probe.cancel()
            await asyncio.gather(self.probe, return_exceptions=True)

    async def host_activity(self, home, after=""):
        # Long-poll only when a dashboard is open. A slow/absent management
        # link cannot delay requests on the server itself.
        try:
            async with home.host_client.get("http://localhost/activity", params={"after": after},
                                            timeout=aiohttp.ClientTimeout(total=17 if after else 3)) as r:
                if r.status != 200:
                    return {}
                data = await r.json()
                if isinstance(data, dict) and "revision" in data and isinstance(data.get("active"), list):
                    return data
                return {}
        except (aiohttp.ClientError, TimeoutError, ValueError):
            return {}

    async def snapshot(self, query):
        span = query.get("range", "24h")
        offset = query.get("offset", "0")
        status = query.get("status")
        if (span not in WINDOWS or not re.fullmatch("[0-9]{1,7}", offset)
                or status not in (None, "", "error", "cancelled", "success")):
            raise web.HTTPBadRequest(text="无效筛选条件")
        offset = int(offset)
        # Long-poll only while the local monitor is visible. A settled turn
        # may reach the broker log just after the last frame, so catch up
        # once the short history cache has expired even if nothing else runs.
        home = self.sharing.home
        hosted = home and home.host_client and home.online
        local_after, _, remote_after = query.get("after", "").partition(":")
        remote = {}
        if local_after == str(self.revision):
            catchup = self.settled + 3.3 - time.monotonic()
            wait = asyncio.create_task(self.changed.wait())
            tasks = {wait}
            if hosted and remote_after:
                poll = asyncio.create_task(self.host_activity(home, remote_after))
                tasks.add(poll)
            try:
                done, _ = await asyncio.wait(tasks, timeout=catchup if catchup > 0 else 15,
                                             return_when=asyncio.FIRST_COMPLETED)
                if hosted and remote_after and poll in done:
                    remote = poll.result()
            finally:
                for task in tasks:
                    task.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)
        revision = self.revision
        if hosted:
            if not remote:
                remote = await self.host_activity(home)
            if remote:
                revision = f"{revision}:{remote['revision']}"
                if remote_after and str(remote["revision"]) != remote_after:
                    self.settled = time.monotonic()
        devices = {"local": "本机", "unknown": "未授权设备", "former": "已撤销设备"}
        grants, names = {}, {}
        for device in self.sharing.plan["keys"]:
            uid = device["id"]
            devices[uid] = device["name"]
            title = "Dual · 共享 / " + device["name"]
            names[title] = uid if title not in names else "former"
            for group in (device, *device.get("pins", {}).values()):
                for sid, token in group["tokens"].items():
                    grants[sid, token["id"]] = uid

        duration, size = WINDOWS[span]
        sources = list(self.nodes.values())
        labels = {s.id: s.cfg["name"] for s in sources}
        ingress = self.ingress_status()
        rows = list(self.rejected)
        if remote:
            ingress = dict(ingress, connections=remote.get("connections"))
            rows.extend(dict(row, source=home.id) for row in remote.get("rejected", ()))

        async def collect(s):
            history = self.history.setdefault(s, History())
            online = shared = False
            if s.online:
                _, state = await asyncio.gather(history.refresh(s, grants, names, duration), read_pool(s))
                available = [a["id"] for a in state["accounts"] if score(a) is not None]
                online = bool(available)
                shared = bool(set(available).intersection(self.sharing.plan["members"].get(s.id, ())))
                error = history.error
                if state.get("quotaError"):
                    error = "账号状态暂未同步"
                elif not online:
                    error = "没有可用账号或剩余额度"
            elif not s.cfg.get("host") and s.url:
                from management import status
                external = await status(s)
                online = external["online"]
                error = external["error"] or "外部来源不提供请求明细"
            else:
                error = "私有连接离线" if s.cfg.get("host") else "来源离线"
            rows.extend(history.records.values())
            return dict(id=s.id, name=labels[s.id], online=online, shared=shared, error=error)

        checks = await asyncio.gather(*(collect(s) for s in sources))
        ingress = dict(ingress, shared=any(s["shared"] and (not self.sharing.standalone or s["id"] == home.id)
                                            for s in checks))
        now = time.time()
        interruption = max((i for i in (self.interruption, remote.get("interruption")) if i),
                           key=lambda i: i[0], default=None)
        if interruption and now - interruption[0] < 900:
            at, uid, transport, side = interruption
            ingress["interruption"] = dict(at=iso(at), device=devices.get(uid, "设备"),
                                           transport=transport, side=side)
        start, interval = now - duration, duration / size
        series = [dict(at=iso(start+i*interval), total=0, input=0, output=0, cached=0, error=0)
                  for i in range(size)]
        totals = dict(total=0, success=0, error=0, cancelled=0, input=0, output=0, cached=0)
        ms = {"firstMs": [], "latencyMs": []}
        filtered, models, clients = [], set(), set()
        device, model = query.get("device"), query.get("model")
        for row in rows:
            if row["at"] < start:
                continue
            if row["model"]:
                models.add(row["model"])
            clients.add(row["device"])
            if ((device and row["device"] != device) or (model and row["model"] != model)
                    or (status and row["status"] != status)):
                continue
            filtered.append(row)
            slot = series[min(size-1, int((row["at"]-start)/interval))]
            slot["total"] += 1
            totals["total"] += 1
            totals[row["status"]] += 1
            slot["error"] += row["status"] == "error"
            for field in ("input", "output", "cached"):
                value = row[field] or 0
                slot[field] += value
                totals[field] += value
            if row["status"] == "success":
                for field, values in ms.items():
                    if row[field] is not None:
                        values.append(row[field])
        for field, values in ms.items():
            totals["avg"+field[0].upper()+field[1:]] = round(sum(values)/len(values)) if values else None

        def display(row):
            return dict(row, at=iso(row["at"]), device=devices.get(row["device"], "已撤销设备"),
                        source=labels.get(row["source"], "入口"), reason=REASONS.get(row["code"]))

        active = []
        for turn in remote.get("active", ()):
            clients.add(turn["device"])
            active.append(dict(turn, at=iso(turn["at"]), device=devices.get(turn["device"], "设备"),
                               source=home.cfg["name"]))
        for activity in self.live:
            for turn in activity.turns:
                clients.add(activity.device)
                active.append(dict(at=iso(turn["at"]), model=turn["model"], transport=activity.transport,
                                   device=devices.get(activity.device, "设备"),
                                   source=labels.get(activity.source, "选择来源中")))
        filtered.sort(key=lambda r: r["at"], reverse=True)
        # A resident server takes shared requests by itself. While its activity
        # cannot be read, an empty list says nothing about whether it is idle.
        unseen = home.cfg["name"] if home and home.cfg.get("standalone") and not remote else None
        return dict(asOf=iso(now), revision=revision, range=span, sources=checks, ingress=ingress, active=active,
                    activeUnseen=unseen,
                    devices=[dict(id=k, name=v) for k,v in devices.items() if k in clients],
                    models=sorted(models), summary=totals, series=series,
                    requests=[display(r) for r in filtered[offset:offset+PAGE]],
                    hasMore=offset+PAGE < len(filtered))
