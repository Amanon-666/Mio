#!/bin/bash
# The CC Switch import never replaces a previously configured Mio CLI device.
set +x
set -eu
here=$(cd "$(dirname "$0")" && pwd)
template='__MIO_CC_LINK__'
profile="${XDG_CONFIG_HOME:-$HOME/.config}/dual-client/device"
if [[ -f "$here/Mio.device" ]]; then
  profile="$here/Mio.device"
  [[ -O "$profile" && ! -L "$profile" ]] || { echo '请在本机重新解压设备接入包。' >&2; exit 1; }
else
  /bin/bash "$here/mio" --status
fi
info="/Applications/CC Switch.app/Contents/Info.plist"
version=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$info" 2>/dev/null || true)
if [[ $version == 3.20.1 ]]; then
  PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
  python=$(command -v python3 || true)
  if [[ -n $python ]] && { [[ $python != /usr/bin/python3 ]] || /usr/bin/xcode-select --print-path >/dev/null 2>&1; }; then
    "$python" -EsB "$here/cc-switch/ccswitch.py" device "$profile" <<< "$template"
    exec /usr/bin/open -b com.ccswitch.desktop
  fi
  echo '此版本会省略 WebSocket 设置。导入后请把 Mio-Codex.toml 粘贴到该供应商的 Codex 配置。'
fi
/usr/bin/osascript -l JavaScript - "$profile" "$template" <<'JXA'
ObjC.import("AppKit");
function run(args) {
  const profile = $.NSString.stringWithContentsOfFileEncodingError(args[0], $.NSUTF8StringEncoding, null);
  const lines = ObjC.unwrap(profile).split(/\r?\n/);
  const fields = lines[0].startsWith("OPENAI_BASE_URL=")
    ? [lines[2].slice(15), lines[3].slice(6), lines[1].slice(15), lines[4] === "SERVICE_TIER=fast" ? "fast" : "default"]
    : lines;
  const link = args[1];
  const target = link.match(/[?&]endpoint=([^&]+)/);
  const model = link.match(/[?&]model=([^&]+)/);
  const apiBase = fields[3] === "fast" ? fields[0].replace(/\/backend-api\/codex$/, "/fast/backend-api/codex") : fields[0];
  if (!target || !model || decodeURIComponent(model[1]) !== fields[1] ||
      decodeURIComponent(target[1]) !== apiBase || !/^dual-api-[A-Za-z0-9_-]{24,128}$/.test(fields[2])) {
    throw Error("设备配置已更换，请重新解压这台电脑的接入包。");
  }
  const url = $.NSURL.URLWithString(link.replace("apiKey={device}", "apiKey=" + fields[2]));
  if (!$.NSWorkspace.sharedWorkspace.openURLsWithAppBundleIdentifierOptionsAdditionalEventParamDescriptorLaunchIdentifiers(
    [url], 'com.ccswitch.desktop', 0, null, null)) throw Error("请先安装并打开 CC Switch。");
}
JXA
