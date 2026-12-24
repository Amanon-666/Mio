#!/usr/bin/env python3
"""Build CC Switch Codex profiles and register Mio cards on macOS 3.20.1."""

import argparse
from base64 import urlsafe_b64encode
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import subprocess
import sys
import time
from urllib.parse import parse_qs, quote, urlencode, urlsplit
from usage import usage_query, usage_metadata
from portable.cc_legacy import codex_url, edit_config, legacy_db, legacy_installed, value

CARD = "dual-next-loopback"
CARD_PREFIX = "mio-local-"
NAME = "Mio · 本机模型网关"
LOCAL = "http://127.0.0.1:19420"
DEFAULT_URL = LOCAL + "/backend-api/codex"
DEFAULT_MODEL = "gpt-6.3-astra"


def config(url=DEFAULT_URL, model=DEFAULT_MODEL, websockets=True, service_tier="default"):
    # The only credential accepted here is a client key scoped to the local gateway.
    url = url.rstrip("/")
    match = re.fullmatch(r"http://127\.0\.0\.1:([1-9][0-9]{0,4})/(?:backend-api/codex|v1)", url)
    if not match or int(match[1]) > 65535:
        raise ValueError("请使用 127.0.0.1 上的本机网关地址")
    return catalog_config(url, model, websockets, service_tier)


