"""One client key, one separately scoped codex-lb credential per enrolled node."""

import asyncio
from copy import deepcopy
from datetime import datetime, timezone
from hmac import compare_digest
import json
from contextlib import suppress
import sys
import time
import secrets
import shutil
from urllib.parse import urlencode, quote
import aiohttp
from enroll import STATE, api, save_json
from edge import guarded
from links import terminate
from pool import Owner, private_id
from share_policy import fingerprint, push, bridge
from transport import bearer, reject, valid

PREFIX = "Dual · 共享 / "
BASE = "/api/api-keys/"
CONFIG = STATE / "sharing.json"


def configuration(key, entry, source, model):
    url = source.url + "/backend-api/codex"
    cc = "ccswitch://v1/import?" + urlencode(
        {
            "resource": "provider",
            "app": "codex",
            "name": "Mio · " + entry["name"],
            "endpoint": url,
            "homepage": source.url,
            "apiKey": key,
            "model": model,
            "enabled": "false",
        },
        quote_via=quote,
    )
    return dict(
        id=entry["id"],
        source=source.id,
        name=entry["name"],
        model=model,
        baseUrl=source.url + "/v1",
        codexUrl=url,
        key=key,
        ccLink=cc,
    )


class Sharing:
    def __init__(self, nodes, pool):
        self.nodes = nodes
        self.pool = pool
        self.plan = json.loads(CONFIG.read_text()) if CONFIG.exists() else {"members": {}, "keys": []}
        self.lock = asyncio.Lock()
        self.tunnel = None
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

    def delegated(self, plan):
        return any(v for k, v in plan["members"].items() if self.home and k != self.home.id)

    def replica(self, plan):
        anchor = self.home
        return {
            "private": fingerprint(anchor.token()),
            "delegate": self.delegated(plan),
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
            ]
            if need:
                ids = await self.ids(src, self.plan) if any(k["active"] for k in need) else []
                for k in need:
                    await self.assign(src, k, ids)
                    self.save()
        if src is self.home:
            if self.delegated(self.plan) and not self.bridge_ready:
                await bridge(src)
                if not src.online or master is not src.proc:
                    return
                self.bridge_ready = True
            await push(src, self.replica(self.plan))

    async def flush(self):
        # Complete a local opt-out immediately. Replicate the exact account set
        # on reconnect, including keys created or revoked during an outage.
        for sid in sorted(self.pending, key=lambda k: k == self.home.id):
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
        retry_tunnel = False
        try:
            while self.pending or self.wake.is_set() or retry_tunnel:
                with suppress(asyncio.TimeoutError):
                    await asyncio.wait_for(self.wake.wait(), 20)
                async with self.lock:
                    self.wake.clear()
                    try:
                        await self.replica_tunnel()
                        retry_tunnel = False
                    except OSError as exc:
                        retry_tunnel = True
                        print("replica tunnel:", type(exc).__name__, file=sys.stderr, flush=True)
                    await self.flush()
                    self.attempted.set()
        finally:
            self.retry = None

    async def replica_tunnel(self):
        # The Mac can relay a device request over the private link even if the
        # publishing host's tunnel drops. Forwarding never adds a pool member.
        via_ssh = self.home and self.home.online and self.plan["members"].get(self.home.id)
        if self.delegated(self.plan) or via_ssh:
            if not self.tunnel or self.tunnel.returncode is not None:
                self.tunnel = await asyncio.create_subprocess_exec(
                    shutil.which("cloudflared") or "/opt/homebrew/bin/cloudflared",
                    "--no-autoupdate",
                    "tunnel",
                    "--config",
                    str(STATE / "edge.yml"),
                    "run",
                    stdin=-3,
                    stdout=-3,
                    stderr=-3,
                )
        elif self.tunnel:
            await terminate(self.tunnel)
            self.tunnel = None

    async def close(self):
        for src in self.nodes.values():
            src.on_connect = src.on_disconnect = None
        if self.retry:
            self.retry.cancel()
            with suppress(asyncio.CancelledError):
                await self.retry
        await terminate(self.tunnel)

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

    def annotate(self, rows):
        if not self.home:
            return
        for row in rows:
            ids = self.plan["members"].get(row["id"], [])
            row["shared"] = bool(ids)
            row["issuable"] = row["id"] == self.home.id and any(self.plan["members"].values())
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
                    used = [self.usage.get(t["id"]) for t in k["tokens"].values()]
                    info["lastUsedAt"] = max(filter(None, [k.get("lastUsedAt"), *used]), default=None)
                    info["pending"] = bool(self.pending and not k["active"] and k["tokens"])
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

    async def issue(self, label, model):
        if not isinstance(label, str) or len(label) > 60 or not label.isprintable():
            raise ValueError("备注最多 60 个可见字符")
        label = label.strip() or datetime.now().strftime("设备 %m-%d %H:%M:%S")
        async with self.lock:
            if not self.home:
                raise ValueError("尚未配置公网入口")
            plan = deepcopy(self.plan)
            nodes = [n for n, ids in plan["members"].items() if ids]
            if not nodes:
                raise ValueError("请先在可用节点开启共享")
            token = "dual-api-" + secrets.token_urlsafe(32)
            entry = dict(
                id=secrets.token_hex(12),
                name=label,
                active=True,
                createdAt=datetime.now(timezone.utc).isoformat(),
                digest=fingerprint(token),
                tokens={},
            )
            plan["keys"].append(entry)
            await self.commit(plan, nodes, issue=True)
            result = configuration(token, entry, self.home, model)
        if any(self.nodes[n].online for n in nodes):
            with suppress(asyncio.TimeoutError):
                await asyncio.wait_for(self.attempted.wait(), 0.7)
        result["pending"] = bool(self.pending)
        return result

    async def revoke(self, key_id):
        async with self.lock:
            plan = deepcopy(self.plan)
            entry = next((k for k in plan["keys"] if k["id"] == key_id), None)
            if not entry:
                raise ValueError("无此密钥")
            entry["active"] = False
            await self.commit(plan, list(entry["tokens"]))

    async def handle(self, req):
        path = req.rel_url.raw_path
        if not valid(req, path):
            return reject(404, "not_found", "Unknown API route")
        token = bearer(req)
        anchor = self.home
        # Both tunnel connectors can receive the owner's model-only request.
        # Serve it exclusively through the paired node, never through the pool
        # or the same public URL that delivered it here.
        if token and anchor and anchor.keyfile.is_file() and compare_digest(token, anchor.token()):
            if not anchor.online:
                return reject(503, "unavailable", "The paired model node is disconnected")
            return await guarded(req, anchor.client, path, token)
        digest = fingerprint(token)
        item = next((k for k in self.plan["keys"] if k["active"] and k["digest"] == digest), None)
        if not item:
            return reject(401, "invalid_api_key", "A valid client API key is required")
        members = self.plan["members"]
        nodes = {
            k: s
            for k, s in self.nodes.items()
            if members.get(k)
            and k in item["tokens"]
            and s.online
            and set(item["tokens"][k]["scope"]) <= set(members[k])
        }
        selected = await self.pool.choose(
            req, nodes, self.home.id, True, members=members, namespace=item["id"]
        )
        if selected not in nodes:
            return reject(503, "no_shared_account", "The original shared node is unavailable")
        source = nodes[selected]
        if item not in self.plan["keys"] or not self.plan["members"].get(selected):
            return reject(403, "access_changed", "Sharing policy changed")
        return await guarded(
            req,
            source.client,
            path,
            item["tokens"][selected]["key"],
            Owner(self.pool, selected, item["id"]),
        )
