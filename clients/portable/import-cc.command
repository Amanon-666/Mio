#!/bin/bash
# macOS only. The local helper reads the key and passes the URL to Launch Services.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
if [[ -f "$here/Mio.device" ]]; then
  /bin/bash "$here/mio" --setup
fi
/bin/bash "$here/mio" --status
profile="${XDG_CONFIG_HOME:-$HOME/.config}/dual-client/device"
/usr/bin/osascript -l JavaScript - "$profile" <<'JXA'
ObjC.import("AppKit");
function run(args) {
  const profile = $.NSString.stringWithContentsOfFileEncodingError(args[0], $.NSUTF8StringEncoding, null);
  const fields = ObjC.unwrap(profile).split("\n");
  const link = "__MIO_CC_LINK__";
  const target = link.match(/[?&]endpoint=([^&]+)/);
  const apiBase = fields[0].replace(/\/backend-api\/codex$/, fields[3] === "fast" ? "/fast/v1" : "/v1");
  if (!target || decodeURIComponent(target[1]) !== apiBase || !/^dual-api-[A-Za-z0-9_-]{24,128}$/.test(fields[2])) {
    throw Error("设备配置已更换，请重新解压这台电脑的接入包。");
  }
  const url = $.NSURL.URLWithString(link.replace("apiKey={device}", "apiKey=" + fields[2]));
  if (!$.NSWorkspace.sharedWorkspace.openURL(url)) throw Error("请先安装并打开 CC Switch。");
}
JXA
