#!/usr/bin/env python3
"""Register the local Mio gateway as an inactive Codex card in CC Switch 3.20.1."""

import argparse
import json
import os
from pathlib import Path
import plistlib
import re
import sqlite3
import stat
import subprocess
import time
from urllib.parse import quote, urlencode

CARD = "dual-next-loopback"
CARD_PREFIX = "mio-local-"
NAME = "Mio · 本机模型网关"
LOCAL = "http://127.0.0.1:19420"
DEFAULT_URL = LOCAL + "/v1"
DEFAULT_MODEL = "gpt-6.3-astra"


def config(url=DEFAULT_URL, model=DEFAULT_MODEL, websockets=True):
    # The only credential accepted here is a client key scoped to the local gateway.
    url = url.rstrip("/")
    match = re.fullmatch(r"http://127\.0\.0\.1:([1-9][0-9]{0,4})/(?:backend-api/codex|v1)", url)
    if not match or int(match[1]) > 65535:
        raise ValueError("请使用 127.0.0.1 上的本机网关地址")
    return catalog_config(url, model, websockets)


def catalog_config(url, model, websockets=True):
    if not isinstance(model, str) or not re.fullmatch(r"[a-zA-Z0-9_.:/-]+", model):
        raise ValueError("模型标识不合法")
    # CC Switch fetches the OpenAI /v1/models list. Codex /model needs the
    # native catalog with reasoning levels and context limits instead.
    catalog = url.removesuffix("/v1").removesuffix("/backend-api/codex") + "/backend-api/codex/models"
    # 'custom' is CC Switch's shared Codex session bucket on this version.
    return f'''model_provider = "custom"
model = "{model}"
model_reasoning_effort = "high"

[features]
api_key_model_discovery = true

[model_providers.custom]
name = "openai"
base_url = {json.dumps(url)}
model_catalog_url = {json.dumps(catalog)}
wire_api = "responses"
supports_websockets = {str(websockets).lower()}
requires_openai_auth = true
'''


def profile(origin, key, name, model):
    # v3.20.1 rebuilds Codex TOML from one model even with a base64 config.
    # Use its supported endpoint and return the complete TOML separately.
    endpoint = origin + "/v1"
    options = dict(resource="provider", app="codex", name=name, endpoint=endpoint,
                   homepage=origin, apiKey=key, model=model, enabled="false")
    return dict(model=model, ccConfig=catalog_config(endpoint, model),
                ccLink="ccswitch://v1/import?" + urlencode(options, quote_via=quote))


def read_local_key(path):
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), "rb") as f:
        info = os.fstat(f.fileno())
        if (
            not stat.S_ISREG(info.st_mode)
            or info.st_uid != os.getuid()
            or stat.S_IMODE(info.st_mode) not in (0o600, 0o400)
        ):
            raise ValueError("请使用当前用户所有、权限为 0600 或 0400 的本机网关密钥文件")
        key = f.read().strip()
    if not re.fullmatch(rb"[A-Za-z0-9._~+/=-]{16,}", key):
        raise ValueError("需要单行本机网关密钥")
    return key.decode("ascii")


def add_card(db, card, name, key, toml):
    settings = {"auth": {"OPENAI_API_KEY": key}, "config": toml}
    db.execute(
        """INSERT INTO providers
           (id,app_type,name,settings_config,category,created_at,meta,is_current,in_failover_queue)
           VALUES (?,'codex',?,?,'third_party',?,?,0,0)""",
        (
            card,
            name,
            json.dumps(settings),
            int(time.time() * 1000),
            json.dumps({"apiFormat": "openai_responses", "commonConfigEnabled": True}),
        ),
    )


def running():
    return subprocess.run(
        ["/usr/bin/pgrep", "-x", "-u", str(os.getuid()), "cc-switch"], stdout=subprocess.DEVNULL
    ).returncode != 1


