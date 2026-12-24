#!/usr/bin/env python3
"""首次安装 Mio。需 Git、uv、Codex CLI，Mac 另需 macOS 14.4+、Xcode 命令行工具、Node.js 22.13+ 和 npm。"""

import argparse
import json
import os
from pathlib import Path
import plistlib
import re
import runpy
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


def check_build_tools(parser):
    # Use the broker's exact CLI selection, including bundled and custom
    # binaries. Its third-party imports are confined to start().
    cli = runpy.run_path(str(SRC / "gateway/node.py"))["native_bin"]()
    try:
        version = subprocess.check_output([cli, "--version"], text=True)
    except (OSError, subprocess.CalledProcessError) as error:
        parser.error(f"无法运行 Codex CLI（{cli}），请检查安装或 DUAL_NATIVE_BIN。{error}")
    if not re.search(r"\d+\.\d+\.\d+", version):
        parser.error(f"无法识别 Codex CLI 版本，请检查 {cli} --version。")
    if MAC:
        try:
            run("/usr/bin/xcrun", "--find", "swiftc", stdout=subprocess.DEVNULL)
        except (OSError, subprocess.CalledProcessError):
            parser.error("找不到 Swift 编译器，请先安装 Xcode 命令行工具。")


def install_icon(target, tmp):
    # Artwork installed privately on this Mac stays outside the repository.
    artwork = ROOT / "clients/Mio-mac.png"
    if not artwork.is_file():
        artwork = SRC / "ui/arts/mio.svg"
    icons = tmp / "Mio.iconset"
    icons.mkdir()
    for size in (16, 32, 128, 256, 512):
        for scale, suffix in ((1, ""), (2, "@2x")):
            pixels = str(size * scale)
            image = icons / f"icon_{size}x{size}{suffix}.png"
            run("/usr/bin/sips", "-s", "format", "png", "-z", pixels, pixels,
                artwork, "--out", image, stdout=subprocess.DEVNULL)
    run("/usr/bin/iconutil", "-c", "icns", "-o", target, icons)
    return artwork.suffix == ".png"


def existing_app(path):
    info = path / "Contents/Info.plist"
    if path.is_symlink() or not info.is_file():
        return False
    data = plistlib.loads(info.read_bytes())
    executable = data.get("CFBundleExecutable")
    return (data.get("CFBundleIdentifier"), executable) in {
        ("local.mio.desktop", "applet"), ("local.mio.workspace", "Mio")
    } and (path / "Contents/MacOS" / executable).is_file()


def install_app():
    if os.path.lexists(APP) and not existing_app(APP):
        print(f"已保留同名的其他应用 {APP}。")
        return
    previous = [p for p in (APP, APP.with_name("Mio 协作台.app")) if existing_app(p)]
    APP.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".mio-", dir=APP.parent) as tmp:
        bundle = Path(tmp) / APP.name
        contents = bundle / "Contents"
        (contents / "MacOS").mkdir(parents=True)
        (contents / "Resources").mkdir()
        minimum = "14.4"
        run("/usr/bin/xcrun", "swiftc", "-O", "-parse-as-library",
            "-target", f"{os.uname().machine}-apple-macosx{minimum}",
            "-module-cache-path", Path(tmp) / "modules", SRC / "clients/Mio.swift", SRC / "clients/ConversationMenu.swift",
            "-o", contents / "MacOS/Mio")
        icon = contents / "Resources/Mio.icns"
        custom_icon = install_icon(icon, Path(tmp))
        credits = ROOT / "clients/Mio-Credits.html"
        if custom_icon and credits.is_file():
            shutil.copyfile(credits, contents / "Resources/Credits.html")
        (contents / "Info.plist").write_bytes(plistlib.dumps({
            "CFBundlePackageType": "APPL", "CFBundleIdentifier": "local.mio.workspace",
            "CFBundleDisplayName": "Mio", "CFBundleName": "Mio",
            "CFBundleExecutable": "Mio", "CFBundleIconFile": "Mio.icns",
            "CFBundleVersion": "12", "CFBundleShortVersionString": "1.6.0",
            "LSMinimumSystemVersion": minimum,
            "NSAppTransportSecurity": {"NSExceptionDomains": {
                "127.0.0.1": {"NSExceptionAllowsInsecureHTTPLoads": True},
            }},
        }))
        run("/usr/bin/codesign", "--force", "--sign", "-", bundle)
        run("/usr/bin/codesign", "--verify", "--strict", bundle)
        if previous:
            backups = HOME / "Library/Application Support/Mio/Backups"
            backups.mkdir(parents=True, exist_ok=True)
            folder = Path(tempfile.mkdtemp(prefix=time.strftime("%Y%m%d-%H%M%S-"), dir=backups))
            for path in previous:
                run("/usr/bin/ditto", "-c", "-k", "--sequesterRsrc", "--keepParent",
                    path, folder / (path.name + ".zip"))
            print(f"已备份旧版应用到 {folder}")
        moved = []
        try:
            for path in previous:
                moved.append((path.rename(Path(tmp) / ("old-" + path.name)), path))
            bundle.rename(APP)
        except OSError:
            for old, path in reversed(moved):
                old.rename(path)
            raise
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


