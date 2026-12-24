"""Install or reload only the current user's Dual launch agents."""

import os
import plistlib
import shutil
from pathlib import Path
import subprocess
import sys

root = Path.home() / ".local/share/dual-next"
state = Path.home() / ".local/state/dual-next"
node = shutil.which(os.environ.get("DUAL_NODE_BIN", "node"))
if not node:
    sys.exit("未找到 Node.js，请检查 DUAL_NODE_BIN。")
node = Path(node).resolve()
interpreter = root / ".venv/bin/python"
domain = "gui/" + str(os.getuid())
agents = Path.home() / "Library/LaunchAgents"
local = not (root / "gateway/node.py").exists()


def install(service, script):
    label = "local.dual-next." + service
    target = agents / (label + ".plist")
    env = {
        "PATH": ":".join(
            [
                str(node.parent),
                str(Path.home() / ".local/bin"),
                "/opt/homebrew/bin",
                "/usr/local/bin",
                "/usr/bin",
                "/bin",
                "/usr/sbin",
                "/sbin",
            ]
        ),
        "LANG": "zh_CN.UTF-8",
        "HOME": str(Path.home()),
        "PYTHONDONTWRITEBYTECODE": "1",
        "DUAL_STATE": str(state),
    }
    if service == "studio":
        env["DUAL_NODE_BIN"] = str(node)
    if service == "studio" and not local:
        env.update(
            DUAL_CODEX_BIN=str(root / "bin/dual-codex"),
            DUAL_GATEWAY_PORT="19420",
            DUAL_CLIENT_KEY_FILE=str(state / "desktop.key"),
        )
    previous = None
    if target.exists():
        previous = plistlib.loads(target.read_bytes())
        if previous.get("Label") != label or not any(
            str(root) + "/" in arg for arg in previous.get("ProgramArguments", [])
        ):
            sys.exit("现有同名 LaunchAgent 不属于 Dual，已停止")
    log = str(state / (service + ".log"))
    cfg = dict(
        Label=label,
        ProgramArguments=[str(interpreter), "-B", str(root / script)],
        WorkingDirectory=str(root),
        EnvironmentVariables=env,
        KeepAlive=True,
        RunAtLoad=True,
        ThrottleInterval=6,
        StandardOutPath=log,
        StandardErrorPath=log,
        Umask=0o077,
        ExitTimeOut=16,
    )
    if previous and not subprocess.run(
        ["launchctl", "print", domain + "/" + label], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
    ).returncode:
        if not sys.argv[1:] and previous == cfg:
            print(label, "已在运行", flush=True)
            return
        subprocess.run(["launchctl", "bootout", domain + "/" + label], check=True)
    target.write_bytes(plistlib.dumps(cfg))
    target.chmod(0o600)
    subprocess.run(["launchctl", "bootstrap", domain, str(target)], check=True)
    print(label, "已加载", flush=True)


if __name__ == "__main__":
    os.umask(0o077)
    if not interpreter.is_file() or not (root / "studio/run.py").is_file() or not state.is_dir():
        sys.exit("本机工作台文件不完整，请先运行 Mio 安装程序。")
    agents.mkdir(parents=True, exist_ok=True)
    services = {"node": "gateway/node.py", "studio": "studio/run.py", "proxy": "gateway/proxy.py"}
    if local:
        services = {"studio": services["studio"]}
    if set(sys.argv[1:]) - services.keys():
        sys.exit("可指定的服务为 " + "、".join(services))
    for unit in sys.argv[1:] or services.keys():
        install(unit, services[unit])
