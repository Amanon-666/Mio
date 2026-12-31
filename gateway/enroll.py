"""Local owner enrollment. No login file, session cookie or refresh credential crosses hosts."""

from pathlib import Path
import sys, os, time, json, secrets, asyncio
from contextlib import asynccontextmanager
from hmac import compare_digest
from urllib.parse import quote
import aiohttp
from node import STATE, SOCKET

KEY = STATE / "owner.key"
ATTACH = STATE / "native.json"
CLIENT_KEY = STATE / "desktop.key"
ORIGIN = "http://localhost"


def save(path, data):
    tmp = path.with_name(path.name + "." + secrets.token_hex(6))
    with open(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as f:
        f.write(data)
    os.replace(tmp, path)


def save_json(path, data):
    save(path, json.dumps(data, indent=2, ensure_ascii=False) + "\n")


@asynccontextmanager
async def backend(sock=SOCKET):
    async with aiohttp.ClientSession(
        connector=aiohttp.UnixConnector(path=str(sock)),
        timeout=aiohttp.ClientTimeout(total=45),
        trust_env=False,
    ) as session:
        yield session


async def api(session, method, endpoint, **kwargs):
    async with session.request(
        method, ORIGIN + endpoint, allow_redirects=False, auto_decompress=True, **kwargs
    ) as resp:
        if not 200 <= resp.status < 300:
            raise RuntimeError(
                f"codex-lb {method} {endpoint.split('/')[2]} responded HTTP {resp.status}"
            )
        return await resp.json() if resp.status != 204 else None


async def secure(session):
    cfg = await api(session, "GET", "/api/settings")
    wanted = dict(
        apiKeyAuthEnabled=True,
        autoRedeemResetCreditsBeforeExpiry=False,
        guestAccessEnabled=False,
        importWithoutOverwrite=False,
        limitWarmupEnabled=False,
    )
    if any(cfg.get(k) != v for k, v in wanted.items()):
        cfg = await api(
            session, "PUT", "/api/settings", json=dict(expectedVersion=cfg["version"], **wanted)
        )
    if not cfg.get("apiKeyAuthEnabled"):
        raise RuntimeError("Proxy authentication required")


async def allow_overwrite_import(session):
    cfg = await api(session, "GET", "/api/settings")
    if cfg.get("importWithoutOverwrite"):
        await api(
            session,
            "PUT",
            "/api/settings",
            json={"expectedVersion": cfg["version"], "importWithoutOverwrite": False},
        )


async def delete_account_best_effort(session, account_id):
    if not account_id:
        return
    try:
        await api(
            session,
            "DELETE",
            "/api/accounts/" + quote(account_id, safe="") + "?delete_history=true",
        )
    except (OSError, RuntimeError, asyncio.TimeoutError, aiohttp.ClientError):
        pass


async def issue_key(session, name, location):
    if location.exists():
        return
    created = await api(session, "POST", "/api/api-keys/", json={"name": name})
    save(location, created["key"] + "\n")


def native_grant(account):
    return ((account.get("auth") or {}).get("refresh") or {}).get("state") == "missing"


async def enroll(session, initial=False):
    from app.core.auth import (
        parse_auth_json,
        claims_from_auth,
        generate_unique_account_id,
        token_expiry_epoch_ms,
    )

    # The native client owns renewal. Only the current short-lived grant goes to the
    # same owner's local broker, which may not rotate the native app's refresh token.
    source = Path.home() / ".codex/auth.json"
    old = json.loads(ATTACH.read_text()) if ATTACH.exists() else None
    if not initial and not old:
        return
    if not source.is_file():
        if old and old.get("active"):
            await detach(session, old)
        if initial:
            raise RuntimeError("请在本机登录 Codex 或在账号面板独立添加账号。")
        return
    st = source.stat()
    if st.st_uid != os.getuid() or st.st_mode & 0o077:
        raise RuntimeError("登录文件权限不符合当前用户要求")
    if old and old.get("mtime") == st.st_mtime_ns and old.get("active"):
        return
    raw = source.read_bytes()
    try:
        # CC Switch presents Dual's own client key in place of native auth.
        # Preserve the already-enrolled short-lived session until it expires.
        if old and CLIENT_KEY.exists():
            client = json.loads(raw).get("OPENAI_API_KEY")
            if (
                isinstance(client, str)
                and client.isascii()
                and compare_digest(client, CLIENT_KEY.read_text().strip())
            ):
                return
        identity = parse_auth_json(raw)
    except ValueError:
        if old and old.get("active"):
            await detach(session, old)
        if initial:
            raise RuntimeError("此登录无法接入，请在账号管理中独立登录。") from None
        return
    claims = claims_from_auth(identity)
    expires = token_expiry_epoch_ms(identity.tokens.access_token)
    if not claims.account_id or (expires and expires <= 1000 * time.time()):
        raise RuntimeError("本机 Codex 需要更新登录状态")
    uid = generate_unique_account_id(
        claims.account_id, claims.email, claims.workspace_id, claims.workspace_label
    )
    if old and old["account"] != uid:
        if old.get("active"):
            await detach(session, old)
        if not initial:
            return
    accounts = (await api(session, "GET", "/api/accounts"))["accounts"]
    existing = next((a for a in accounts if a["accountId"] == uid), None)
    # A fresh OAuth login in the dashboard supersedes the native short-lived grant.
    if existing and old and old["account"] == uid and not native_grant(existing):
        ATTACH.unlink(missing_ok=True)
        if initial:
            raise RuntimeError("同一账号已在网关独立登录")
        return
    if existing and (not old or old["account"] != uid):
        raise RuntimeError("请先确认同一账户未被独立管理，不覆盖已接入的授权")
    if not initial and old and old.get("active") and not existing:
        ATTACH.unlink()
        return
    if existing and existing["status"] == "paused" and old.get("active") and not initial:
        return
    if existing:
        await allow_overwrite_import(session)
    grant = {
        "tokens": {
            "account_id": claims.account_id,
            "id_token": identity.tokens.id_token,
            "access_token": identity.tokens.access_token,
            "refresh_token": "",
        }
    }
    form = aiohttp.FormData()
    form.add_field(
        "auth_json", json.dumps(grant).encode(), filename="auth.json", content_type="application/json"
    )
    saved = await api(session, "POST", "/api/accounts/import", data=form)
    if saved["accountId"] != uid:
        await delete_account_best_effort(session, saved.get("accountId"))
        raise RuntimeError("身份不符，未绑定")
    save_json(ATTACH, {"account": uid, "active": True, "mtime": st.st_mtime_ns, "expires": expires})


async def detach(session, old):
    accounts = (await api(session, "GET", "/api/accounts"))["accounts"]
    current = next((a for a in accounts if a["accountId"] == old["account"]), None)
    if current and not native_grant(current):
        ATTACH.unlink(missing_ok=True)
        return
    if current:
        await api(session, "POST", "/api/accounts/" + quote(old["account"], safe="") + "/pause")
    save_json(ATTACH, dict(old, active=False))


async def main(mode):
    os.umask(0o077)
    async with backend() as session:
        await secure(session)
        if mode == "attach":
            await enroll(session, True)
        elif mode == "detach":
            if ATTACH.exists():
                await detach(session, json.loads(ATTACH.read_text()))
                ATTACH.unlink(missing_ok=True)
        elif mode == "prepare":
            await issue_key(session, "Dual · 本机", KEY)
            if not CLIENT_KEY.exists():
                save(CLIENT_KEY, "dual-local-" + secrets.token_urlsafe(32) + "\n")
        else:
            raise SystemExit("attach | detach | prepare")
        data = (await api(session, "GET", "/api/accounts"))["accounts"]
        print("api_auth=on accounts=", len(data), "status=", [a["status"] for a in data])


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1]))
