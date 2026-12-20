"""Build a generic Mio launcher ZIP or an in-memory, single-device package."""

from io import BytesIO
from pathlib import Path
import re
import sys
from urllib.parse import parse_qs, urlsplit
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED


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
        # A shortcut contains the device name, but no credential. Its launcher
        # reads the credential from the imported profile inside the same process.
        if not device_config or not re.fullmatch(r"ccswitch://v1/import\?[A-Za-z0-9%_.~&=+-]+", cc_link):
            raise ValueError("请使用本次签发的 CC Switch 链接")
        params = parse_qs(urlsplit(cc_link).query)
        config = dict(line.split("=", 1) for line in device_config.splitlines())
        endpoint = config.get("OPENAI_BASE_URL", "")
        if config.get("SERVICE_TIER") == "fast":
            endpoint = endpoint.removesuffix("/v1") + "/fast/v1"
        if (params.get("apiKey") != [config.get("OPENAI_API_KEY")]
                or params.get("endpoint") != [endpoint]
                or params.get("app") != ["codex"]):
            raise ValueError("CC Switch 链接与设备配置不符")
        template = cc_link.replace("apiKey=" + params["apiKey"][0], "apiKey={device}")
        if params["apiKey"][0] in template or "apiKey={device}" not in template:
            raise ValueError("CC Switch 链接无法脱敏")
        launcher = (folder / "import-cc.command").read_text(encoding="utf-8")
        files["导入 CC Switch.command"] = launcher.replace("__MIO_CC_LINK__", template).encode("utf-8")

    with ZipFile(output, "w") as archive:
        for name, data in files.items():
            entry = ZipInfo("Mio/" + name)
            entry.create_system = 3
            mode = 0o600 if name == "Mio.device" else 0o644 if name.endswith((".ps1", ".cmd")) else 0o755
            entry.external_attr = (0o100000 | mode) << 16
            if name.endswith(".cmd"):
                data = data.replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
            archive.writestr(entry, data, compress_type=ZIP_DEFLATED)


def device_package(device_config: str, *, cc_link=None) -> bytes:
    output = BytesIO()
    package(output, device_config=device_config, cc_link=cc_link)
    return output.getvalue()


if __name__ == "__main__":
    package(Path(sys.argv[1]))
