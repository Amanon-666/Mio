"""Pick an account pool for each new thread. codex-lb owns selection inside each pool."""

import asyncio
from datetime import datetime
from copy import copy
import hashlib
import json
import re
import sqlite3
import time
from urllib.parse import quote
import aiohttp
from aiohttp import web
from app.core.utils.sse import parse_sse_data_json
from transport import AFFINITY_LIMIT, LIMIT, ContinuationUnavailable, reject, response_body
from enroll import STATE, api, native_grant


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
        resetMonthly=a.get("resetAtMonthly"),
        native=native_grant(a),
    )


def _quota_lock(src):
    if not hasattr(src, "quota_lock"):
        src.quota_lock = asyncio.Lock()
    return src.quota_lock


async def accounts(src, fresh=False):
    previous = src.quota
    if not fresh and previous and time.monotonic() < previous[0]:
        return previous[1]
    # A dashboard refresh needs a new sample, but a concurrent cold read
    # can supply it. Never wait for the full model inventory on this lock.
    lock = _quota_lock(src)
    async with lock:
        if src.quota and src.quota is not previous and time.monotonic() < src.quota[0]:
            return src.quota[1]
        rows = (await api(src.client, "GET", "/api/accounts"))["accounts"]
        views = [account_view(a, i) for i, a in enumerate(rows)]
        if src.quota_lock is lock:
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


def availability(nodes):
    online = [src for src in nodes.values() if src.online]
    if not online:
        return {"reason": "offline"}
    detail = {"reason": "no_available_account"}
    deadlines = []
    now = time.time()
    for src in online:
        if not src.quota or src.quota[0] < time.monotonic():
            continue
        for account in src.quota[1]:
            if account["status"] not in ("active", "rate_limited", "quota_exceeded"):
                continue
            exhausted = [reset for field, reset in (("primary", "resetPrimary"), ("weekly", "resetWeekly"))
                         if account.get(field) is not None and account[field] <= 0]
            if not exhausted or (account.get("monthly") is not None and account["monthly"] <= 0):
                continue
            try:
                times = [datetime.fromisoformat(account[k]) for k in exhausted]
            except (TypeError, ValueError):
                continue
            if all(dt.tzinfo and dt.timestamp() > now for dt in times):
                deadlines.append(max(int(dt.timestamp()) for dt in times))
    if deadlines:
        detail["retryAt"] = min(deadlines)
    return detail


def ranked(rows, default):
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
    return sorted(ranks, key=lambda k: (ranks[k], k == default), reverse=True)


def best(rows, default):
    return next(iter(ranked(rows, default)), None)


def known_models(source):
    catalog = source.catalog
    if catalog and catalog[0] > time.monotonic():
        return frozenset(catalog[1])


def model_routes(ranked_nodes, nodes, model):
    if not model:
        return ranked_nodes
    confirmed, likely, unknown = [], [], []
    for name in ranked_nodes:
        models = known_models(nodes[name])
        if models is None:
            # An expired list cannot rule a source out, but it still says
            # which one to try first.
            (likely if model in nodes[name].seen_models else unknown).append(name)
        elif model in models:
            confirmed.append(name)
    return confirmed + likely + unknown


class ModelUnavailable(ValueError):
    pass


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


def usage_summary(items):
    # Match the active account shown by CC Switch. Never add percentages
    # across subscriptions or mix one account's two windows with another's.
    def windows(account):
        return [(name, account[key]) for key, name in (("weekly", "周"), ("primary", "短时"), ("monthly", "月"))
                if account.get(key) is not None]

    available = [windows(a) for a in items if a["active"] and windows(a)]
    if not available:
        return {"isValid": False, "invalidMessage": "额度暂不可用", "extra": "额度暂不可用"}

    def current(seat):
        return next((window for window in seat if window[1] == 0), seat[0])

    seat = max(available, key=lambda row: current(row)[1])
    period, remaining = current(seat)
    label = period + "额度"
    extra = ("优选" if len(available) > 1 else "") + label
    for name, percent in seat:
        if name != period:
            extra += f" · {name} {round(percent)}%"
    return dict(planName="Mio · " + label, remaining=remaining, total=100, unit="%", extra=extra)


