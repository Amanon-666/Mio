"""Desktop launch actions exposed only by the Mac control listener."""

import asyncio
import os
import sys
from pathlib import Path
import tempfile

from enroll import STATE
from links import ROOT


async def pair_workspace(source):
    if not source.cfg.get("host") or source.id == "mac-legacy":
        raise ValueError("请选择独立的 SSH 主机")
    if source.cfg.get("agent"):
        raise ValueError("该主机已经接入工作台")
    if not source.online:
        raise ValueError("请先连接目标主机的 SSH 线路")
    proc = await asyncio.create_subprocess_exec(
        sys.executable, "-B", str(ROOT / "studio/install-agent.py"), source.id,
        "/usr/bin/ssh", "-T", "-S", str(source.control), "-o", "BatchMode=yes",
        "-o", "ProxyCommand=/usr/bin/false", source.cfg["host"],
        stdin=-3, stdout=-3, stderr=-3,
    )
    code = await proc.wait()
    if code:
        raise ValueError({
            41: "远程工作台需要 Linux 主机，其他系统可以使用模型接入包。",
            42: "请在目标主机安装支持内置 SQLite 的 Node.js 22.13 或更新版本。",
            43: "目标主机缺少 Mio 启动器，请先安装模型节点。",
            44: "安装目录已有其他程序，已停止，未覆盖已有文件。",
            45: "该标识已配对到另一台电脑，请改用其他来源标识。",
        }.get(code, "未能接入工作台，请检查 SSH、Node.js 和节点安装状态。"))
    source.cfg["agent"] = True
    source.cfg["paired"] = True
    if source.online:
        source.agent = asyncio.create_task(source.run_studio())


def terminal_argv(body, nodes):
    destination = body.get("project", "mac")
    source = body.get("source", "")
    folder = body.get("directory", "")
    if not all(isinstance(x, str) for x in (destination, source, folder)):
        raise ValueError("请检查启动选项")
    both = destination.startswith("both:")
    host = destination.removeprefix("both:")
    target = nodes.get(host)
    if not target or (not target.local and not target.cfg.get("agent")) or (both and target.local):
        raise ValueError("所选主机尚未接入工作台")
    if source and source not in nodes:
        raise ValueError("模型来源已变更，请重新选择")
    args = [str(ROOT / "bin/dual"), "codex"]
    if not target.local:
        args += ["--both" if both else "--host", host]
    if source:
        args += ["--source", source]
    if body.get("serviceTier") == "fast":
        args += ["-c", 'service_tier="fast"']
    folder = folder.strip()
    if folder:
        if not folder.startswith("/") or any(c in folder for c in ("\0", "\r", "\n")):
            raise ValueError("请输入项目的完整路径，例如 /Users/me/Projects/demo")
        if (target.local or both) and not Path(folder).is_dir():
            raise ValueError("找不到这个 Mac 目录，请重新选择")
        args += ["-C", folder]
    return args


async def desktop_action(action, body, nodes):
    if action == "pick-directory":
        proc = await asyncio.create_subprocess_exec(
            "/usr/bin/osascript",
            "-e",
            'POSIX path of (choose folder with prompt "选择 Mac 上的项目目录")',
            stdin=-3,
            stdout=-1,
            stderr=-1,
        )
        output, err = await proc.communicate()
        if proc.returncode:
            if b"-128" in err:
                return {"directory": ""}
            raise ValueError("无法调出访达，请直接输入项目的完整路径")
        return {"directory": output.decode().strip()}
    if action == "open-cc":
        proc = await asyncio.create_subprocess_exec(
            "/usr/bin/open", "-b", "com.ccswitch.desktop", stderr=-3
        )
        if await proc.wait():
            raise ValueError("未找到 CC Switch，请先在 Mac 上安装")
        return {"ok": True}
    argv = terminal_argv(body, nodes)
    # Terminal executes the private launcher directly. User paths are argument
    # values and never become shell commands.
    with tempfile.NamedTemporaryFile(
        mode="w", dir=STATE, prefix="Mio-", suffix=".command", delete=False
    ) as f:
        f.write(
            "#!/usr/bin/python3\nimport os\nos.unlink(__file__)\nos.chdir(os.path.expanduser('~'))\n"
        )
        f.write(f"os.execv({argv[0]!r}, {argv!r})\n")
        os.fchmod(f.fileno(), 0o700)
    proc = await asyncio.create_subprocess_exec(
        "/usr/bin/open", "-b", "com.apple.Terminal", f.name, stdin=-3, stdout=-3, stderr=-3
    )
    if await proc.wait():
        Path(f.name).unlink(missing_ok=True)
        raise ValueError("未能打开终端，可复制命令在项目目录执行")
    return {"ok": True}
