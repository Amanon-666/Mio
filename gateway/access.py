"""One client key, one separately scoped codex-lb credential per enrolled node."""

import asyncio
from copy import deepcopy
from datetime import datetime, timezone
from hmac import compare_digest
from itertools import count
import json
from contextlib import suppress
import sys
import time
import secrets
import shutil
import sqlite3
import aiohttp
from aiohttp import web
from enroll import STATE, api, save_json
from edge import guarded
import invitations
from links import ROOT, terminate
from pool import private_id, usage_view, read_pool, score, ident
from share_policy import fingerprint, push, bridge, hosted
from transport import bearer, reject, valid, is_usage

sys.path.insert(0, str(ROOT / "clients"))
import ccswitch

PREFIX = "Dual · 共享 / "
BASE = "/api/api-keys/"
CONFIG = STATE / "sharing.json"


def device_title(entry, model):
    return f'Mio · {entry["name"]} · {model}'


def configuration(key, entry, source, model, models=()):
    tier = entry.get("serviceTier", "default")
    names = list(dict.fromkeys((model, *models)))
    profiles = [
        ccswitch.profile(source.url, key, device_title(entry, name), name, tier)
        for name in names
    ]
    return dict(
        id=entry["id"],
        source=source.id,
        name=entry["name"],
        models=names,
        baseUrl=source.url + "/v1",
        codexUrl=source.url + "/backend-api/codex",
        key=key,
        ccLinks=profiles[1:],
        **profiles[0],
    )


def shared_models(nodes, fast=False):
    # Capture the last inventory before commit() invalidates the status cache.
    # A shared request can land on any participating node.
    inventories = []
    for node in nodes:
        if not node.online:
            continue
        if not node.cache and not node.catalog:
            continue
        names = (node.cache[1]["fastModels" if fast else "models"] if node.cache
                 else node.catalog[3 if fast else 1])
        if fast and not names:
            return []
        if names:
            inventories.append(names)
    if not inventories:
        return []
    return [name for name in inventories[0] if name not in ("gpt-reserve", "codex-auto-review")
            and all(name in others for others in inventories[1:])]


async def import_cc(key, model, tier, *, entry=None, origin=ccswitch.LOCAL):
    if entry:
        name = device_title(entry, model)
        register = ccswitch.register_shared
    else:
        name = f"{ccswitch.NAME} · {model}" + (" · Fast" if tier == "fast" else "")
        register = ccswitch.register_local
    profile = ccswitch.profile(origin, key, name, model, tier)
    try:
        mode = await asyncio.to_thread(register, key, model, name, profile["ccConfig"], tier)
    except (sqlite3.Error, OSError) as exc:
        raise ValueError("无法读取或写入 CC Switch 配置，请检查本机配置文件和权限") from exc
    if mode == "preview":
        # Keep the URL (including the client credential) out of argv and target
        # CC Switch explicitly, not whichever app registered the URL scheme last.
        script = """
        ObjC.import('AppKit');
        const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
        const link = $.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding);
        const url = $.NSURL.URLWithString(link);
        const workspace = $.NSWorkspace.sharedWorkspace;
        if (!workspace.openURLsWithAppBundleIdentifierOptionsAdditionalEventParamDescriptorLaunchIdentifiers(
            [url], 'com.ccswitch.desktop', 0, null, null)) throw Error('CC Switch');
        """
        proc = await asyncio.create_subprocess_exec(
            "/usr/bin/osascript", "-l", "JavaScript", "-e", script,
            stdin=-1, stdout=-3, stderr=-3,
        )
        await proc.communicate(profile["ccLink"].encode())
        if proc.returncode:
            raise ValueError("未能打开 CC Switch 导入窗口，请确认已安装 CC Switch")
    return dict(ok=True, mode=mode, name=name, ccConfig=profile["ccConfig"])


