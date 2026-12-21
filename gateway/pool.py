"""Pick an account pool for each new thread. codex-lb owns selection inside each pool."""

import asyncio
from copy import copy
import hashlib
import json
import re
import sqlite3
import time
from urllib.parse import quote
import aiohttp
from aiohttp import web
from transport import AFFINITY_LIMIT, ContinuationUnavailable, response_body
from enroll import STATE, api, native_grant

ROUTING = {
    "routingStrategy": "usage_weighted",
    "preferEarlierResetAccounts": False,
    "stickyThreadsEnabled": True,
    "stickyReallocationPrimaryBudgetThresholdPct": 95,
    "stickyReallocationSecondaryBudgetThresholdPct": 95,
    "openaiCacheAffinityMaxAgeSeconds": 1800,
    "hideUpstreamQuotaFromApiKeys": True,
}


async def configure(s):
    cfg = await api(s, "GET", "/api/settings")
    if any(cfg[k] != v for k, v in ROUTING.items()):
        cfg = await api(
            s,
            "PUT",
            "/api/settings",
            json={"expectedVersion": cfg["version"], **ROUTING},
        )
    if any(cfg[k] != v for k, v in ROUTING.items()):
        raise RuntimeError("账号池设置未生效")


def private_id(uid):
    return hashlib.sha256(uid.encode()).hexdigest()[:24]


def account_view(a, n):
    usage = a.get("usage") or {}
    name, _, domain = (a.get("email") or "").partition("@")
    masked = (
        (name[:2] if len(name) > 2 else name[:1]) + "•••@" + domain
        if domain
        else "账号 " + str(n + 1)
    )
    return dict(
        id=private_id(a["accountId"]),
        alias=a.get("alias") or masked,
        plan=a.get("planType") or "",
        status=a["status"],
        primary=usage.get("primaryRemainingPercent"),
        weekly=usage.get("secondaryRemainingPercent"),
        monthly=usage.get("monthlyRemainingPercent"),
        resetPrimary=a.get("resetAtPrimary"),
        resetWeekly=a.get("resetAtSecondary"),
        native=native_grant(a),
    )


def _quota_lock(src):
    if not hasattr(src, "quota_lock"):
        src.quota_lock = asyncio.Lock()
    return src.quota_lock


async def accounts(src, fresh=False):
    if not fresh and src.quota and time.monotonic() < src.quota[0]:
        return src.quota[1]
    if fresh:
        return await _fetch_accounts(src)
    # Concurrent turns often encounter the same expired quota. Serialize only
    # the cold read per source; the dashboard's explicit refresh stays independent.
    async with _quota_lock(src):
        if src.quota and time.monotonic() < src.quota[0]:
            return src.quota[1]
        return await _fetch_accounts(src)


async def _fetch_accounts(src):
    rows = (await api(src.client, "GET", "/api/accounts"))["accounts"]
    views = [account_view(a, i) for i, a in enumerate(rows)]
    src.quota = (time.monotonic() + 30, views)
    src.last_accounts = views
    return views


async def set_account(source, account, action):
    if not source.online or not source.admin_port:
        raise ValueError("需要私有管理连接")
    if action not in ("pause", "resume"):
        raise ValueError("请选择暂停或恢复")
    rows = (await api(source.client, "GET", "/api/accounts"))["accounts"]
    item = next((row for row in rows if private_id(row["accountId"]) == account), None)
    if not item:
        raise ValueError("账号列表已更新，请刷新后重试")
    if action == "resume" and item["status"] != "paused":
        raise ValueError("只能恢复已暂停的账号")
    route = (
        "/api/accounts/"
        + quote(item["accountId"], safe="")
        + ("/pause" if action == "pause" else "/reactivate")
    )
    await api(source.client, "POST", route)
    source.invalidate_probe()


def score(a):
    if a["status"] != "active":
        return None
    weekly, primary, month = a.get("weekly"), a.get("primary"), a.get("monthly")
    if any(v is not None and v <= 0 for v in (weekly, primary, month)):
        return None
    if weekly is None:
        weekly = month if month is not None else primary
    return (
        weekly if weekly is not None else -1,
        primary if primary is not None else -1,
    )


def best(rows, default):
    ranks = {}
    for s in rows:
        if not s["online"]:
            continue
        if s.get("manageable"):
            values = [r for a in s["accounts"] if (r := score(a)) is not None]
            if values:
                ranks[s["id"]] = (-2, -2) if s.get("quotaError") else max(values)
        elif s.get("shared") or s.get("quotaError"):
            # A known shared pool may still serve HTTPS while its private link reconnects.
            ranks[s["id"]] = (-2, -2)
    return max(ranks, key=lambda k: (ranks[k], k == default), default=None)