async def usage_view(nodes, scopes=None):
    # Never return identifiers, emails, or usage from an unshared grant.
    rows = await asyncio.gather(*(read_pool(s) for s in nodes.values()))
    items = [
        dict(primary=a["primary"], weekly=a["weekly"], monthly=a["monthly"], active=a["status"] == "active")
        for row in rows if row["online"] and not row.get("quotaError")
        for a in row["accounts"]
        if scopes is None or a["id"] in scopes.get(row["id"], ())
    ]
    return web.json_response({"accounts": items, "summary": usage_summary(items)}, headers={"Cache-Control": "no-store"})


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
        if kind == "item_reference" or item.get("file_id"):
            return False
        for parts in (item.get("content"), item.get("output")):
            if isinstance(parts, list) and any(
                isinstance(part, dict) and (part.get("file_id") or part.get("type") == "item_reference")
                for part in parts
            ):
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


class SourceUnavailable(ConnectionError):
    """Local setup failed before opening the upstream request."""


def first_message(body):
    # Only a buffered, standalone prompt can be sent to a different source.
    # File references, tool results and server-side state belong to their owner.
    if body.get("previous_response_id") or body.get("conversation"):
        return False
    items = body.get("input", body.get("messages"))
    if isinstance(items, str):
        return bool(items.strip())
    if not isinstance(items, list):
        return False
    user = False
    for index, item in enumerate(items):
        if not isinstance(item, dict):
            return False
        # Codex Desktop puts the developer's tool definitions before its first prompt.
        if index == 0 and item.get("type") == "additional_tools" and item.get("role") == "developer":
            continue
        if item.get("type", "message") != "message":
            return False
        if item.get("role") not in ("user", "system", "developer"):
            return False
        content = item.get("content")
        if not isinstance(content, str) and not (
            isinstance(content, list) and all(
                isinstance(part, dict) and part.get("type") in ("input_text", "text")
                for part in content
            )
        ):
            return False
        user |= item["role"] == "user"
    return user


def rejected(req, response):
    # relay returns a buffered Response only before preparing the downstream.
    # Never infer a rejection from a timeout, a cut stream or an arbitrary 5xx.
    if not isinstance(response, web.Response) or response.prepared:
        return False
    if "Retry-After" in response.headers or "x-codex-turn-state" in response.headers:
        return False
    if response.status == 401:
        return True
    if response.status != 503 or response.content_type != "application/json":
        return False
    try:
        code = json.loads(response.body)["error"]["code"]
        return code == "no_accounts" or (req.method == "GET" and code == "upstream_ws")
    except (ValueError, TypeError, KeyError):
        return False


async def identities(req, body_limit=AFFINITY_LIMIT - 1):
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
    previous = conversation = cache = model = None
    if (
        req.method == "POST"
        and req.content_type == "application/json"
        and (req.content_length or 0) <= body_limit
    ):
        body = await response_body(req, limit=body_limit)
        if isinstance(body, dict):
            if activity := req.get("mio_activity"):
                activity.model(body.get("model"))
            previous = ident("response", body.get("previous_response_id"))
            conv = body.get("conversation")
            if isinstance(conv, dict):
                conv = conv.get("id")
            # Keep the stored key compatible with earlier conversation bindings.
            # A server-side conversation survives changes to the client thread ID.
            conversation = ident("session", conv)
            cache = ident("cache", body.get("prompt_cache_key"))
            model = request_model(body)
    return state, previous, conversation, session, cache, model


def request_model(body):
    model = body.get("model")
    # Broker-internal models are deliberately omitted from the visible catalog.
    if isinstance(model, str) and 0 < len(model) <= 140 and model not in ("codex-auto-review", "gpt-reserve"):
        return model


