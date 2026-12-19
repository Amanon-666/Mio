#!/usr/bin/env python3
"""Install one host agent through a caller-selected SSH target. No login files are sent."""
import argparse
import io
from pathlib import Path
import subprocess
import sys
import tarfile

# Staged under the login user's home, independent of the Mac installation.
REMOTE = r"""
set -eu
test "$(uname -s)" = Linux
umask 077
node -e 'if (+process.versions.node.split(".")[0] < 22) throw Error("Node 22+ required")'
root="$HOME/.local/share/dual-next"
tokens="$HOME/.local/state/dual-next/studio/agents"
mkdir -p "$root" "$tokens"
if test -e "$root/studio-agent" || test -e "$root/start-agent"; then
  test -f "$root/studio-agent/.dual-studio" || { echo 'Unmanaged Studio files already exist.' >&2; exit 1; }
fi
stage=$(mktemp -d "$root/.stage-agent-XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
tar -xf - -C "$stage"
cd "$stage/studio-agent"
node --check launch.cjs
node --check apps/host-agent/agent.js
node -e 'require("./shared/history.cjs"); require("./apps/host-agent/codex-app-server-runner.js");'
cd "$root"
if test -d studio-agent; then mv studio-agent "$stage/old"; fi
if ! mv "$stage/studio-agent" studio-agent; then
  if test -d "$stage/old"; then mv "$stage/old" studio-agent; fi
  exit 1
fi
mv "$stage/start-agent" start-agent
mv "$stage/peer.token" "$tokens/__ID__.token"
printf 'Dual Studio agent installed at %s/start-agent\n' "$root"
"""


def main():
    parser = argparse.ArgumentParser(usage='%(prog)s HOST_ID /usr/bin/ssh [ssh-options] ssh-target')
    parser.add_argument('host_id')
    parser.add_argument('ssh', nargs=argparse.REMAINDER)
    args = parser.parse_args()
    if len(args.ssh) < 2 or Path(args.ssh[0]).name != 'ssh':
        parser.error('pass an ssh command and target')
    root = Path(__file__).resolve().parent
    token = Path(subprocess.check_output([sys.executable, root / 'run.py', '--issue-agent', args.host_id],
                                        text=True).strip())
    payload = io.BytesIO()
    with tarfile.open(mode='w', fileobj=payload) as archive:
        for name in ['LICENSE', 'apps/host-agent', 'shared', 'apps/mobile-web/public/provider-capabilities.js',
                     'launch.cjs']:
            archive.add(root / 'agent' / name, arcname='studio-agent/' + name)
        archive.add(root / '.dual-studio', arcname='studio-agent/.dual-studio')
        archive.add(root / 'start-agent', arcname='start-agent')
        archive.add(token, arcname='peer.token')
    subprocess.run([*args.ssh, REMOTE.replace('__ID__', args.host_id)], input=payload.getvalue(), check=True)


if __name__ == '__main__':
    main()