def unnamed(keys):
    """When it was added has its own field. The name only tells it apart."""
    taken = {key["name"] for key in keys}
    return next(name for n in count(1) if (name := f"设备 {n}") not in taken)


class Sharing:
    def __init__(self, nodes, pool):
        self.nodes = nodes
        self.pool = pool
        self.plan = json.loads(CONFIG.read_text()) if CONFIG.exists() else {"members": {}, "keys": []}
        self.lock = asyncio.Lock()
        self.tunnel = None
        self.invites = invitations.Invitations()
        self.bridge_ready = False
        self.retry = None
        self.wake = asyncio.Event()
        self.attempted = asyncio.Event()
        self.pending = set(self.plan.get("pending", []))
        self.usage = {}
        self.checked = 0

    @property
    def home(self):
        return next((s for s in self.nodes.values() if s.cfg.get("publish")), None)

    @property
    def standalone(self):
        return bool(self.home and self.home.cfg.get("standalone"))

    def public_models(self, fast=False):
        nodes = [self.home] if self.standalone else [
            self.nodes[n] for n, ids in self.plan["members"].items() if ids
        ]
        return shared_models(nodes, fast)

    def host_plan(self):
        # Only this node's broker keys cross the SSH connection. Public
        # device keys remain hashed, and the Mac's login stays on the Mac.
        node = self.home
        members = self.plan["members"].get(node.id, [])
        keys = []
        for grant in self.plan["keys"]:
            token = grant["tokens"].get(node.id)
            if grant["active"] and token and set(token["scope"]) <= set(members):
                keys.append(dict(id=grant["id"], name=grant["name"], active=True,
                                 serviceTier=grant.get("serviceTier", "default"),
                                 digest=grant["digest"], tokens={"local": token}))
        return dict(origin=node.url, private=fingerprint(node.token()),
                    keys=keys, members={"local": members})

    async def create_invite(self, key, entry, model):
        if self.standalone:
            if not self.home.online or self.home.id in self.pending or self.home.id not in entry["tokens"]:
                raise ValueError("常驻服务器尚未同步，请稍后重试")
            result = await hosted(self.home, "invite", dict(key=key, model=model))
            return result["link"]
        return self.invites.create(self.home.url, key, entry, model)

    def is_owner(self, token):
        return self.home and self.home.keyfile.is_file() and compare_digest(token, self.home.token())

    def delegated(self, plan):
        return (any(v for k, v in plan["members"].items() if self.home and k != self.home.id)
                or any(k["active"] and k.get("choice") for k in plan["keys"]))

    def replica(self, plan):
        anchor = self.home
        return {
            "private": fingerprint(anchor.token()),
            "delegate": self.delegated(plan),
            "zstdForwarding": True,
            "fixed": [k["digest"] for k in plan["keys"] if k["active"] and k.get("choice")],
            "usageScopes": {
                k["digest"]: k["tokens"][anchor.id]["scope"] for k in plan["keys"]
                if k["active"] and anchor.id in k["tokens"]
            },
            "clients": {
                k["digest"]: k["tokens"].get(anchor.id, {}).get("key")
                for k in plan["keys"]
                if k["active"]
            },
        }

    def save(self):
        self.plan["pending"] = sorted(self.pending)
        save_json(CONFIG, self.plan)

    def schedule_sync(self, *, immediate=False):
        if immediate:
            self.wake.set()
        if not self.retry:
            self.retry = asyncio.create_task(self.retry_sync())

    def connected(self, src):
        if src is self.home:
            self.bridge_ready = False
            self.pending.add(src.id)
        if src.id in self.pending:
            self.schedule_sync(immediate=True)

    def disconnected(self, src):
        if src is self.home:
            self.bridge_ready = False
            self.schedule_sync(immediate=True)

    async def sync_node(self, src, master):
        sid = src.id
        if self.plan["keys"]:
            need = [
                k
                for k in self.plan["keys"]
                if (k["active"] and self.plan["members"].get(sid)) or sid in k["tokens"]
                or any(p["node"] == sid for p in k.get("pins", {}).values())
            ]
            if need:
                ids = await self.ids(src, self.plan) if any(k["active"] for k in need) else []
                for k in need:
                    await self.assign(src, k, ids)
                    for code, pin in list(k.get("pins", {}).items()):
                        if pin["node"] != sid:
                            continue
                        assigned = [i for i in ids if private_id(i) == pin["account"] and k["active"]]
                        await self.pin_token(src, k, pin, assigned)
                        if not assigned:
                            del k["pins"][code]
                    self.save()
        if src is self.home:
            if self.standalone:
                await hosted(src, "policy", self.host_plan())
                return
            if any(k["active"] for k in self.plan["keys"]) and not self.bridge_ready:
                await bridge(src)
                if not src.online or master is not src.proc:
                    return
                self.bridge_ready = True
            await push(src, self.replica(self.plan))

    async def flush(self):
        # Complete a local opt-out immediately. Replicate the exact account set
        # on reconnect, including keys created or revoked during an outage.
        home_id = self.home.id if self.home else None
        for sid in sorted(self.pending, key=lambda k: k == home_id):
            src = self.nodes.get(sid)
            if not src or not src.online:
                continue
            master = src.proc
            try:
                async with asyncio.timeout(20):
                    src.policy_task = asyncio.create_task(self.sync_node(src, master))
                    await src.policy_task
                if not src.online or master is not src.proc:
                    continue
                self.pending.discard(sid)
                src.error = ""
                src.cache = None
                self.save()
            except asyncio.CancelledError:
                # A lost master cancels only this node. Keep the pending plan
                # and preserve cancellation of the enclosing request or worker.
                if asyncio.current_task().cancelling():
                    raise
            except (OSError, RuntimeError, aiohttp.ClientError) as exc:
                print("policy:", sid, type(exc).__name__, file=sys.stderr, flush=True)
                if src.online and master is src.proc:
                    src.error = "共享权限正在等待同步"
                    src.cache = None
            finally:
                src.policy_task = None
        if self.pending:
            self.schedule_sync()

    async def retry_sync(self):
        try:
            while self.pending or self.wake.is_set():
                with suppress(asyncio.TimeoutError):
                    await asyncio.wait_for(self.wake.wait(), 20)
                async with self.lock:
                    self.wake.clear()
                    await self.replica_tunnel()
                    await self.flush()
                    self.attempted.set()
        finally:
            self.retry = None

    async def run_tunnel(self):
        # cloudflared handles reconnects. Only restart an exited process,
        # independently of whether there are policy changes to synchronize.
        delay = 1
        while True:
            started = time.monotonic()
            try:
                process = await asyncio.create_subprocess_exec(
                    shutil.which("cloudflared") or "/opt/homebrew/bin/cloudflared",
                    "--no-autoupdate", "tunnel", "--config", str(STATE / "edge.yml"), "run",
                    stdin=-3, stdout=-3, stderr=-3,
                )
            except OSError as exc:
                reason = type(exc).__name__
            else:
                try:
                    reason = await process.wait()
                finally:
                    await terminate(process)
            if time.monotonic() - started >= 60:
                delay = 1
            print("replica tunnel exited:", reason, "retry in", delay, file=sys.stderr, flush=True)
            await asyncio.sleep(delay)
            delay = min(delay * 2, 30)

    async def stop_tunnel(self):
        if self.tunnel:
            self.tunnel.cancel()
            with suppress(asyncio.CancelledError):
                await self.tunnel
            self.tunnel = None

    async def replica_tunnel(self):
        if self.standalone:
            await self.stop_tunnel()
            return
        # A publishing host can also be reached over the paired connection.
        via_ssh = self.home and self.home.online and self.plan["members"].get(self.home.id)
        if self.delegated(self.plan) or via_ssh:
            if not self.tunnel:
                self.tunnel = asyncio.create_task(self.run_tunnel())
        else:
            await self.stop_tunnel()

    async def close(self):
        for src in self.nodes.values():
            src.on_connect = src.on_disconnect = None
        if self.retry:
            self.retry.cancel()
            with suppress(asyncio.CancelledError):
                await self.retry
        await self.stop_tunnel()

    async def recent(self):
        if not self.plan["keys"] or time.monotonic() < self.checked:
            return
        self.checked = time.monotonic() + 12

        async def usage(src):
            if not src.online or not any(src.id in k["tokens"] for k in self.plan["keys"]):
                return
            try:
                async with asyncio.timeout(1.5):
                    data = await api(src.client, "GET", BASE)
                self.usage.update({k["id"]: k["lastUsedAt"] for k in data if k.get("lastUsedAt")})
            except (OSError, RuntimeError, aiohttp.ClientError):
                return  # Keep the most recent observed usage while the source reconnects.

        await asyncio.gather(*(usage(s) for s in list(self.nodes.values())))

    def connected_nodes(self, item):
        members = self.plan["members"]
        return {
            k: s for k, s in self.nodes.items()
            if members.get(k) and k in item["tokens"] and s.online
            and set(item["tokens"][k]["scope"]) <= set(members[k])
        }

    def device_ready(self, item):
        # A live publishing host can also receive the first request. Its
        # policy is committed only after the reverse bridge and push succeed.
        home = self.home
        if self.standalone:
            return bool(home and item["active"] and home.id in item["tokens"] and home.id not in self.pending)
        return bool(home and item["active"] and self.connected_nodes(item)
                    and not (home.online and home.id in self.pending))

    def annotate(self, rows):
        if not self.home:
            return
        for row in rows:
            ids = self.plan["members"].get(row["id"], [])
            row["shared"] = bool(ids)
            row["privateOnly"] = bool(self.standalone and row["id"] != self.home.id)
            row["issuable"] = row["id"] == self.home.id and (bool(ids) if self.standalone else any(self.plan["members"].values()))
            if not row["manageable"] and ids and not row["accounts"] and not row.get("loading"):
                row["accounts"] = [
                    dict(id=uid, alias="已授权账号 · " + uid[:5], status="offline") for uid in ids
                ]
            for a in row["accounts"]:
                a["shared"] = a["id"] in ids
            if row["id"] == self.home.id:
                row["keys"] = []
                for k in self.plan["keys"]:
                    info = {f: k.get(f) for f in ("id", "name", "active", "createdAt", "lastUsedAt")}
                    info["serviceTier"] = k.get("serviceTier", "default")
                    tokens = list(k["tokens"].values())
                    for pin in k.get("pins", {}).values():
                        tokens.extend(pin["tokens"].values())
                    used = [self.usage.get(t["id"]) for t in tokens]
                    info["lastUsedAt"] = max(filter(None, [k.get("lastUsedAt"), *used]), default=None)
                    info["ready"] = self.device_ready(k)
                    info["pending"] = bool(self.pending.intersection(k["tokens"]) and not k["active"])
                    row["keys"].append(info)

    async def ids(self, source, plan):
        wanted = plan["members"].get(source.id, [])
        if not wanted:
            return []
        rows = (await api(source.client, "GET", "/api/accounts"))["accounts"]
        return [a["accountId"] for a in rows if private_id(a["accountId"]) in wanted]

    async def assign(self, source, entry, ids):
        saved = entry["tokens"].get(source.id)
        scope = sorted(private_id(i) for i in ids)
        if not ids or not entry["active"]:
            if saved:
                obj = await api(source.client, "PATCH", BASE + saved["id"], json={"isActive": False})
                used = obj.get("lastUsedAt") or self.usage.get(saved["id"])
                if used:
                    entry["lastUsedAt"] = max(used, entry.get("lastUsedAt", ""))
                del entry["tokens"][source.id]
            return
        if saved and saved.get("scope") == scope:
            return
        if not saved:
            obj = await api(
                source.client,
                "POST",
                BASE,
                json={"name": PREFIX + entry["name"], "usageSections": "", "assignedAccountIds": ids},
            )
            entry["tokens"][source.id] = {"key": obj["key"], "id": obj["id"]}
        else:
            obj = await api(source.client, "PATCH", BASE + saved["id"], json={"assignedAccountIds": ids})
        if not obj["accountAssignmentScopeEnabled"] or set(obj["assignedAccountIds"]) != set(ids):
            raise RuntimeError("共享范围未正确绑定")
        entry["tokens"][source.id]["scope"] = scope

    async def commit(self, plan, modified, *, issue=False):
        self.plan = plan
        self.pending.update(modified)
        if self.home:
            self.pending.add(self.home.id)
        self.save()
        self.checked = 0
        for src in self.nodes.values():
            src.cache = None
        self.schedule_sync(immediate=issue)
        # A device configuration is created locally. A slow SSH round trip
        # must not keep the one-time key hidden behind a spinning button.
        if issue:
            self.attempted.clear()
            return
        await self.flush()
        await self.replica_tunnel()

    async def share(self, source, uid, enabled):
        if not isinstance(enabled, bool) or not source.admin_port or (enabled and not source.online):
            raise ValueError("需要已连接的私有节点")
        async with self.lock:
            if not self.home:
                raise ValueError("尚未配置共享入口")
            plan = deepcopy(self.plan)
            members = plan["members"].setdefault(source.id, [])
            if enabled == (uid in members):
                return
            if enabled:
                rows = (await api(source.client, "GET", "/api/accounts"))["accounts"]
                if not any(private_id(a["accountId"]) == uid for a in rows):
                    raise ValueError("请刷新账号列表")
                members.append(uid)
            else:
                members.remove(uid)
            await self.commit(plan, [source.id])

    async def issue(self, label, model, tier="default"):
        if not isinstance(label, str) or len(label) > 60 or not label.isprintable():
            raise ValueError("备注最多 60 个可见字符")
        label = label.strip()
        async with self.lock:
            if not self.home:
                raise ValueError("尚未配置公网入口")
            plan = deepcopy(self.plan)
            nodes = [n for n, ids in plan["members"].items() if ids]
            if self.standalone and self.home.id not in nodes:
                raise ValueError("请先在常驻服务器开启账号共享")
            if not nodes:
                raise ValueError("请先在可用节点开启共享")
            if tier not in ("fast", "default"):
                raise ValueError("请选择标准速度或 Fast")
            models = self.public_models(fast=tier == "fast")
            if tier == "fast" and model not in models:
                raise ValueError("当前共享来源未确认支持这个模型的 Fast 模式")
            token = "dual-api-" + secrets.token_urlsafe(32)
            label = label or unnamed(plan["keys"])
            entry = dict(
                id=secrets.token_hex(12),
                name=label,
                serviceTier=tier,
                active=True,
                createdAt=datetime.now(timezone.utc).isoformat(),
                digest=fingerprint(token),
                tokens={},
            )
            result = configuration(token, entry, self.home, model, models)
            plan["keys"].append(entry)
            await self.commit(plan, nodes, issue=True)
        if any(self.nodes[n].online for n in nodes):
            with suppress(asyncio.TimeoutError):
                await asyncio.wait_for(self.attempted.wait(), 0.7)
        result["pending"] = not self.device_ready(entry)
        return result

    async def revoke(self, key_id):
        async with self.lock:
            plan = deepcopy(self.plan)
            entry = next((k for k in plan["keys"] if k["id"] == key_id), None)
            if not entry:
                raise ValueError("无此密钥")
            entry["active"] = False
            self.invites.forget(key_id)
            await self.commit(plan, set(entry["tokens"]) | {p["node"] for p in entry.get("pins", {}).values()})

    async def pin_token(self, source, item, pin, assigned):
        # A single-account source already has a restricted broker key. For
        # multiple grants on one host, enforce the choice at the broker too.
        token = item["tokens"].get(source.id)
        if not pin["tokens"] and (not assigned or (token and token["scope"] == [pin["account"]])):
            return
        record = dict(tokens=pin["tokens"], active=item["active"], name=item["name"] + " · Mio")
        await self.assign(source, record, assigned)

    @staticmethod
    def pin_routes(item, scopes):
        routes = {}
        for code, pin in item.get("pins", {}).items():
            sid, uid = pin["node"], pin["account"]
            if uid not in scopes.get(sid, ()):
                continue
            token = pin["tokens"].get(sid) or item["tokens"][sid]
            if token["scope"] == [uid]:
                routes[code] = (sid, uid, token["key"])
        return routes

    @staticmethod
    def account_code(item, sid, uid):
        return "acct-" + private_id(item["id"] + "/" + sid + "/" + uid)

    async def panel(self, req, item, nodes, scopes):
        # Do not reveal the host, account identifier or email to a device.
        rows = await asyncio.gather(*(read_pool(s) for s in nodes.values()))
        options, choices = [], {}
        for row in rows:
            sid = row["id"]
            for a in row["accounts"]:
                uid = a["id"]
                if uid not in scopes[sid]:
                    continue
                code = self.account_code(item, sid, uid)
                available = not row.get("quotaError") and score(a) is not None
                options.append(dict(id=code, label="账号 " + code[5:11].upper(), active=available,
                                    plan=a["plan"], primary=a["primary"], weekly=a["weekly"], monthly=a["monthly"],
                                    resetPrimary=a.get("resetPrimary"), resetWeekly=a.get("resetWeekly"),
                                    resetMonthly=a.get("resetMonthly")))
                if available:
                    choices[code] = (sid, uid)
        if req.method == "POST":
            if req.content_type != "application/json" or not req.content_length or req.content_length > 256:
                return reject(400, "bad_choice", "请选择一个共享账号")
            try:
                data = await req.json()
            except ValueError:
                return reject(400, "bad_choice", "请选择一个共享账号")
            code = data.get("selection") if isinstance(data, dict) else None
            if not isinstance(code, str) or (code != "auto" and code not in choices):
                return reject(409, "not_available", "账号不可用，请刷新后重选")
            async with self.lock:
                if not any(k is item for k in self.plan["keys"]) or not item["active"]:
                    return reject(403, "access_changed", "共享范围已更新")
                if not self.home.online or not (self.bridge_ready or self.standalone):
                    return reject(503, "pending", "共享节点尚未同步")
                if code != "auto":
                    sid, uid = choices[code]
                    pin = item.setdefault("pins", {}).setdefault(code, dict(node=sid, account=uid, tokens={}))
                    ids = [i for i in await self.ids(nodes[sid], self.plan) if private_id(i) == uid]
                    if not ids:
                        return reject(409, "not_available", "账号已不再共享")
                    await self.pin_token(nodes[sid], item, pin, ids)
                    self.save()
                plan = deepcopy(self.plan)
                chosen = next(k for k in plan["keys"] if k["id"] == item["id"])
                chosen["choice"] = None if code == "auto" else code
                if not self.home.local and not self.standalone:
                    await push(self.home, self.replica(plan))
                item["choice"] = chosen["choice"]
                self.save()
        if item not in self.plan["keys"]:
            return reject(403, "access_changed", "共享范围已更新")
        recent = self.pool.find([ident("recent", item["id"])])
        if not any(a["id"] == recent for a in options):
            recent = None
        return web.json_response(dict(accounts=options, recent=recent, selection=item.get("choice") or "auto"),
                                 headers={"Cache-Control":"no-store"})

    async def handle(self, req):
        path = req.rel_url.raw_path
        if path == invitations.PATH and req.method == "GET":
            return invitations.landing()
        if path == invitations.PATH and req.method == "POST":
            card = self.invites.redeem(bearer(req), self.home and self.home.url, self.plan["keys"])
            if not card:
                return reject(410, "invite_expired", "链接已用过或已过期，请重新获取。")
            key, entry, model = card
            data = ccswitch.profile(self.home.url, key, device_title(entry, model), model,
                                    entry.get("serviceTier", "default"))
            return web.json_response(data, headers={"Cache-Control": "private, no-store"})
        panel = path == "/v1/mio/accounts" and req.method in ("GET", "POST")
        if not panel and not valid(req, path):
            return reject(404, "not_found", "Unknown API route")
        token = bearer(req)
        anchor = self.home
        # Both tunnel connectors can receive the owner's model-only request.
        # Serve it exclusively through the paired node, never through the pool
        # or the same public URL that delivered it here.
        if not panel and token and self.is_owner(token):
            if not anchor.online:
                return reject(503, "unavailable", "The paired model node is disconnected")
            if activity := req.get("mio_activity"):
                activity.device, activity.source = "local", anchor.id
            return await guarded(req, anchor, path, token, tunnel=not anchor.local)
        digest = fingerprint(token)
        item = next((k for k in self.plan["keys"] if k["active"] and k["digest"] == digest), None)
        if not item:
            return reject(401, "invalid_api_key", "A valid client API key is required")
        if activity := req.get("mio_activity"):
            activity.device = item["id"]
        nodes = self.connected_nodes(item)
        scopes = {n: list(item["tokens"][n]["scope"]) for n in nodes}
        if panel:
            return await self.panel(req, item, nodes, scopes)
        if is_usage(req, path):
            return await usage_view(nodes, scopes)
        pins = self.pin_routes(item, scopes)
        credentials = {n: item["tokens"][n]["key"] for n in nodes}
        choice = item.get("choice")

        async def send(route, owner):
            if route in pins:
                selected, uid, credential = pins[route]
                assigned = [uid]
            else:
                selected = route
                if selected not in nodes:
                    return reject(503, "no_shared_account", "The original shared node is unavailable")
                assigned = scopes[selected]
                credential = credentials[selected]
            if activity := req.get("mio_activity"):
                activity.source = selected
            source = nodes[selected]
            scope = frozenset(assigned)

            def authorized(established=False):
                # Plan edits replace all objects. Track the actual grant rather
                # than closing unrelated streams when another device changes.
                current = next((k for k in self.plan["keys"] if k["id"] == item["id"]
                                and k["active"] and k["digest"] == digest), None)
                if (not current or self.nodes.get(selected) is not source or not source.online
                        or (not established and current.get("choice") != choice)
                        or not scope.issubset(self.plan["members"].get(selected, ()))):
                    return False
                broker = current["tokens"].get(selected)
                if not broker or not scope.issubset(broker["scope"]):
                    return False
                if route in pins:
                    pin = current.get("pins", {}).get(route)
                    if not pin or pin["node"] != selected or pin["account"] != uid:
                        return False
                    broker = pin["tokens"].get(selected) or broker
                return scope == frozenset(broker["scope"]) and compare_digest(broker["key"], credential)

            if not authorized():
                return reject(403, "access_changed", "Sharing policy changed")
            if path.endswith(("/responses", "/chat/completions")):
                # Only attribute a request when the broker key names one grant.
                code = self.account_code(item, selected, assigned[0]) if len(assigned) == 1 else "pool"
                owner.recent = (ident("recent", item["id"]), code)
            return await guarded(req, source, path, credential, owner,
                                 tunnel=not source.local, authorized=authorized)

        return await self.pool.forward(
            req, nodes, self.home.id, True, send, members=scopes, namespace=item["id"],
            pins=pins, choice=choice
        )
