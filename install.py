#!/usr/bin/env python3
"""安装或更新 Mio。Mac 需要 macOS 14.4+、Xcode 命令行工具、Git、Node.js 22.13+ 和 npm。模型网关另需 uv 和 Codex CLI。"""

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


def check_build_tools(parser, local):
    # Use the broker's exact CLI selection, including bundled and custom
    # binaries. Its third-party imports are confined to start().
    cli = runpy.run_path(str(SRC / "gateway/node.py"))["native_bin"]()
    if not local:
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
    return shutil.which(cli)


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
            SRC / "clients/WebPreview.swift",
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
            "CFBundleVersion": "15", "CFBundleShortVersionString": "1.9.0",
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


def build(root, state, *, codex, with_herdr=False, local=False):
    if MAC and not (SRC / "upstream/remote_codex/.git").exists():
        run("git", "-C", SRC, "submodule", "update", "--init", "--depth", "1",
            "--", "upstream/remote_codex")
    python = root / ".venv/bin/python"
    print("正在安装 Mio 和锁定版本的依赖…", flush=True)
    if local:
        # Only the Python standard library is required by the workspace.
        run(sys.executable, "-m", "venv", "--without-pip", root / ".venv")
        if state is not None:
            state.mkdir(mode=0o700)
        (root / "bin").mkdir()
        (root / "clients").mkdir()
        shutil.copy2(SRC / "bin/dual", root / "bin")
        shutil.copy2(SRC / "clients/launch.py", root / "clients")
    else:
        run("uv", "venv", "--quiet", "--no-project", "--relocatable", "--python", "3.13", root / ".venv")
        run("uv", "pip", "sync", "--quiet", "--require-hashes", "--python", python,
            SRC / "gateway/requirements.lock")
        folders = ["bin", "gateway", "mesh", "history", "clients"]
        if MAC:
            folders.append("ui")
            # The extension uses .codex-plugin and .mcp.json as manifests.
            for folder in (".agents/plugins", "plugins/mio-quota"):
                shutil.copytree(SRC / folder, root / folder)
        for folder in folders:
            shutil.copytree(SRC / folder, root / folder, ignore=shutil.ignore_patterns(".*", "__pycache__"))
        if MAC:
            from studio.theme import apply_theme
            apply_theme(root / "ui/arts/mio.css", root / "ui/arts", "ui.css")
    # launchd and systemd may have a different PATH from the installing shell.
    if codex:
        (root / "bin/local-codex").symlink_to(Path(codex).absolute())
    if MAC:
        if state is None and (ROOT / "studio/herdr").is_dir():
            # Pass the existing installation to the normal Core verifier.
            shutil.copytree(ROOT / "studio/herdr", root / "studio/herdr", symlinks=True)
            shutil.copy2(ROOT / "studio/.dual-studio", root / "studio")
        options = ["--with-herdr"] if with_herdr else []
        if local:
            options.append("--local")
        run(python, "-B", SRC / "studio/install.py", "--dest", root / "studio", *options)
        if not local:
            run(python, "-B", SRC / "clients/package.py", root / "ui/dual-client.zip")
    if not local and state is not None:
        prepare_node(root, state, python)


def require_stopped(parser):
    # An update must never close an open terminal, interrupt a provider or
    # drop a relay request. A closed desktop window doesn't stop launchd.
    command = "^" + re.escape(str(APP / "Contents/MacOS/Mio")) + r"(\s|$)"
    if subprocess.run(["/usr/bin/pgrep", "-u", str(os.getuid()), "-f", command],
                      stdout=subprocess.DEVNULL).returncode != 1:
        parser.error("请先退出 Mio，工作台和账号均未更改。")
    domain = f"gui/{os.getuid()}/local.dual-next."
    for service in ("studio", "proxy", "node"):
        status = subprocess.run(["/bin/launchctl", "print", domain + service],
                                capture_output=True, text=True)
        if status.returncode not in (0, 113):
            parser.error(f"无法确认 {service} 已停止，未更新。{status.stderr.strip()}")
        if not status.returncode and str(ROOT) + "/" in status.stdout:
            parser.error("后台服务仍在运行。请先等任务和中转请求结束，保存并退出终端，按 README 的升级步骤停服。")


def refresh_studio_node(stage):
    # Older launch agents captured a versioned Homebrew Cellar path. Preserve
    # custom service settings and leave unregistered installations alone.
    label = "local.dual-next.studio"
    target = HOME / "Library/LaunchAgents" / (label + ".plist")
    if target.is_symlink() or not target.is_file():
        return
    job = plistlib.loads(target.read_bytes())
    args = [str(ROOT / ".venv/bin/python"), "-B", str(ROOT / "studio/run.py")]
    if job.get("Label") != label or job.get("ProgramArguments") != args:
        return
    env = job.get("EnvironmentVariables", {})
    if not env.get("DUAL_NODE_BIN") or "PATH" not in env:
        return
    old, new = Path(env["DUAL_NODE_BIN"]), Path(os.environ["DUAL_NODE_BIN"])
    if old == new or (old.is_file() and old != new.resolve()):
        return
    env["DUAL_NODE_BIN"] = str(new)
    env["PATH"] = os.pathsep.join(str(new.parent) if part == str(old.parent) else part
                                 for part in env["PATH"].split(os.pathsep))
    staged = stage / target.name
    staged.write_bytes(plistlib.dumps(job))
    staged.replace(target)


