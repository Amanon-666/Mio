#!/bin/bash
set -eu
cd "$(dirname "$0")"
export PATH="$PATH:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS:/Applications/Codex.app/Contents/Resources:/Applications/ChatGPT.app/Contents/Resources/cua_node/bin"
command -v node >/dev/null || { echo '请先安装 Node.js 20 或更新版本。'; exit 1; }
exec node ./continue.cjs
