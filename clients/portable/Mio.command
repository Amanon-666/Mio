#!/bin/bash
set -eu
here=$(cd "$(dirname "$0")" && pwd)
if [[ $# -eq 0 ]]; then
  project=$(/usr/bin/osascript -e 'POSIX path of (choose folder with prompt "Mio · 选择要用 Codex 打开的项目")') || exit 1
  cd "$project"
fi
exec /bin/bash "$here/mio" "$@"