async def read_pool(src):
    entry = dict(
        id=src.id,
        online=False,
        accounts=[],
        manageable=src.online,
        shared=src.cfg.get("publish"),
    )
    if src.online and (src.local or src.cfg.get("host")):
        try:
            async with asyncio.timeout(2.5):
                entry.update(accounts=await accounts(src), online=True)
        except (
            aiohttp.ClientError,
            OSError,
            RuntimeError,
            ValueError,
            asyncio.TimeoutError,
        ):
            # A delayed usage refresh is not a negative response from the model.
            # Rank the last known eligible pool below fresh sources, preserving
            # affinity for ongoing sessions. The broker enforces live permissions.
            entry.update(online=src.online, accounts=getattr(src, "last_accounts", []), quotaError=True)
    elif src.via == "公网" and entry["shared"]:
        entry["online"] = True
    return entry


async def usage_view(nodes, scopes=None):
    # Never return identifiers, emails, or usage from an unshared grant.
    rows = await asyncio.gather(*(read_pool(s) for s in nodes.values()))
    items = [
        dict(primary=a["primary"], weekly=a["weekly"], active=a["status"] == "active")
        for row in rows if row["online"] and not row.get("quotaError")
        for a in row["accounts"]
        if scopes is None or a["id"] in scopes.get(row["id"], ())
    ]
    return web.json_response({"accounts": items}, headers={"Cache-Control": "no-store"})


async def independent_input(req):
    # No replay. A different account may only receive a self-contained input,
    # never an upstream response handle or an orphaned tool result.
    if req.method != "POST" or not req.path.endswith("/responses"):
        return False
    body = await response_body(req)
    if not body or body.get("previous_response_id") or body.get("conversation"):
        return False
    items = body.get("input")
    if isinstance(items, str):
        return bool(items.strip())
    if not isinstance(items, list) or not all(isinstance(i, dict) for i in items):
        return False
    calls = set()
    user = False
    for item in items:
        kind = str(item.get("type", ""))
        if kind == "item_reference":
            return False
        if kind.endswith("_call") and item.get("call_id"):
            calls.add(item["call_id"])
        if kind.endswith("_call_output") and item.get("call_id") not in calls:
            return False
        user |= item.get("role") == "user"
    return user


def ident(kind, value):
    if isinstance(value, str) and value and len(value) < 4096:
        return hashlib.sha256((kind + "\0" + value).encode()).digest()


def scoped(ns, key):
    return hashlib.sha256(ns.encode() + key).digest() if ns and key else key


async def identities(req):
    state = ident("state", req.headers.get("x-codex-turn-state"))
    session = next(
        (
            ident("session", req.headers.get(k))
            for k in (
                "thread-id",
                "x-codex-conversation-id",
                "x-codex-session-id",
                "session_id",
                "session-id",
                "session",
                "conversation_id",
            )
            if req.headers.get(k)
        ),
        None,
    )
    previous = conversation = cache = None
    if (
        req.method == "POST"
        and req.content_type == "application/json"
        and (req.content_length or 0) < AFFINITY_LIMIT
    ):
        body = await response_body(req, limit=AFFINITY_LIMIT - 1)
        if isinstance(body, dict):
            previous = ident("response", body.get("previous_response_id"))
            conv = body.get("conversation")
            if isinstance(conv, dict):
                conv = conv.get("id")
            # Keep the stored key compatible with earlier conversation bindings.
            # A server-side conversation survives changes to the client thread ID.
            conversation = ident("session", conv)
            cache = ident("cache", body.get("prompt_cache_key"))
    return state, previous, conversation, session, cache


