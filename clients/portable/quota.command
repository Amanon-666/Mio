#!/bin/bash
set -eu
umask 077
cd "$(dirname "$0")"
export PATH="$PATH:$HOME/.local/bin:/usr/local/bin:/opt/homebrew/bin:/Applications/ChatGPT.app/Contents/Resources"
command -v codex >/dev/null && node -e 'process.exit(+process.versions.node.split(".")[0] < 20 ? 1 : 0)' || { echo '请安装 Codex CLI 和 Node.js 20+'; exit 1; }
dir=${XDG_CONFIG_HOME:-$HOME/.config}/dual-client
if [[ -f Mio.device || ! -f "$dir/device" ]]; then /bin/bash ./mio --setup; fi
/bin/bash ./mio --status
mkdir -p "$dir/catalog"
cp -R catalog/. "$dir/catalog/"
# Use the absolute Node path so a desktop launch also works without shell startup files.
node -e 'const fs=require("fs"),p=process.argv[1],config=JSON.parse(fs.readFileSync(p));config.mcpServers["mio-quota"].command=process.execPath;fs.writeFileSync(p,JSON.stringify(config))' "$dir/catalog/plugins/mio-quota/.mcp.json"
codex plugin marketplace add "$dir/catalog"
codex plugin add mio-quota@mio
echo '已安装。请在 Codex 新对话中输入「查看 Mio 额度」。'