SERVED_TTL = 30 * 86400
SERVED_LIMIT = 12


class Pool:
    def __init__(self):
        self._refreshes = {}
        self.db = sqlite3.connect(STATE / "affinity.sqlite", isolation_level=None)
        self.db.execute(
            "CREATE TABLE IF NOT EXISTS affinity (key BLOB PRIMARY KEY,node TEXT NOT NULL,expires INTEGER NOT NULL)"
        )
        self.db.execute("DELETE FROM affinity WHERE expires<=?", (time.time(),))
        schema = """CREATE TABLE IF NOT EXISTS served (
            session BLOB, node TEXT, model TEXT, turn_id TEXT NOT NULL, expires INTEGER,
            PRIMARY KEY(session, turn_id))"""
        # Upgrade the old one-receipt-per-thread table atomically. A missing
        # turn id occupies one slot for the latest source, never a history row.
        if self.db.execute("SELECT 1 FROM pragma_table_info('served') WHERE name='turn_id' AND pk=0").fetchone():
            self.db.executescript(f"""
                BEGIN IMMEDIATE;
                ALTER TABLE served RENAME TO served_old;
                {schema};
                INSERT INTO served SELECT session,node,model,coalesce(turn_id,''),expires FROM served_old;
                DROP TABLE served_old;
                COMMIT;
            """)
        else:
            self.db.execute(schema)
        # Evict only the oldest excess row, in the same commit as the insert.
        self.db.execute(f"""CREATE TRIGGER IF NOT EXISTS trim_served AFTER INSERT ON served
            WHEN NEW.turn_id <> '' BEGIN
                DELETE FROM served WHERE rowid = (
                    SELECT rowid FROM served WHERE session=NEW.session AND turn_id <> ''
                    ORDER BY rowid DESC LIMIT 1 OFFSET {SERVED_LIMIT}
                );
            END""")
        self.db.execute("DELETE FROM served WHERE expires<=?", (time.time(),))
        self.db.execute("PRAGMA synchronous=NORMAL")

    def record_served(self, session, source, model, turn_id):
        now = int(time.time())
        # Tool loops can accept many responses for one turn. Preserve the
        # first acceptance time while the serving machine and model agree.
        latest = self.db.execute(
            "SELECT node,model,turn_id FROM served WHERE session=? AND expires>? ORDER BY rowid DESC LIMIT 1",
            (session, now),
        ).fetchone()
        if latest == (source, model, turn_id):
            return
        self.db.execute(
            "INSERT OR REPLACE INTO served VALUES(?,?,?,?,?)",
            (session, source, model, turn_id, now + SERVED_TTL),
        )

    def served(self, thread, nodes):
        rows = self.db.execute(
            "SELECT node,model,turn_id,expires FROM served WHERE session=? AND expires>? ORDER BY rowid DESC",
            (ident("session", thread), time.time()),
        )
        result = {"history": []}
        for index, (source, model, turn_id, expires) in enumerate(rows):
            if source not in nodes:
                continue
            label = nodes[source].cfg["name"]
            item = {"sourceLabel": source if "@" in label else label}
            if model:
                item["model"] = model
            if turn_id:
                item["turnId"] = turn_id
                result["history"].append({**item, "at": expires - SERVED_TTL})
            if index == 0:
                result["served"] = item
        return result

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
        # Forget the source without promoting an earlier turn to "last served".
        self.db.execute("UPDATE served SET node=NULL,model=NULL WHERE node=?", (source,))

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

    async def _candidate(self, src, members=None):
        row = await read_pool(src)
        if members is not None:
            allowed = members.get(src.id, ())
            row["accounts"] = [a for a in row["accounts"] if a["id"] in allowed]
        if not row["online"] or row.get("quotaError") or not src.quota:
            return row
        refresh = self._refreshes.get(src.id)
        if not refresh or refresh[0] is not src.quota:
            if refresh:
                refresh[1].cancel()
            self._refreshes[src.id] = src.quota, asyncio.create_task(self._refresh(src, src.quota))
        return row

    async def fixed_owner(self, req, node):
        # Explicit routes must never carry another node's opaque handles.
        owner = Owner(self, node, request=req)
        if not req.path.endswith(("/responses", "/responses/compact")):
            return owner
        state, previous, conversation, sid, _, _ = await identities(req)
        if state or previous or conversation or (sid and req.method == "POST" and req.path.endswith("/responses")):
            origin = self.find((conversation, state, previous)) or self.find([sid])
            if origin and origin != node:
                if not await independent_input(req):
                    raise ContinuationUnavailable("续接信息属于另一来源。请切回原来源，或用完整历史开始新对话。")
                req["mio_rebased"] = True
            if conversation:
                owner.initial = (conversation, None)
        return owner

    async def choose(self, req, nodes, default, auto, members=None, namespace="", *, pins=None, choice=None, defer=None):
        # Resolve eligibility before using a cached owner, even on a follow-up.
        model = None
        by_model = (auto and members is None and not choice and req.method == "POST"
                    and req.path.endswith(("/responses", "/responses/compact", "/chat/completions")))
        if req.path.endswith("/models"):
            state = previous = conversation = sid = cache = None
        else:
            *keys, model = await identities(req)
            state, previous, conversation, sid, cache = (scoped(namespace, key) for key in keys)
            # Large independent turns still need their model. The extra read
            # is local and bounded. Keep the ordinary bound-turn budget.
            if (by_model and len(nodes) > 1 and not model and not any((state, previous, conversation))
                    and not self.find([sid]) and (req.content_length is None or req.content_length >= AFFINITY_LIMIT)):
                state, previous, conversation, sid, cache, model = await identities(req, LIMIT)
            if not by_model:
                model = None
        owner = self.find((conversation, state, previous))
        # A cache prefix may be shared by unrelated conversations. An explicit
        # device choice overrides that hint, never an existing turn or thread.
        sticky = owner or self.find([sid])
        # A known thread can carry provider file IDs even without a turn
        # state. A cache hint alone never establishes such ownership.
        bound_input = sticky and req.method == "POST" and req.path.endswith("/responses")
        anchor = conversation or previous or req.headers.get("x-codex-turn-state")
        if defer is not None and not sticky and not anchor:
            defer.initial = (sid, cache)
        if not sticky and auto and not choice and not model:
            hint = self.find([cache])
            if hint in nodes:
                sticky = hint
        target = sticky or choice
        if target and pins and target in pins:
            node, uid, _ = pins[target]
            row = await self._candidate(nodes[node], members)
            if not any(a["id"] == uid and score(a) is not None for a in row["accounts"]):
                raise ContinuationUnavailable("指定账号暂不可用，请在 Mio 额度中切回自动并新建对话。")
            name = target
        elif (not sticky and choice) or (sticky and sticky.startswith("acct-")):
            raise ContinuationUnavailable("指定账号已离线或取消共享，请在 Mio 额度中切回自动。")
        else:
            name = await self.resolve(nodes, default, auto, sticky, members, model=model)
        if sticky and name != sticky and (bound_input or anchor):
            if not await independent_input(req):
                raise ContinuationUnavailable(
                    "原账号已暂停或不可用，本次请求只有部分上下文。请重新打开原对话再继续，或恢复原账号。"
                )
            req["mio_rebased"] = True
        if defer is not None and defer.initial is not None:
            return name
        self.bind(conversation, name)
        # Opening an existing conversation must not claim an unrelated thread.
        if sid and sid != conversation and (not conversation or self.find([sid]) in (None, name)):
            self.bind(sid, name)
        if cache:
            self.bind(cache, name, 1800)
        return name

    async def forward(self, req, nodes, default, auto, send, members=None, namespace="", *, pins=None, choice=None):
        # Hold new bindings until the broker accepts this turn. Keep existing
        # owners, explicit choices and non-replayable transfers on their route.
        owner = Owner(self, None, namespace, req)
        buffered = (
            req.method == "POST" and req.path.endswith(("/responses", "/chat/completions"))
            and req.content_type == "application/json" and req.content_length is not None
            and req.content_length < AFFINITY_LIMIT
        )
        automatic = auto and not choice and (buffered or req.method == "GET")
        # Delay a new pin until acceptance even when fallback is disallowed.
        delay = req.path.endswith(("/responses", "/chat/completions", "/models"))
        try:
            route = await self.choose(req, nodes, default, auto, members, namespace,
                                      pins=pins, choice=choice, defer=owner if delay else None)
        except ModelUnavailable as error:
            return reject(404, "model_not_found", str(error))
        if (automatic and members is None and owner.initial is not None and req.method == "GET"
                and req.headers.get("Upgrade", "").lower() == "websocket" and len(nodes) > 1):
            catalogs = {known_models(source) for source in nodes.values()}
            if None in catalogs or len(catalogs) > 1:
                # The upgrade has no model yet. Codex uses HTTP on 426,
                # before a model request or any continuation has been sent.
                return reject(426, "use_http_for_model_routing", "首轮用 HTTP，网关才能按模型选来源。")
        owner.node = route
        owner.retry_auth = automatic and owner.initial is not None and len(nodes) > 1
        if not owner.retry_auth:
            return await send(route, owner)

        async def alternative():
            model = None
            if buffered:
                body = await response_body(req, limit=AFFINITY_LIMIT - 1)
                if not body or not first_message(body):
                    return None
                if members is None:
                    model = request_model(body)
            rows = await asyncio.gather(*(self._candidate(src, members) for key, src in nodes.items()
                                          if key != route and src.online))
            # A stale quota sample may keep a bound conversation alive, but
            # is never sufficient to grant a new destination on failover.
            rows = [row for row in rows if row["manageable"] and not row.get("quotaError")]
            if self.find([owner.initial[0]]):
                return None
            return next(iter(model_routes(ranked(rows, default), nodes, model)), None)

        try:
            result = await send(route, owner)
        except (SourceUnavailable, aiohttp.ClientConnectorError, aiohttp.ConnectionTimeoutError):
            if owner.initial is None:
                raise
            target = await alternative()
            if target is None:
                raise
        else:
            if owner.initial is None or not rejected(req, result):
                return result
            target = await alternative()
            if target is None:
                return result
        standby = Owner(self, target, namespace, req)
        standby.initial = owner.initial
        return await send(target, standby)

    async def choices(self, nodes, default, auto, sticky, members=None, *, model=None):
        """Rank eligible sources for a new turn. Never move a usable owner."""
        if not auto:
            return [sticky or default]
        if sticky in nodes:
            current = await self._candidate(nodes[sticky], members)
            if best([current], default):
                models = known_models(nodes[sticky]) if model else None
                if models is not None and model not in models:
                    label = nodes[sticky].cfg["name"]
                    raise ContinuationUnavailable(
                        f"原来源 {label} 没有 {model}。换个原来源的模型，或带完整上下文开新对话。"
                    )
                return [sticky]
        rows = await asyncio.gather(*(self._candidate(s, members) for n, s in nodes.items() if n != sticky))
        eligible = ranked(rows, default)
        if not eligible:
            raise ConnectionError("账号池暂无可用授权")
        routes = model_routes(eligible, nodes, model)
        if not routes:
            raise ModelUnavailable(f"有额度的来源都没有 {model}。可以刷新模型列表或换个模型。")
        return routes

    async def resolve(self, nodes, default, auto, sticky, members=None, *, model=None):
        return (await self.choices(nodes, default, auto, sticky, members, model=model))[0]


