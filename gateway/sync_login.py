"""Keep a locally enrolled, short-lived grant aligned with its native owner."""

import asyncio
import json
import os
from pathlib import Path
import sys
import time
import aiohttp
from enroll import ATTACH, api, backend, enroll, native_grant
from node import native_bin


async def native_renew():
    # Only the local CLI can renew its own login. No refresh credential is sent to the gateway.
    env = dict(os.environ, CODEX_HOME=str(Path.home() / ".codex"))
    for name in ("OPENAI_API_KEY", "OPENAI_BASE_URL", "CODEX_API_KEY"):
        env.pop(name, None)
    p = await asyncio.create_subprocess_exec(
        native_bin(),
        "-c",
        'model_provider="openai"',
        "app-server",
        "--listen",
        "stdio://",
        stdin=-1,
        stdout=-1,
        stderr=-3,
        env=env,
        cwd=Path.home(),
        limit=4 * 1024 * 1024,
    )

    async def rpc(method, params, seq=None):
        msg = {"method": method, "params": params}
        if seq is not None:
            msg["id"] = seq
        p.stdin.write(json.dumps(msg).encode() + b"\n")
        await p.stdin.drain()
        if seq is None:
            return
        while raw := await p.stdout.readline():
            obj = json.loads(raw)
            if obj.get("id") == seq:
                if "error" in obj:
                    raise RuntimeError("本机授权需要更新")
                return
        raise RuntimeError("无法访问本机登录状态")

    try:
        async with asyncio.timeout(40):
            await rpc(
                "initialize", {"clientInfo": {"name": "dual", "title": "Dual", "version": "1.0"}}, 1
            )
            await rpc("initialized", {})
            await rpc("account/read", {"refreshToken": True}, 2)
    finally:
        p.stdin.close()
        if p.returncode is None:
            try:
                await asyncio.wait_for(p.wait(), 3)
            except asyncio.TimeoutError:
                p.kill()
                await p.wait()


async def sync_login():
    renew_after = 0
    warned = False
    failed_mtime = None
    retry_after = 0.0
    while True:
        if ATTACH.exists():
            native = Path.home() / ".codex/auth.json"
            cur_mtime = None
            try:
                cur_mtime = native.stat().st_mtime_ns if native.is_file() else None
            except OSError:
                cur_mtime = None
            if failed_mtime is not None and cur_mtime == failed_mtime and time.monotonic() < retry_after:
                await asyncio.sleep(30)
                continue
            try:
                async with backend() as s:
                    old = json.loads(ATTACH.read_text())
                    if (
                        old.get("active")
                        and old.get("expires")
                        and cur_mtime is not None
                        and cur_mtime == old["mtime"]
                        and old["expires"] / 1000 < time.time() + 43200
                        and time.monotonic() >= renew_after
                    ):
                        renew_after = time.monotonic() + 900
                        accounts = (await api(s, "GET", "/api/accounts"))["accounts"]
                        if any(
                            a["accountId"] == old["account"]
                            and a["status"] != "paused"
                            and native_grant(a)
                            for a in accounts
                        ):
                            await native_renew()
                    await enroll(s)
                    warned = False
                    failed_mtime = None
                    retry_after = 0.0
            except (OSError, RuntimeError, asyncio.TimeoutError, aiohttp.ClientError, ValueError) as exc:
                if not warned:
                    print("native login update:", type(exc).__name__, file=sys.stderr, flush=True)
                warned = True
                failed_mtime = cur_mtime
                retry_after = time.monotonic() + 600
        await asyncio.sleep(30)
