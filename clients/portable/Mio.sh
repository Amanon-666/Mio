#!/bin/bash
# Linux desktop launcher. Terminal users can run ./mio directly.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
if [[ ! -t 0 && ${1:-} != --terminal ]]; then
  if command -v x-terminal-emulator >/dev/null; then
    exec x-terminal-emulator -e /bin/bash "$here/Mio.sh" --terminal
  elif command -v gnome-terminal >/dev/null; then
    exec gnome-terminal -- /bin/bash "$here/Mio.sh" --terminal
  elif command -v konsole >/dev/null; then
    exec konsole -e /bin/bash "$here/Mio.sh" --terminal
  elif command -v xterm >/dev/null; then
    exec xterm -e /bin/bash "$here/Mio.sh" --terminal
  fi
  printf 'Mio · 请在项目目录中使用终端运行接入包中的 mio。\n' >&2
  exit 1
fi
if command -v zenity >/dev/null; then
  project=$(zenity --file-selection --directory --title='Mio · 选择项目目录') || exit 0
elif command -v kdialog >/dev/null; then
  project=$(kdialog --title 'Mio · 选择项目目录' --getexistingdirectory "$HOME") || exit 0
else
  read -r -p 'Mio · 项目目录（回车使用个人目录） ' project
fi
cd "${project:-$HOME}"
if ! /bin/bash "$here/mio"; then
  read -r -p '按回车关闭窗口' _
  exit 1
fi
