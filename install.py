#!/usr/bin/env python3
"""首次安装 Mio。Mac 安装本机工作台，Linux 安装模型节点。需 Git、uv、Codex CLI，Mac 另需 Node.js 22+。"""

import argparse
import json
import os
from pathlib import Path
import plistlib
import shlex
import shutil
import subprocess
import sys
import tempfile
import time

SRC = Path(__file__).resolve().parent
HOME = Path.home()
ROOT = HOME / ".local/share/dual-next"
STATE = HOME / ".local/state/dual-next"
CLI = HOME / ".local/bin/mio"
APP = HOME / "Applications/Mio.app"
MAC = sys.platform == "darwin"


def run(*args, **kwargs):
    subprocess.run(args, check=True, **kwargs)


def install_app():
    if os.path.lexists(APP):
        print(f"已保留原有应用 {APP}。本次安装可通过终端打开。")
        return
    APP.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".mio-", dir=APP.parent) as tmp:
        bundle = Path(tmp) / APP.name
        run("/usr/bin/osacompile", "-o", bundle, SRC / "clients/Mio.applescript")
        icons = Path(tmp) / "Mio.iconset"
        icons.mkdir()
        for size in (16, 32, 128, 256, 512):
            for scale, suffix in ((1, ""), (2, "@2x")):
                pixels = str(size * scale)
                image = icons / f"icon_{size}x{size}{suffix}.png"
                run("/usr/bin/sips", "-s", "format", "png", "-z", pixels, pixels,
                    SRC / "ui/arts/mio.svg", "--out", image, stdout=subprocess.DEVNULL)
        resources = bundle / "Contents/Resources"
        run("/usr/bin/iconutil", "-c", "icns", "-o", resources / "applet.icns", icons)
        # Ignore the compiled script editor icon bundled by recent macOS versions.
        plist = bundle / "Contents/Info.plist"
        info = plistlib.loads(plist.read_bytes())
        info.pop("CFBundleIconName", None)
        plist.write_bytes(plistlib.dumps(info))
        (resources / "Assets.car").unlink(missing_ok=True)
        run("/usr/bin/codesign", "--force", "--sign", "-", bundle)
        bundle.rename(APP)
    print(f"已安装应用 {APP}")


def prepare_node(root, state, python):
    # Initialize a fresh, private broker without attaching the native Codex login.
    env = dict(os.environ, DUAL_STATE=str(state))
    with subprocess.Popen([python, "-B", root / "gateway/node.py"], env=env) as node:
        try:
            deadline = time.monotonic() + 60
            while not (state / "node.sock").is_socket():
                if node.poll() is not None or time.monotonic() > deadline:
                    raise SystemExit("模型节点启动失败，请检查 Codex CLI 和 Python 依赖。")
                time.sleep(0.1)
            run(python, "-B", root / "gateway/enroll.py", "prepare", env=env)
        finally:
            node.terminate()
    if MAC:
        config = {"selected": "mac", "automatic": True,
                  "sources": [{"id": "mac", "name": "Mac", "local": True}]}
        (state / "sources.json").write_text(json.dumps(config, indent=2) + "\n")


def build(root, state):
    if MAC and not (SRC / "upstream/remote_codex/.git").exists():
        run("git", "-C", SRC, "submodule", "update", "--init", "--depth", "1",
            "--", "upstream/remote_codex")
    python = root / ".venv/bin/python"
    print("正在安装 Mio 和锁定版本的依赖…", flush=True)
    run("uv", "venv", "--quiet", "--no-project", "--relocatable", "--python", "3.13", root / ".venv")
    run("uv", "pip", "sync", "--quiet", "--require-hashes", "--python", python,
        SRC / "gateway/requirements.lock")
    for folder in ("bin", "gateway", "mesh", "history", "clients", "ui"):
        shutil.copytree(SRC / folder, root / folder, ignore=shutil.ignore_patterns(".*", "__pycache__"))
    if MAC:
        for folder in (".agents/plugins", "plugins/mio-quota"):
            shutil.copytree(SRC / folder, root / folder)
        run(python, "-B", SRC / "studio/install.py", "--dest", root / "studio")
        run(python, "-B", SRC / "clients/package.py", root / "ui/dual-client.zip")
    prepare_node(root, state, python)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--prepare-only", action="store_true", help="只安装文件和初始化私有配置，不注册或启动系统服务")
    args = parser.parse_args()
    if not MAC and sys.platform != "linux":
        parser.error("Windows 请使用 clients/portable/Mio.ps1 接入已有网关。")
    for tool in ("git", "uv") + (("node", "npm") if MAC else ()):
        if not shutil.which(tool):
            parser.error(f"缺少 {tool}。{__doc__}")
    for path in (ROOT, STATE, CLI) if MAC else (ROOT, STATE):
        if os.path.lexists(path):
            parser.error(f"{path} 已存在，首次安装不会覆盖现有文件。")
    os.umask(0o077)
    ROOT.parent.mkdir(parents=True, exist_ok=True)
    STATE.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".mio-", dir=ROOT.parent) as tmp:
        root, state = Path(tmp) / "app", Path(tmp) / "state"
        build(root, state)
        if MAC:
            install_app()
        root.rename(ROOT)
        state.rename(STATE)
    if MAC:
        CLI.parent.mkdir(parents=True, exist_ok=True)
        CLI.symlink_to(ROOT / "bin/dual")
        found = shutil.which("mio")
        command = "mio" if found and CLI.samefile(found) else shlex.quote(str(CLI))
        print(f"终端启动命令为 {command} open")
    if args.prepare_only:
        print(f"Mio 已安装到 {ROOT}，未注册系统服务。")
        return
    if MAC:
        (HOME / "Library/LaunchAgents").mkdir(parents=True, exist_ok=True)
        run(ROOT / ".venv/bin/python", "-B", ROOT / "clients/launch.py")
        print("打开 Mio 后，在「账号池」中登录。")
    else:
        run("systemctl", "--user", "enable", "--now",
            ROOT / "gateway/dual-node.service", ROOT / "gateway/dual-proxy.service")
        print("Mio 模型节点已启动。请在 Mac 的模型网关中添加该主机。")


if __name__ == "__main__":
    main()