def build(root, state, *, with_herdr=False):
    if MAC and not (SRC / "upstream/remote_codex/.git").exists():
        run("git", "-C", SRC, "submodule", "update", "--init", "--depth", "1",
            "--", "upstream/remote_codex")
    python = root / ".venv/bin/python"
    print("正在安装 Mio 和锁定版本的依赖…", flush=True)
    run("uv", "venv", "--quiet", "--no-project", "--relocatable", "--python", "3.13", root / ".venv")
    run("uv", "pip", "sync", "--quiet", "--require-hashes", "--python", python,
        SRC / "gateway/requirements.lock")
    folders = ["bin", "gateway", "mesh", "history", "clients"]
    if MAC:
        folders.append("ui")
    for folder in folders:
        shutil.copytree(SRC / folder, root / folder, ignore=shutil.ignore_patterns(".*", "__pycache__"))
    if MAC:
        for folder in (".agents/plugins", "plugins/mio-quota"):
            shutil.copytree(SRC / folder, root / folder)
        options = ["--with-herdr"] if with_herdr else []
        run(python, "-B", SRC / "studio/install.py", "--dest", root / "studio", *options)
        run(python, "-B", SRC / "clients/package.py", root / "ui/dual-client.zip")
    prepare_node(root, state, python)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    action = parser.add_mutually_exclusive_group()
    action.add_argument("--prepare-only", action="store_true", help="只安装文件和初始化私有配置，不注册或启动系统服务")
    action.add_argument("--app-only", action="store_true", help="安装或更新 Mac 桌面窗口，备份旧版 Mio，保留本机服务")
    parser.add_argument("--with-herdr", action="store_true", help="安装 Herdr Core，让终端在工作台后台重启后仍可接回")
    args = parser.parse_args()
    if args.with_herdr and (not MAC or args.app_only):
        parser.error("--with-herdr 用于安装 Mac 工作台，不能用于单独更新桌面窗口或安装 Linux 模型节点。")
    os.umask(0o077)
    if args.app_only:
        if not MAC:
            parser.error("桌面窗口仅适用于 macOS。")
        install_app()
        return
    if not MAC and sys.platform != "linux":
        parser.error("Windows 请使用 clients/portable/Mio.ps1 接入已有网关。")
    if MAC:
        from studio.run import checked_node
        node = checked_node()
        os.environ["DUAL_NODE_BIN"] = str(node)
        os.environ["PATH"] = str(node.parent) + os.pathsep + os.environ["PATH"]
    for tool in ("git", "uv") + (("npm",) if MAC else ()):
        if not shutil.which(tool):
            parser.error(f"缺少 {tool}。{__doc__}")
    for path in (ROOT, STATE, CLI) if MAC else (ROOT, STATE):
        if os.path.lexists(path):
            parser.error(f"{path} 已存在，首次安装不会覆盖现有文件。")
    check_build_tools(parser)
    ROOT.parent.mkdir(parents=True, exist_ok=True)
    STATE.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".mio-", dir=ROOT.parent) as tmp:
        root, state = Path(tmp) / "app", Path(tmp) / "state"
        build(root, state, with_herdr=args.with_herdr)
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
        print("打开 Mio 后，在「账号与额度」中添加账号。")
    else:
        run("systemctl", "--user", "enable", "--now",
            ROOT / "gateway/dual-node.service", ROOT / "gateway/dual-proxy.service")
        print("Mio 模型节点已启动。请在 Mac 上打开 Mio 的「账号与连接」添加该主机。")


if __name__ == "__main__":
    main()