def upgrade(parser, codex, local, with_herdr):
    require_stopped(parser)
    with tempfile.TemporaryDirectory(prefix=".mio-", dir=ROOT.parent) as tmp:
        root = Path(tmp) / "app"
        build(root, None, codex=codex, local=local, with_herdr=with_herdr)
        for relative in ("clients/Mio-mac.png", "clients/Mio.png", "clients/Mio-Credits.html",
                         "ui/dual-guide.mp4", "ui/mio-team-guide.mp4", "ui/guide.vtt", "mesh/syncthing-socket"):
            old = ROOT / relative
            if old.is_file() and (root / relative).parent.exists():
                shutil.copy2(old, root / relative)
        require_stopped(parser)
        backup = Path(tempfile.mkdtemp(prefix=".mio-previous-", dir=ROOT.parent)) / "app"
        ROOT.rename(backup)
        try:
            root.rename(ROOT)
            install_app()
        except BaseException:
            if ROOT.exists():
                ROOT.rename(root)
            backup.rename(ROOT)
            raise
        refresh_studio_node(Path(tmp))
    print(f"已更新工作台，登录、配对和历史保留在原处。上一版程序保存在 {backup}")
    print("打开 Mio 即可载入新版本。尚未注册服务时，运行 python3 ~/.local/share/dual-next/clients/launch.py。")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    action = parser.add_mutually_exclusive_group()
    action.add_argument("--prepare-only", action="store_true", help="只安装文件和初始化私有配置，不注册或启动系统服务")
    action.add_argument("--upgrade", action="store_true", help="停服后更新 Mac 的整个程序，保留已安装模式、登录和历史")
    action.add_argument("--app-only", action="store_true", help="安装或更新 Mac 桌面窗口，备份旧版 Mio，保留本机服务")
    parser.add_argument("--with-herdr", action="store_true", help="安装 Herdr Core，让终端在工作台后台重启后仍可接回")
    parser.add_argument("--local", action="store_true", help="只安装本机工作台，按需使用本机 CLI，不安装模型网关、节点或远程服务")
    args = parser.parse_args()
    if args.upgrade:
        if not MAC or args.local:
            parser.error("--upgrade 沿用原 Mac 安装模式，请勿另加 --local。")
        if (ROOT.is_symlink() or not (ROOT / "studio/.dual-studio").is_file() or not STATE.is_dir()
                or not CLI.is_symlink() or CLI.resolve() != ROOT / "bin/dual"):
            parser.error("没有找到可更新的 Mio 安装，已保留原文件。")
        args.local = not (ROOT / "gateway/node.py").is_file()
        binary = ROOT / "bin/local-codex"
        if binary.is_symlink() and binary.is_file():
            os.environ.setdefault("DUAL_NATIVE_BIN", os.readlink(binary))
    if args.local and (not MAC or args.app_only):
        parser.error("--local 仅用于首次安装 Mac 工作台。")
    if args.with_herdr and (not MAC or args.app_only):
        parser.error("--with-herdr 用于安装 Mac 工作台，不能用于单独更新桌面窗口或安装 Linux 模型节点。")
    os.umask(0o077)
    if MAC and os.path.lexists(APP) and not existing_app(APP):
        parser.error(f"已有其他应用占用 {APP}，请先改名或移走。未更改该应用。")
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
    for tool in ("git",) + (() if args.local else ("uv",)) + (("npm",) if MAC else ()):
        if not shutil.which(tool):
            parser.error(f"缺少 {tool}。{__doc__}")
    if args.upgrade:
        return upgrade(parser, check_build_tools(parser, args.local), args.local, args.with_herdr)
    for path in (ROOT, STATE, CLI) if MAC else (ROOT, STATE):
        if os.path.lexists(path):
            parser.error(f"{path} 已存在，首次安装不会覆盖现有文件。")
    codex = check_build_tools(parser, args.local)
    ROOT.parent.mkdir(parents=True, exist_ok=True)
    STATE.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".mio-", dir=ROOT.parent) as tmp:
        root, state = Path(tmp) / "app", Path(tmp) / "state"
        build(root, state, codex=codex, with_herdr=args.with_herdr, local=args.local)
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
        if MAC:
            print("运行 python3 ~/.local/share/dual-next/clients/launch.py 启用已安装的服务。")
        return
    if MAC:
        run(ROOT / ".venv/bin/python", "-B", ROOT / "clients/launch.py")
        if args.local:
            print(f"本机工作台已安装。使用 Codex 对话前请运行 {command} login，Claude Code 和 Antigravity 沿用本机 CLI。")
        else:
            print("打开 Mio 后，按 ⌘2 进入「账号池」添加账号。")
    else:
        run("systemctl", "--user", "enable", "--now",
            ROOT / "gateway/dual-node.service", ROOT / "gateway/dual-proxy.service")
        print("Mio 模型节点已启动。请在 Mac 打开 Mio 的「账号池」，添加该主机作为模型来源。")


if __name__ == "__main__":
    main()