def catalog_config(url, model, websockets=True, service_tier="default"):
    if not isinstance(model, str) or not re.fullmatch(r"[a-zA-Z0-9_.:/-]+", model):
        raise ValueError("模型标识不合法")
    if service_tier not in ("default", "fast"):
        raise ValueError("请选择标准速度或 Fast")
    origin = re.sub(r"/(?:fast/)?(?:v1|backend-api/codex)$", "", url.rstrip("/"))
    # The catalog is always at the normal origin, even on the Fast route.
    catalog = origin + "/backend-api/codex/models"
    url = codex_url(origin, service_tier)
    return f'''model_provider = "custom"
model = "{model}"
model_reasoning_effort = "high"
service_tier = "{service_tier}"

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


def profile(origin, key, name, model, service_tier="default", websockets=True):
    origin = origin.rstrip("/")
    endpoint = codex_url(origin, service_tier)
    toml = catalog_config(endpoint, model, websockets, service_tier)
    # CC fills endpoint, model, Responses and auth from the link. Keep
    # only the extra provider settings in the JSON understood by its preview.
    extra = ('model_reasoning_effort="high"\n[model_providers.custom]\nname="openai"\n'
             'model_catalog_url=' + json.dumps(origin + "/backend-api/codex/models") +
             '\nsupports_websockets=' + str(websockets).lower())
    packed = json.dumps({"config": extra}, separators=(",", ":")).encode()
    options = dict(resource="provider", app="codex", name=name, endpoint=endpoint,
                   apiKey=key, model=model, config=urlsafe_b64encode(packed).decode("ascii"))
    options.update(usage_query())
    return dict(model=model, serviceTier=service_tier, ccConfig=toml,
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
            json.dumps({"apiFormat": "openai_responses", "commonConfigEnabled": True, **usage_metadata()}),
        ),
    )


def card_selection(config):
    # A user can edit a card without changing its id or title. Ignore models
    # in named profiles and look for the old Fast URL only on Mio's provider.
    root = re.split(r"(?m)^[ \t]*\[", config, maxsplit=1)[0]
    section = re.search(r"(?ms)^[ \t]*\[model_providers\.custom\](.*?)(?=^[ \t]*\[|\Z)", config)
    url = value(section[1], "base_url") if section else None
    tier = value(root, "service_tier") or "default"
    if tier == "priority" or (tier in ("default", "auto") and "/fast/" in (url or "")):
        tier = "fast"
    return value(root, "model"), tier


def save_card(db, card, name, key, toml):
    # 3.20.1 gave every deep link a new id. Earlier Mio cards had no
    # model suffix, so a different model on a short title is a separate card.
    model = value(toml, "model")
    tier = value(toml, "service_tier")
    origin = value(toml, "model_catalog_url").removesuffix("/backend-api/codex/models")
    short = name.removesuffix(" · Fast").removesuffix(" · " + model)
    rows = db.execute(
        """SELECT id,name,settings_config,meta FROM providers WHERE app_type='codex'
           AND (id=? OR name IN (?,?)) ORDER BY id=? DESC,name=? DESC""",
        (card, name, short, card, name)
    )
    conflict = None
    for found, title, raw, raw_meta in rows:
        stored = json.loads(raw)
        if (stored.get("auth") or {}).get("OPENAI_API_KEY") != key:
            if found == card:
                raise ValueError("现有 Mio 卡使用了其他授权，已保留原凭据。")
            continue
        previous = stored.get("config") or ""
        old_model, old_tier = card_selection(previous)
        if (old_model, old_tier) != (model, tier):
            if found == card or title == name:
                differences = []
                if old_model != model:
                    differences.append(f"模型「{model}」")
                if old_tier != tier:
                    differences.append("「Fast 加速」" if tier == "fast" else "标准速度")
                conflict = "、".join(differences)
                if found == card:
                    break
            continue
        updated = edit_config(previous, origin, tier, value(toml, "supports_websockets") == "true")
        if updated is None:
            raise ValueError("已有供应商使用了自定义地址或协议，已保留原配置。")
        meta = json.loads(raw_meta)
        if updated == previous and "usage_script" in meta:
            return "existing"
        meta.setdefault("usage_script", usage_metadata()["usage_script"])
        db.execute("""UPDATE providers SET settings_config=json_set(settings_config,'$.config',?),meta=?
                       WHERE app_type='codex' AND id=?""", (updated, json.dumps(meta), found))
        return "updated"
    if conflict:
        raise ValueError(f"原卡与所选{conflict}不符，已保留原配置。请在 CC Switch 的 Codex 页调整后重试。")
    add_card(db, card, name, key, toml)
    return "registered"


def running():
    return subprocess.run(
        ["/usr/bin/pgrep", "-x", "-u", str(os.getuid()), "cc-switch"], stdout=subprocess.DEVNULL
    ).returncode != 1


def register_legacy(card, name, key, toml):
    """3.20.1 discards the WebSocket flag and catalog URL from deep links."""
    if not legacy_installed():
        return "preview"
    with legacy_db(importing=True) as db:
        return save_card(db, card, name, key, toml)


def register_local(key, model, name, toml, service_tier="default"):
    card = CARD_PREFIX + quote(model, safe="") + ("-fast" if service_tier == "fast" else "")
    return register_legacy(card, name, key, toml)


def register_shared(key, model, name, toml, service_tier="default"):
    card = "mio-device-" + sha256(f"{key}:{model}:{service_tier}".encode()).hexdigest()[:24]
    return register_legacy(card, name, key, toml)


def register_device(path, template):
    lines = path.read_text().splitlines()
    if lines[0].startswith("OPENAI_BASE_URL="):
        config = dict(line.split("=", 1) for line in lines)
        address, model, key = config["CODEX_BASE_URL"], config["MODEL"], config["OPENAI_API_KEY"]
        tier = config.get("SERVICE_TIER", "default")
    else:
        address, model, key, tier = lines
    origin = address.removesuffix("/backend-api/codex")
    params = parse_qs(urlsplit(template).query)
    name = params["name"][0]
    if (params.get("endpoint") != [codex_url(origin, tier)] or params.get("model") != [model]
            or not re.fullmatch(r"dual-api-[A-Za-z0-9_-]{24,128}", key)):
        raise ValueError("设备配置已更换，请使用这台电脑对应的接入包。")
    toml = catalog_config(address, model, service_tier=tier)
    return register_shared(key, model, name, toml, tier)


def manage(db, options, local_id):
    if options.action == "status":
        rows = db.execute(
            "SELECT id,is_current FROM providers WHERE app_type='codex' AND (id=? OR id LIKE ? OR name LIKE ?)",
            (CARD, CARD_PREFIX + "%", NAME + " · %"),
        ).fetchall()
        active = any(current or local_id == card for card, current in rows)
        return "已启用" if active else "已添加，尚未启用" if rows else "未添加"
    if options.action != "remove":
        raise ValueError("请选择导入或移除")
    row = db.execute(
        "SELECT is_current FROM providers WHERE app_type='codex' AND id=?", (CARD,)
    ).fetchone()
    if row and (row[0] or local_id == CARD):
        raise ValueError("请先在 CC Switch 切回其他供应商，再退出并移除 Mio")
    if row:
        db.execute("DELETE FROM providers WHERE app_type='codex' AND id=?", (CARD,))
    return "已移除" if row else "未添加"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    install = sub.add_parser("install")
    install.add_argument("--key-file", type=Path, required=True)
    install.add_argument("--url", default=DEFAULT_URL)
    install.add_argument("--model", default=DEFAULT_MODEL)
    install.add_argument("--http-only", action="store_true")
    install.add_argument("--service-tier", choices=("default", "fast"), default="default")
    device = sub.add_parser("device", help="从专属包导入 CC Switch 3.20.1")
    device.add_argument("profile", type=Path)
    sub.add_parser("status")
    sub.add_parser("remove")
    options = parser.parse_args()
    if options.action in ("install", "device"):
        if options.action == "device":
            mode = register_device(options.profile, sys.stdin.read().strip())
        else:
            toml = config(options.url, options.model, not options.http_only, options.service_tier)
            mode = register_legacy(CARD, NAME, read_local_key(options.key_file), toml)
        if mode == "preview":
            raise ValueError("此版本请使用 Mio 的 CC Switch 导入链接。")
        print("Mio ·", {"registered":"已添加", "existing":"已存在", "updated":"已更新"}[mode],
              "· 请在 CC Switch 的 Codex 页启用该供应商，未更改当前登录。")
        return
    root = Path.home() / ".cc-switch"
    db_path = root / "cc-switch.db"
    write = options.action != "status"
    if write and running():
        raise ValueError("请完全退出 CC Switch 后再移除")
    local = json.loads((root / "settings.json").read_text())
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
