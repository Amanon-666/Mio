#!/usr/bin/env python3
"""Install one host agent through a caller-selected SSH target. No login files are sent."""
import argparse
import io
import os
from pathlib import Path
import secrets
import subprocess
import sys
import tarfile
import tempfile

from run import NODE_CHECK, STATE
import core_dist

# Staged under the login user's home, independent of the Mac installation.
REMOTE = r"""
set -eu
test "$(uname -s)" = Linux || exit 41
umask 077
node=${DUAL_NODE_BIN:-node}
"$node" -e '__NODE_CHECK__' || exit 42
root="$HOME/.local/share/dual-next"
tokens="$HOME/.local/state/dual-next/studio/agents"
test -x "$root/bin/dual-codex" || exit 43
mkdir -p "$tokens"
if test -e "$root/studio-agent" || test -e "$root/start-agent"; then
  test -f "$root/studio-agent/.dual-studio" || exit 44
fi
stage=$(mktemp -d "$root/.stage-agent-XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
tar -xf - -C "$stage"
# A binding survives unpairing but cannot authenticate requests. Only the
# original peer may reuse the old host id with freshly issued credentials.
if test -e "$tokens/__ID__.binding" || test -e "$stage/returning"; then
  cmp -s "$tokens/__ID__.binding" "$stage/peer.binding" || exit 45
elif test -e "$tokens/__ID__.token"; then
  cmp -s "$tokens/__ID__.token" "$stage/peer.token" || exit 45
fi
cd "$stage/studio-agent"
"$node" --check launch.cjs
"$node" --check apps/host-agent/agent.js
"$node" -e 'require("./shared/history.cjs"); require("./apps/host-agent/codex-app-server-runner.js");'
cd "$root"
if test -x studio-agent/herdr/herdr-core && ! test -d "$stage/studio-agent/herdr"; then
  cp -a studio-agent/herdr "$stage/studio-agent/herdr"
fi
if test -d studio-agent; then mv studio-agent "$stage/old"; fi
if ! mv "$stage/studio-agent" studio-agent; then
  if test -d "$stage/old"; then mv "$stage/old" studio-agent; fi
  exit 1
fi
mv "$stage/start-agent" start-agent
mv "$stage/peer.binding" "$tokens/__ID__.binding"
mv "$stage/peer.token" "$tokens/__ID__.token"
mv "$stage/model.key" "$tokens/__ID__.key"
printf 'Mio agent installed at %s/start-agent\n' "$root"
""".replace('__NODE_CHECK__', NODE_CHECK)


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(usage='%(prog)s [--with-herdr] HOST_ID /usr/bin/ssh [ssh-options] ssh-target')
    parser.add_argument('--with-herdr', action='store_true', help='在远程工作台启用 Herdr Core 持久终端')
    parser.add_argument('host_id')
    parser.add_argument('ssh', nargs=argparse.REMAINDER)
    args = parser.parse_args()
    if len(args.ssh) < 2 or Path(args.ssh[0]).name != 'ssh':
        parser.error('pass an ssh command and target')
    root = Path(__file__).resolve().parent
    STATE.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=STATE, prefix=".pair-") as tmp:
        # Keep new credentials out of the live relay until SSH confirms install.
        token = Path(subprocess.check_output(
            [sys.executable, root / 'run.py', '--issue-agent', args.host_id], text=True,
            env=dict(os.environ, DUAL_STUDIO_STATE=tmp)
        ).strip())
        active = STATE / "agents" / token.name
        active.parent.mkdir(mode=0o700, exist_ok=True)
        if any(p.stem.lower() == args.host_id.lower() and p.stem != args.host_id
               for p in active.parent.iterdir()):
            sys.exit(45)
        key = token.with_suffix('.key')
        key.write_text('mio.' + args.host_id + '.' + secrets.token_urlsafe(32) + '\n')
        binding = token.with_suffix('.binding')
        known = active.with_suffix('.binding')
        if not known.exists() and (active.exists() or active.with_suffix('.retired').exists()
                                   or (STATE / 'hosts' / args.host_id).exists()):
            # A legacy identity has no proof that this is the same computer.
            sys.exit(45)
        # A remote install may finish just before SSH drops. Retain only the
        # non-authorizing binding so the next attempt can replace that install.
        pending = active.with_suffix('.pending')
        if known.exists():
            binding.write_bytes(known.read_bytes())
        else:
            alias = args.ssh[-1]
            if pending.exists():
                previous, _, nonce = pending.read_text().partition('\n')
                if previous != alias:
                    sys.exit(45)
            else:
                nonce = secrets.token_hex(16)
                pending.write_text(alias + '\n' + nonce)
            binding.write_text(nonce + '\n')
        send(root, token, key, binding, known.exists(), args)
        binding.replace(known)
        pending.unlink(missing_ok=True)
        key.replace(active.with_suffix('.key'))
        token.replace(active)


def send(root, token, key, binding, returning, args):
    # Pairing follows the Mac installation. Existing hosts keep their own
    # Core; only a new opt-in needs the architecture probe and a download.
    platform = None
    if args.with_herdr or (root / 'herdr/Herdr Core.app').is_dir():
        probe = 'test -x "$HOME/.local/share/dual-next/studio-agent/herdr/herdr-core" || uname -m'
        arch = subprocess.check_output([*args.ssh, probe], text=True, timeout=15).strip()
        if arch:
            platform = 'linux-' + arch
    payload = io.BytesIO()
    with tarfile.open(mode='w', fileobj=payload) as archive:
        for name in ['LICENSE', 'apps/host-agent', 'shared', 'apps/mobile-web/public/provider-capabilities.js',
                     'launch.cjs']:
            archive.add(root / 'agent' / name, arcname='studio-agent/' + name)
        if platform in core_dist.PACKAGES:
            with core_dist.package(platform) as package, tarfile.open(fileobj=package, mode='r:gz') as dist:
                for filename in ('herdr-core', 'LICENSE', 'THIRD-PARTY-NOTICES'):
                    member = dist.getmember(filename)
                    if not member.isfile():
                        raise ValueError('Herdr Core 的安装文件格式不符')
                    with dist.extractfile(member) as src:
                        dest = tarfile.TarInfo('studio-agent/herdr/' + filename)
                        dest.size = member.size
                        dest.mode = 0o700 if filename == 'herdr-core' else 0o600
                        archive.addfile(dest, src)
        archive.add(root / '.dual-studio', arcname='studio-agent/.dual-studio')
        archive.add(root / 'start-agent', arcname='start-agent')
        archive.add(token, arcname='peer.token')
        archive.add(key, arcname='model.key')
        archive.add(binding, arcname='peer.binding')
        if returning:
            archive.addfile(tarfile.TarInfo('returning'))
    result = subprocess.run([*args.ssh, REMOTE.replace('__ID__', args.host_id)],
                            input=payload.getvalue(), timeout=60)
    if result.returncode:
        sys.exit(result.returncode)


if __name__ == '__main__':
    main()