def register_local(key, model, name, toml):
    """Only append an inactive profile when the supported local database is idle."""
    root = Path.home() / ".cc-switch"
    database = root / "cc-switch.db"
    settings = root / "settings.json"
    info = Path("/Applications/CC Switch.app/Contents/Info.plist")
    if running() or not all(p.is_file() for p in (info, settings, database)):
        return "preview"
    if plistlib.loads(info.read_bytes()).get("CFBundleShortVersionString") != "3.20.1":
        return "preview"
    if not json.loads(settings.read_text()).get("preserveCodexOfficialAuthOnSwitch"):
        return "preview"
    if database.stat().st_mode & 0o044 and root.stat().st_mode & 0o011:
        return "preview"
    card = CARD_PREFIX + quote(model, safe="")
    db = sqlite3.connect(database.as_uri() + "?mode=rw", uri=True)
    try:
        with db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute(
                "SELECT settings_config FROM providers WHERE app_type='codex' AND id=?", (card,)
            ).fetchone()
            if row:
                stored = json.loads(row[0])
                if stored.get("config") == toml and stored.get("auth", {}).get("OPENAI_API_KEY") == key:
                    return "existing"
                return "preview"
            add_card(db, card, name, key, toml)
    finally:
        db.close()
    return "registered"


def manage(db, options, local_id):
    if options.action == "status":
        rows = db.execute(
            "SELECT id,is_current FROM providers WHERE app_type='codex' AND (id=? OR id LIKE ?)",
            (CARD, CARD_PREFIX + "%"),
        ).fetchall()
        active = any(current or local_id == card for card, current in rows)
        return "已启用" if active else "已添加，尚未启用" if rows else "未添加"
    row = db.execute(
        "SELECT is_current FROM providers WHERE app_type='codex' AND id=?", (CARD,)
    ).fetchone()
    if options.action == "remove":
        if row and (row[0] or local_id == CARD):
            raise ValueError("请先在 CC Switch 切回其他供应商，再退出并移除 Mio")
        if row:
            db.execute("DELETE FROM providers WHERE app_type='codex' AND id=?", (CARD,))
        return "已移除" if row else "未添加"
    if row:
        return "已有供应商，未覆盖。如需更换密钥请先移除旧卡后重新导入"
    add_card(db, CARD, NAME, read_local_key(options.key_file),
             config(options.url, options.model, not options.http_only))
    return "已添加，尚未启用。可在 CC Switch 的 Codex 页切换"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    install = sub.add_parser("install")
    install.add_argument("--key-file", type=Path, required=True)
    install.add_argument("--url", default=DEFAULT_URL)
    install.add_argument("--model", default=DEFAULT_MODEL)
    install.add_argument("--http-only", action="store_true")
    sub.add_parser("status")
    sub.add_parser("remove")
    options = parser.parse_args()
    root = Path.home() / ".cc-switch"
    db_path = root / "cc-switch.db"
    write = options.action != "status"
    if write and running():
        raise ValueError("请完全退出 CC Switch 后再导入或移除")
    local = json.loads((root / "settings.json").read_text())
    if options.action == "install":
        if not local.get("preserveCodexOfficialAuthOnSwitch"):
            raise ValueError("请先在 CC Switch 中开启保留 Codex 官方登录")
        if db_path.stat().st_mode & 0o044 and root.stat().st_mode & 0o011:
            raise ValueError("本机密钥需要私密存储，请先执行 chmod 600 ~/.cc-switch/cc-switch.db")
    db = sqlite3.connect(db_path.as_uri() + ("?mode=rw" if write else "?mode=ro"), uri=True)
    try:
        with db:
            if write:
                db.execute("PRAGMA foreign_keys=ON")
                db.execute("BEGIN IMMEDIATE")
            result = manage(db, options, local.get("currentProviderCodex"))
    finally:
        db.close()
    print(NAME, result)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, sqlite3.Error) as exc:
        raise SystemExit(str(exc))
