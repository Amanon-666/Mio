"""Build a generic Mio launcher ZIP or an in-memory, single-device package."""

from base64 import b64encode
from io import BytesIO
import json
from pathlib import Path
import re
import sys
from urllib.parse import parse_qs, urlsplit
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED


def history_picker(origin):
    folder = Path(__file__).resolve().parent / "portable"
    picker = (folder / "continue.cjs").read_text().replace('"__MIO_ORIGIN__"', json.dumps(origin))
    return {
        "continue.cjs": picker.encode(),
        "接续 Codex 对话.command": (folder / "continue.command").read_bytes(),
        "接续 Codex 对话.cmd": (folder / "continue.cmd").read_bytes(),
    }


def write_bundle(output, files, prefix=""):
    with ZipFile(output, "w") as archive:
        for name, data in files.items():
            entry = ZipInfo(prefix + name)
            entry.create_system = 3
            mode = 0o600 if name == "Mio.device" else 0o644 if name.endswith((".ps1", ".cmd", ".toml", ".py")) else 0o755
            entry.external_attr = (0o100000 | mode) << 16
            if name.endswith(".cmd"):
                data = data.replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
            archive.writestr(entry, data, compress_type=ZIP_DEFLATED)


def package(output, *, device_config=None, cc_link=None):
    folder = Path(__file__).resolve().parent / "portable"
    files = {name: (folder / name).read_bytes()
             for name in ("Mio.command", "Mio.cmd", "Mio.ps1", "Mio.sh", "mio")}
    root = folder.parent.parent
    for name in (".agents/plugins/marketplace.json", "plugins/mio-quota/.codex-plugin/plugin.json",
                 "plugins/mio-quota/.mcp.json", "plugins/mio-quota/server.cjs", "plugins/mio-quota/panel.html"):
        files["catalog/" + name] = (root / name).read_bytes()
    for ext in ("command", "cmd"):
        files["连接工作台." + ext] = (folder / ("studio." + ext)).read_bytes()
        files["安装额度插件." + ext] = (folder / ("quota." + ext)).read_bytes()
    files["studio.ps1"] = (folder / "studio.ps1").read_bytes()
    if device_config is not None:
        if not device_config.strip():
            raise ValueError("缺少设备配置")
        files["Mio.device"] = (device_config.rstrip("\r\n") + "\n").encode("utf-8")
    if cc_link is not None:
        from ccswitch import profile

        # A shortcut contains the device name, but no credential. Its launcher
        # reads the credential from the imported profile inside the same process.
        if not device_config or not re.fullmatch(r"ccswitch://v1/import\?[A-Za-z0-9%_.~&=+-]+", cc_link):
            raise ValueError("请使用本次签发的 CC Switch 链接")
        params = parse_qs(urlsplit(cc_link).query)
        config = dict(line.split("=", 1) for line in device_config.splitlines())
        origin = config["OPENAI_BASE_URL"].removesuffix("/v1")
        key = config["OPENAI_API_KEY"]
        expected = profile(origin, key, params.get("name", [""])[0], config["MODEL"],
                           config.get("SERVICE_TIER", "default"))
        if (config["CODEX_BASE_URL"] != origin + "/backend-api/codex"
                or cc_link != expected["ccLink"]):
            raise ValueError("CC Switch 链接与设备配置不符")
        template = cc_link.replace("apiKey=" + key, "apiKey={device}")
        if key in template or "apiKey={device}" not in template:
            raise ValueError("CC Switch 链接无法脱敏")
        files["Mio-Codex.toml"] = expected["ccConfig"].encode("utf-8")
        files.update(history_picker(origin))
        for helper in ("ccswitch.py", "usage.py", "portable/cc_legacy.py"):
            files["cc-switch/" + helper] = (folder.parent / helper).read_bytes()
        launcher = (folder / "import-cc.command").read_text(encoding="utf-8")
        files["导入 CC Switch.command"] = launcher.replace("__MIO_CC_LINK__", template).encode("utf-8")

    write_bundle(output, files, "Mio/")


def device_package(device_config: str, *, cc_link=None) -> bytes:
    output = BytesIO()
    package(output, device_config=device_config, cc_link=cc_link)
    return output.getvalue()


def connection_update(digest, origin, service_tier="default") -> bytes:
    """A device name can change. Only bind the update to origin and key hash."""
    origin = origin.rstrip("/")
    if (not re.fullmatch(r"[a-f0-9]{64}", digest)
            or not re.fullmatch(r"(?:https://[A-Za-z0-9.-]+|http://127\.0\.0\.1)(?::[1-9][0-9]{0,4})?", origin)
            or service_tier not in ("default", "fast")):
        raise ValueError("设备授权或网关地址不正确")
    payload = b64encode(json.dumps([digest, origin, service_tier]).encode()).decode("ascii")
    helper = (Path(__file__).resolve().parent / "portable/cc_legacy.py").read_text(encoding="utf-8")
    script = f"""#!/bin/bash
set +x
set -eu
for python in /opt/homebrew/bin/python3 /usr/local/bin/python3 /usr/bin/python3; do
  [[ -x "$python" ]] || continue
  if [[ $python == /usr/bin/python3 ]] && ! /usr/bin/xcode-select --print-path >/dev/null 2>&1; then break; fi
  exec "$python" -IB - <<'MIO_CONNECTION'
{helper}
from base64 import b64decode
try:
    update_connections(*json.loads(b64decode("{payload}")))
except ValueError as exc:
    raise SystemExit(str(exc))
except (OSError, sqlite3.Error):
    raise SystemExit("无法更新 CC Switch，请确认有读写权限，退出 CC Switch 后重试。")
MIO_CONNECTION
done
echo "需要 Python 3.9 或更新版本，请安装后重试。" >&2
exit 1
""".encode("utf-8")
    output = BytesIO()
    write_bundle(output, {"更新 Mio 连接.command": script, **history_picker(origin)})
    return output.getvalue()


if __name__ == "__main__":
    package(Path(sys.argv[1]))