class Pool:
    def __init__(self):
        self._refreshes = {}
        self.db = sqlite3.connect(STATE / "affinity.sqlite", isolation_level=None)
        self.db.execute(
            "CREATE TABLE IF NOT EXISTS affinity (key BLOB PRIMARY KEY,node TEXT NOT NULL,expires INTEGER NOT NULL)"
        )
        self.db.execute("DELETE FROM affinity WHERE expires<=?", (time.time(),))
        self.db.execute("PRAGMA synchronous=NORMAL")

    def find(self, keys):
        """Resolve equivalent handles together. Look up weaker hints separately."""
        owner = None
        for k in keys:
            if not k:
                continue
            row = self.db.execute(
                "SELECT node FROM affinity WHERE key=? AND expires>?", (k, time.time())
            ).fetchone()
            if row:
                if owner and owner != row[0]:
                    raise ContinuationUnavailable(
                        "续接信息指向不同的模型来源。请重新打开原对话，带完整上下文继续。"
                    )
                owner = row[0]
        return owner

    def bind(self, k, source, age=30 * 86400):
        if k:
            self.db.execute(
                "INSERT OR REPLACE INTO affinity VALUES(?,?,?)",
                (k, source, int(time.time()) + age),
            )
            if self.db.total_changes % 1024 == 0:
                self.db.execute("DELETE FROM affinity WHERE expires<=?", (time.time(),))

    def forget(self, source):
        refresh = self._refreshes.pop(source, None)
        if refresh:
            refresh[1].cancel()
        self.db.execute("DELETE FROM affinity WHERE node=?", (source,))

    def close(self):
        for _, task in self._refreshes.values():
            task.cancel()
        self._refreshes.clear()
        self.db.close()

    @staticmethod
    async def _refresh(src, quota):
        # A single read before expiry, never a polling loop. Leave the old
        # sample available only for its original lifetime while this runs.
        await asyncio.sleep(max(0, quota[0] - time.monotonic() - 5))
        if src.quota is not quota or not src.online:
            return
        # Use the same lock as cold readers. If a status refresh, reconnect
        # or account change invalidates the sample, discard this result.
        _quota_lock(src)
        probe = copy(src)
        probe.quota = None
        await read_pool(probe)
        if probe.quota and src.online and src.quota is quota:
            src.quota, src.last_accounts = probe.quota, probe.last_accounts

    async def _candidate(self, src):
        row = await read_pool(src)
        if not row["online"] or row.get("quotaError") or not src.quota:
            return row
        refresh = self._refreshes.get(src.id)
        if not refresh or refresh[0] is not src.quota:
            if refresh:
                refresh[1].cancel()
            self._refreshes[src.id] = src.quota, asyncio.create_task(self._refresh(src, src.quota))
        return row

    async def choose(self, req, nodes, default, auto, members=None, namespace="", *, pins=None, choice=None):
        # Resolve eligibility before using a cached owner, even on a follow-up.
        if req.path.endswith("/models"):
            state = previous = conversation = sid = cache = None
        else:
            state, previous, conversation, sid, cache = (
                scoped(namespace, key) for key in await identities(req)
            )
        owner = self.find((conversation, state, previous))
        # A cache prefix may be shared by unrelated conversations. An explicit
        # device choice overrides that hint, never an existing turn or thread.
        sticky = owner or self.find([sid])
        if not sticky and auto and not choice:
            hint = self.find([cache])
            if hint in nodes:
                sticky = hint
        target = sticky or choice
        if target and pins and target in pins:
            node, uid, _ = pins[target]
            row = await self._candidate(nodes[node])
            if not any(a["id"] == uid and score(a) is not None for a in row["accounts"]):
                raise ContinuationUnavailable("指定账号暂不可用，请在 Mio 额度中切回自动并新建对话。")
            name = target
        elif (not sticky and choice) or (sticky and sticky.startswith("acct-")):
            raise ContinuationUnavailable("指定账号已离线或取消共享，请在 Mio 额度中切回自动。")
        else:
            name = await self.resolve(nodes, default, auto, sticky, members)
        if sticky and name != sticky and (conversation or previous or req.headers.get("x-codex-turn-state")):
            if not await independent_input(req):
                raise ContinuationUnavailable(
                    "原账号已暂停或不可用，本次请求只有部分上下文。请重新打开原对话再继续，或恢复原账号。"
                )
            req["mio_rebased"] = True
        self.bind(conversation, name)
        # Opening an existing conversation must not claim an unrelated thread.
        if sid and sid != conversation and (not conversation or self.find([sid]) in (None, name)):
            self.bind(sid, name)
        if cache:
            self.bind(cache, name, 1800)
        return name

    async def resolve(self, nodes, default, auto, sticky, members=None):
        """Preview the next route without claiming this conversation."""
        if not auto:
            name = sticky or default
        else:
            # Most calls continue a thread. Do not put an unrelated, slow
            # quota probe on the critical path of an eligible owner.
            if sticky in nodes:
                current = await self._candidate(nodes[sticky])
                if members is not None:
                    allowed = members.get(sticky, ())
                    current["accounts"] = [a for a in current["accounts"] if a["id"] in allowed]
                if best([current], default):
                    return sticky
            rows = await asyncio.gather(*(self._candidate(s) for n, s in nodes.items() if n != sticky))
            if members is not None:
                for row in rows:
                    row["accounts"] = [
                        a
                        for a in row["accounts"]
                        if a["id"] in members.get(row["id"], [])
                    ]
            eligible = best(rows, default)
            if not eligible:
                raise ConnectionError("账号池暂无可用授权")
            name = eligible
        return name


class Owner:
    """Retain only the node for continuation handles, never message contents."""

    def __init__(self, pool, node, namespace=""):
        self.ns = namespace
        self.pool = pool
        self.node = node
        self.header = b""
        self.seen = False
        self.recent = None

    def remember(self, kind, value):
        self.pool.bind(scoped(self.ns, ident(kind, value)), self.node)

    def headers(self, out):
        if not self.ns:
            out["X-Dual-Source"] = self.node
        self.remember("state", out.get("x-codex-turn-state"))

    def accepted(self):
        if self.recent:
            self.pool.bind(*self.recent, age=86400)

    def frame(self, data):
        if not isinstance(data, str) or "response.created" not in data[:200]:
            return
        try:
            event = json.loads(data)
        except ValueError:
            return
        if isinstance(event, dict) and event.get("type") == "response.created":
            self.accepted()
            self.remember("response", (event.get("response") or {}).get("id"))

    def first(self, data):
        if self.seen:
            return
        self.header += data[: 8192 - len(self.header)]
        match = re.search(rb'"id"\s*:\s*"(resp_[a-zA-Z0-9_-]+)"', self.header)
        if match:
            self.remember("response", match[1].decode())
        if match or len(self.header) == 8192:
            self.header = b""
            self.seen = True
