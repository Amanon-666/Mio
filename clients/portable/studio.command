#!/bin/bash
# Share Studio's exact origin. The management gateway and agent listener stay on the host.
set -eu
umask 077
root="${XDG_CONFIG_HOME:-$HOME/.config}/mio"
saved="$root/studio-host"
url='http://127.0.0.1:19421'
fail() { printf 'Mio · %s\n' "$1" >&2; exit 1; }
check_studio() {
  local headers
  headers=$(curl -q -sf --noproxy '*' --max-time 6 -D - -o /dev/null "$url/health") || return $?
  grep -Eiq '^x-dual-pid: [0-9]+[[:space:]]*$' <<<"$headers" || fail '未识别到 Mio 工作台。'
}

target=${1:-}
if [[ $target == --help || $target == -h ]]; then
  printf '用法：bash 连接工作台.command [目标 | --change]\n目标可用 SSH 别名、用户名@主机、用户名@主机:/绝对路径/view.sock 或 Linux 本机的 /绝对路径/view.sock。\n首次连接后可直接运行，按 Ctrl+C 关闭连接。\n'
  exit 0
fi
if [[ -z $target && -f $saved ]]; then target=$(cat "$saved"); fi
if [[ -z $target || $target == --change ]]; then
  printf '连接已运行 Mio 工作台的电脑。请只在受信任的个人设备上使用。\n'
  read -r -p '粘贴工作台连接地址，或输入 SSH 别名、用户名@主机 ' target
fi
host=$target
socket=
case $target in
  /*) host=; socket=$target ;;
  *:/*) host=${target%%:*}; socket=${target#*:} ;;
esac
unavailable='请确认工作台正在运行、连接地址有效且 SSH 允许转发。'
if [[ -n $socket ]]; then
  [[ $socket =~ ^/[a-zA-Z0-9_./-]+/view[.]sock$ ]] || fail '请粘贴完整的工作台连接地址。'
  unavailable='临时连接不可用。请在运行 Mio 的 Mac 上打开「共享与设备 → 在另一台电脑继续对话」，确认已开启临时连接，再重新运行本脚本。地址有变时加 --change。'
fi
command -v curl >/dev/null || fail '需要 curl 检查工作台状态。'
if ( : >/dev/tcp/127.0.0.1/19421 ) 2>/dev/null; then
  fail '本机 19421 已占用，请先关闭本机工作台或已有连接。'
fi
if [[ -z $host ]]; then
  [[ $OSTYPE == linux* && -n $socket ]] || fail '请在已授权的 Linux 桌面连接当前用户的工作台，或使用完整 SSH 地址。'
  [[ -S $socket && -O $socket ]] || fail "$unavailable"
  printf '此窗口打开时，当前电脑的其他本地用户也可访问工作台。请只在受信任的个人电脑上使用。\n'
  proxy=/usr/lib/systemd/systemd-socket-proxyd
  if command -v systemd-socket-activate >/dev/null && [[ -x $proxy ]]; then
    SYSTEMD_LOG_LEVEL=warning systemd-socket-activate -l 127.0.0.1:19421 "$proxy" "$socket" &
  elif command -v socat >/dev/null; then
    socat TCP4-LISTEN:19421,bind=127.0.0.1,reuseaddr,fork "UNIX-CONNECT:$socket" &
  else
    fail '请安装 systemd-socket-proxyd 或 socat，或从另一台电脑用 SSH 连接。'
  fi
else
  [[ $host =~ ^([a-zA-Z0-9_.][a-zA-Z0-9_.-]*@)?[a-zA-Z0-9_][a-zA-Z0-9_.-]*$ ]] ||
    fail '请输入 SSH 别名或用户名@主机。自定义端口或 IPv6 请使用 SSH 别名。'
  command -v ssh >/dev/null || fail '需要安装 OpenSSH 客户端。'
  opts=(-NTax -S none -o ControlMaster=no -o PermitLocalCommand=no -o RemoteCommand=none
        -o GatewayPorts=no -o ExitOnForwardFailure=yes -o StrictHostKeyChecking=ask
        -o ConnectTimeout=15 -o ServerAliveInterval=10 -o ServerAliveCountMax=3)
  # -L is additive. Do not implicitly start any forwards inherited from ssh_config.
  config=$(ssh -G "${opts[@]}" "$host")
  if grep -Eq '^(localforward|remoteforward|dynamicforward) |^clearallforwardings yes$' <<<"$config"; then
    fail '该 SSH 配置包含其他端口转发或禁用了转发，请使用单独的 SSH 别名。'
  fi
  unset config
  printf 'Mio · 正在连接 %s。首次连接请核对 SSH 主机指纹。\n' "$host"
  ssh "${opts[@]}" -L "127.0.0.1:19421:${socket:-127.0.0.1:19421}" "$host" &
fi
tunnel=$!
trap 'kill "$tunnel" 2>/dev/null || :; wait "$tunnel" 2>/dev/null || :' EXIT
trap 'exit 0' INT TERM HUP
deadline=$((SECONDS + 90))
while :; do
  kill -0 "$tunnel" 2>/dev/null || fail '连接失败，请检查主机地址和授权。可用 --change 更换主机。'
  if check_studio; then
    break
  elif [[ $? != 7 ]]; then
    fail "$unavailable"
  fi
  (( SECONDS < deadline )) || fail '等待 SSH 登录超时。'
  sleep 0.4
done
mkdir -p "$root"
printf '%s\n' "$target" > "$saved"
page="$url/?mio=remote#board"
printf '已连接 %s · %s\n保留此窗口，按 Ctrl+C 断开。更换主机时运行本脚本并加 --change。\n' "$target" "$page"
if [[ $OSTYPE == darwin* ]]; then
  open "$page" || printf '请在浏览器中打开上方地址。\n'
elif [[ -n ${DISPLAY:-}${WAYLAND_DISPLAY:-} ]] && command -v xdg-open >/dev/null; then
  xdg-open "$page" >/dev/null 2>&1 &
fi
# A local forward can outlive the temporary socket on the workstation.
while [[ -n $socket ]] && kill -0 "$tunnel" 2>/dev/null; do
  sleep 10
  kill -0 "$tunnel" 2>/dev/null || break
  check_studio || fail "$unavailable"
done
wait "$tunnel" || fail '连接已断开，重新运行即可连接原工作台。'
