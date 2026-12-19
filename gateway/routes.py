"""Alternate addresses for one pinned SSH identity, independent of model credentials."""

import asyncio
import time

from links import (
    check_access,
    cloudflare_client,
    endpoint,
    hosts,
    route_parts,
    ssh_args,
    terminate,
)

PAIR = ("@mesh", "@relay")
SYSTEM = {"@mesh": ("mesh", "配对私网"), "@relay": ("relay", "加密中继")}


def normalize(value):
    host, port, family = endpoint(value)
    if not port:
        return host
    return f"[{host}]:{port}" if family == "ipv6" else f"{host}:{port}"


def route_key(cfg, body):
    value = normalize(body["target"])
    kind = body.get("kind", "direct")
    if kind == "direct":
        return value
    if kind == "private":
        return "@private|" + value
    if kind == "jump":
        jump = body.get("jump")
        if not isinstance(jump, str) or jump not in hosts() or jump.lower() == cfg["host"].lower():
            raise ValueError("请选择本机已有且与目标主机不同的 SSH 跳板别名")
        return "@jump|" + jump + "|" + value
    if kind == "cloudflare":
        if ":" in value:
            raise ValueError("Cloudflare SSH 只需填写专用域名")
        cloudflare_client(cfg, value)
        return "@cloudflare|" + value
    raise ValueError("请选择支持的连接方式")


def describe(source):
    cfg = source.cfg
    if not cfg.get("host"):
        return []
    ids = list(cfg.get("targets", ["@alias"]))
    if any(k in ids for k in PAIR):
        ids = [x for x in ids if x not in PAIR] + list(PAIR)
    rows = []
    for key in ids:
        if key == "@alias":
            kind, label = "ssh", cfg["host"]
        elif key in SYSTEM:
            kind, label = SYSTEM[key]
        else:
            kind, jump, target = route_parts(key)
            if kind == "direct":
                kind = endpoint(target)[2]
            label = f"{jump} → {target}" if jump else target
        rows.append(
            dict(
                id=key,
                label=label,
                kind=kind,
                current=bool(
                    source.online
                    and (
                        source.last_connect == key
                        or key == "@alias"
                        and source.last_connect == cfg["host"]
                    )
                ),
                removable=key in cfg.get("addedTargets", []),
                preferred=key == cfg.get("preferredTarget"),
            )
        )
    return rows


async def pin_for_alias(cfg):
    # Preserve the identity already trusted by OpenSSH when HostName is overridden.
    proc = await asyncio.create_subprocess_exec(
        "/usr/bin/ssh", "-G", cfg["host"], stdin=-3, stdout=-1, stderr=-3
    )
    out = (await proc.communicate())[0].decode()
    fields = dict(
        line.split(" ", 1)
        for line in out.splitlines()
        if line.startswith(("hostname ", "hostkeyalias ", "port "))
    )
    if proc.returncode or "hostname" not in fields:
        raise ValueError("无法读取当前主机配置")
    if fields.get("hostkeyalias"):
        return fields["hostkeyalias"]
    port = fields.get("port", "22")
    name = fields["hostname"]
    return f"[{name}]:{port}" if port != "22" else name


async def probe(cfg, key):
    # Test an independent read-only login. Never issue a key, open a tunnel or change a session.
    await check_access(cfg, key)
    cmd = ssh_args(cfg, None if key == "@alias" else key)
    cmd += [
        "-S",
        "none",
        "-o",
        "ControlMaster=no",
        "-o",
        "ClearAllForwardings=yes",
        "-o",
        "UpdateHostKeys=no",
        cfg["host"],
        'test -S "$HOME/.local/state/dual-next/node.sock"',
    ]
    timeout = 38 if key in PAIR else 16 if key.startswith(("@jump|", "@cloudflare|")) else 9
    start = time.monotonic()
    p = await asyncio.create_subprocess_exec(*cmd, stdin=-3, stdout=-3, stderr=-1)
    try:
        err = (await asyncio.wait_for(p.communicate(), timeout))[1].lower()
    except TimeoutError:
        raise ValueError("连接超时，请检查两端网络") from None
    finally:
        await terminate(p)
    if p.returncode == 0:
        return max(1, round(1000 * (time.monotonic() - start)))
    if p.returncode == 1:
        raise ValueError("SSH 已连接，目标机的 Dual 节点未运行")
    if b"host key" in err or b"identification has changed" in err:
        raise ValueError("主机身份未通过核对，已停止连接")
    if b"permission denied" in err:
        raise ValueError("SSH 登录未获授权")
    if b"resolve hostname" in err:
        raise ValueError("找不到这个主机名")
    raise ValueError("线路暂时无法连接，请检查两端网络")


async def update(source, body, save):
    if not source or not source.cfg.get("host"):
        raise ValueError("请选择已配置 SSH 的主机")
    op = body.get("op")
    key = body.get("target", "")
    if not isinstance(key, str):
        raise ValueError("线路无效")
    available = {r["id"]: r for r in describe(source)}
    cfg = source.cfg
    if op == "test":
        if key not in available:
            raise ValueError("线路已变更，请刷新")
        return {
            "ok": True,
            "routes": describe(source),
            "latency": await probe(cfg, key),
        }
    targets = list(cfg.get("targets", ["@alias"]))
    extras = list(cfg.get("addedTargets", []))
    preferred = cfg.get("preferredTarget")
    if op == "add":
        if not key:
            raise ValueError("请填写目标地址")
        key = route_key(cfg, body)
        if key in available:
            raise ValueError("已添加这条线路")
        if not cfg.get("hostKeyAlias"):
            cfg["hostKeyAlias"] = await pin_for_alias(cfg)
        targets.append(key)
        extras.append(key)
    elif op == "remove":
        if key not in extras:
            raise ValueError("只能移除手动添加的线路")
        targets.remove(key)
        extras.remove(key)
        if key == preferred:
            preferred = None
    elif op == "prefer":
        if key and key not in available:
            raise ValueError("找不到这条线路")
        preferred = key
    else:
        raise ValueError("不支持的线路操作")
    # Direct and forced relay are two modes of the same paired connection.
    cfg["targets"] = [
        ("@relay" if preferred == "@relay" else "@mesh") if t in PAIR else t for t in targets
    ]
    if extras:
        cfg["addedTargets"] = extras
    else:
        cfg.pop("addedTargets", None)
    if preferred:
        cfg["preferredTarget"] = preferred
    else:
        cfg.pop("preferredTarget", None)
    save()
    if not source.online:
        source.reconnect()
    return {"ok": True, "routes": describe(source)}
