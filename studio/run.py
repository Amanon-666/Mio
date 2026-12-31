#!/usr/bin/env python3
"""Run Dual Studio on loopback; one supervised Node process per local Codex home."""
import argparse
import http.client
import os
from pathlib import Path
import re
import secrets
import shutil
import signal
import subprocess
import time

ROOT = Path(__file__).resolve().parent
STATE = Path(os.environ.get('DUAL_STUDIO_STATE', '~/.local/state/dual-next/studio')).expanduser().resolve()
LEGACY = Path(os.environ.get('DUAL_LEGACY_HOME', '~/.local/state/dual-next/legacy-codex')).expanduser().resolve()
NODE = os.environ.get('DUAL_NODE_BIN', 'node')
NODE_CHECK = 'if (typeof require("node:sqlite").StatementSync.prototype.iterate !== "function") process.exit(1)'
stopping = False


def checked_node():
    node = shutil.which(NODE)
    if not node or subprocess.run([node, '-e', NODE_CHECK], stderr=subprocess.DEVNULL).returncode:
        raise SystemExit('工作台需要支持内置 SQLite 的 Node.js 22.13 或更新版本，请检查 DUAL_NODE_BIN。')
    # Homebrew keeps bin/node stable while retiring old Cellar versions.
    return Path(node).absolute()


def issue_token(host=None):
    token = STATE / 'agent.token' if host is None else STATE / 'agents' / (host + '.token')
    token.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    if not token.exists():
        value = (host + '.' if host else '') + secrets.token_urlsafe(32)
        with token.open('x', encoding='ascii') as f:
            f.write(value + '\n')
    if token.is_symlink() or token.stat().st_mode & 0o077:
        raise SystemExit(f'令牌文件需为私有普通文件 (0600) {token}')
    return token


def stop(signum, frame):
    global stopping
    stopping = True


def terminate(processes):
    for proc in processes:
        if proc.poll() is None:
            proc.terminate()
    for proc in processes:
        try:
            proc.wait(timeout=8)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.wait()


def wait_for_relay(relay):
    deadline = time.monotonic() + 20
    while not stopping and time.monotonic() < deadline:
        if relay.poll() is not None:
            raise SystemExit(f'工作台启动失败，退出码 {relay.returncode}')
        conn = http.client.HTTPConnection('127.0.0.1', 19421, timeout=1)
        try:
            conn.request('GET', '/health')
            response = conn.getresponse()
            if response.status == 200 and response.getheader('X-Dual-Pid') == str(relay.pid):
                return
        except (ConnectionRefusedError, http.client.RemoteDisconnected, TimeoutError):
            pass
        finally:
            conn.close()
        time.sleep(0.12)
    if not stopping:
        raise SystemExit('工作台未就绪，请检查本机 19421、19422 端口和启动日志。')


def run():
    if not shutil.which(NODE):
        raise SystemExit('未找到 Node，请设置 DUAL_NODE_BIN。')
    # Never inherit account keys, provider credentials, or third-party relay settings.
    env = {k: v for k, v in os.environ.items() if k in {
        'HOME', 'PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TMPDIR', 'USER', 'LOGNAME', 'SHELL',
        'TZ', 'SSH_AUTH_SOCK', 'TERM', 'DUAL_CODEX_BIN', 'DUAL_STUDIO_CODEX_HOME',
        'DUAL_HOME', 'DUAL_STATE', 'DUAL_CONFIG', 'DUAL_STATE_DIR', 'DUAL_CONFIG_DIR',
        'DUAL_CLIENT_KEY_FILE', 'DUAL_GATEWAY_PORT', 'DUAL_CODEX_REAL', 'DUAL_CODEX_PATH',
        'DUAL_WORKSPACE_ROOTS', 'DUAL_REAL_CODEX_BIN',
    }}
    env.update(DUAL_STUDIO_STATE=str(STATE), NO_PROXY='127.0.0.1,localhost')
    binary = ROOT.parent / 'bin/local-codex'
    if binary.is_file() and os.access(binary, os.X_OK):
        env.setdefault('DUAL_REAL_CODEX_BIN', str(binary.resolve()))
    elif (ROOT.parent / 'gateway/node.py').is_file() and 'DUAL_REAL_CODEX_BIN' not in env:
        from runpy import run_path
        env['DUAL_REAL_CODEX_BIN'] = run_path(str(ROOT.parent / 'gateway/node.py'))['native_bin']()
    if not (ROOT.parent / 'gateway/node.py').is_file() and not env.get('DUAL_CODEX_BIN'):
        env['MIO_LOCAL_ONLY'] = '1'
    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, stop)
    relay = subprocess.Popen(
        [NODE, 'apps/relay/server.js'], cwd=ROOT / 'agent', start_new_session=True,
        env=dict(env, PORT='19421', RELAY_STATE_ROOT=str(STATE),
                 RELAY_AUTH_TOKEN_PATH=str(issue_token()), RELAY_LOCAL_HOST_ID='mac', RELAY_LOCAL_HOST_LABEL='Mac',
                 RELAY_LOCAL_AGENT_START_ENABLED='false', RELAY_LOCAL_AGENT_WATCHDOG_ENABLED='false'))
    agents = []
    try:
        wait_for_relay(relay)
        homes = [('mac', 'Mac', os.environ.get('DUAL_HISTORY_HOME', os.environ.get('CODEX_HOME', str(Path.home() / '.codex'))))]
        if (LEGACY / 'sessions').is_dir() and any((LEGACY / 'sessions').rglob('*.jsonl')):
            homes.append(('mac-legacy', 'Mac · 旧工作台', str(LEGACY)))
        for host, label, history in homes:
            if stopping:
                return
            agent_env = dict(env, DUAL_HOST_ID=host, DUAL_HOST_LABEL=label,
                             DUAL_AGENT_TOKEN_FILE=str(issue_token(host)), DUAL_HISTORY_HOME=history)
            if host != 'mac':
                agent_env.pop('DUAL_STUDIO_CODEX_HOME', None)
            agents.append(subprocess.Popen([NODE, 'launch.cjs'], cwd=ROOT / 'agent',
                                           env=agent_env, start_new_session=True))
        print('Dual Studio http://127.0.0.1:19421/', flush=True)
        while not stopping:
            for p in [relay] + agents:
                if p.poll() is not None:
                    raise SystemExit(f'工作台子进程 {p.pid} 意外退出，退出码 {p.returncode}')
            time.sleep(0.4)
    finally:
        terminate(agents)
        terminate([relay])


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument('--issue-agent', metavar='HOST_ID')
    args = parser.parse_args()
    if args.issue_agent is not None:
        host = args.issue_agent
        if not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}', host) or host.lower() in ('mac', 'mac-legacy'):
            parser.error('主机别名需是 1 到 63 位字母、数字、下划线或连字符，以字母或数字开头。mac 和 mac-legacy 为保留值。')
        if (STATE / 'agents').is_dir() and any(p.stem != host and p.stem.lower() == host.lower()
                                                for p in (STATE / 'agents').glob('*.token')):
            parser.error('该主机别名已使用其他大小写。')
        print(issue_token(host))
        return
    run()


if __name__ == '__main__':
    main()