class Owner:
    """Retain only the node for continuation handles, never message contents."""

    def __init__(self, pool, node, namespace="", request=None):
        self.ns = namespace
        self.activity = request.get("mio_activity") if request is not None else None
        self.pool = pool
        self.node = node
        self.retry_auth = False
        self.initial = None
        self.header = bytearray()
        self.seen = False
        self.recent = None
        self.session = self.turn_id = None
        # Only a local desktop conversation needs a display receipt. Public device
        # sessions have a separate namespace and cannot supply this metadata.
        if request is not None and not namespace and request.path.endswith("/responses"):
            self.session = ident("session", request.headers.get("thread-id"))
            if self.session and request.method == "POST":
                raw = request.headers.get("x-codex-turn-metadata")
                if raw:
                    try:
                        metadata = json.loads(raw)
                    except ValueError:
                        metadata = None
                    if isinstance(metadata, dict):
                        self.turn_id = metadata.get("turn_id")

    def remember(self, kind, value):
        self.pool.bind(scoped(self.ns, ident(kind, value)), self.node)

    def headers(self, out):
        if not self.ns:
            out["X-Dual-Source"] = self.node
        self.remember("state", out.get("x-codex-turn-state"))

    def accepted(self):
        if self.initial is not None:
            sid, cache = self.initial
            if sid and self.pool.find([sid]) in (None, self.node):
                self.pool.bind(sid, self.node)
            if cache:
                self.pool.bind(cache, self.node, 1800)
            self.initial = None
        if self.recent:
            self.pool.bind(*self.recent, age=86400)

    def created(self, response):
        if not isinstance(response, dict):
            return
        self.accepted()
        self.remember("response", response.get("id"))
        if self.activity:
            self.activity.model(response.get("model"))
        if self.session:
            model = response.get("model")
            if not isinstance(model, str) or not re.fullmatch(
                r"(?!sk-|dual-(?:api|local)-)[-a-zA-Z0-9_:./]{1,140}", model
            ):
                model = None
            turn = self.turn_id
            if not isinstance(turn, str) or not re.fullmatch(
                r"[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}", turn
            ):
                turn = ""
            self.pool.record_served(self.session, self.node, model, turn)
            self.turn_id = None

    def frame(self, data):
        if not isinstance(data, str) or "response.created" not in data[:200]:
            return
        try:
            event = json.loads(data)
        except ValueError:
            return
        if isinstance(event, dict) and event.get("type") == "response.created":
            self.created(event.get("response") or {})

    def first(self, data):
        if self.seen:
            return
        self.header.extend(data[:65536 - len(self.header)])
        if self.header.lstrip().startswith(b"{"):
            # A non-streaming Responses call has already been accepted.
            try:
                payload = json.loads(self.header)
            except ValueError:
                payload = None
            if isinstance(payload, dict) and isinstance(payload.get("id"), str) and payload["id"].startswith("resp_"):
                self.created(payload)
                self.seen = True
            elif len(self.header) >= 65536:
                # An ID can arrive in an earlier chunk than the model.
                # Only fall back to ID-only affinity once the buffer is full.
                match = re.search(rb'"id"\s*:\s*"(resp_[a-zA-Z0-9_-]+)"', self.header)
                if match:
                    self.accepted()
                    self.remember("response", match[1].decode())
                    self.seen = True
        else:
            # An SSE heartbeat or a response.failed can precede any output.
            # Reuse the broker's parser once a complete event has arrived.
            while sep := re.search(rb"\r\n\r\n|\n\n|\r\r", self.header):
                event = parse_sse_data_json(self.header[:sep.start()].decode("utf-8", "replace"))
                del self.header[:sep.end()]
                if not event:
                    continue
                if event.get("type") == "response.created":
                    self.created(event.get("response") or {})
                elif isinstance(event.get("choices"), list):
                    self.accepted()
                else:
                    continue
                self.seen = True
                break
        if self.seen or len(self.header) >= 65536:
            self.header.clear()
            self.seen = True
