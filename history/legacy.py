"""Read-only Closure history discovery. Run once on each old account host.

'ready' means an unlocked, unique rollout with matching session metadata.
The caller must still check the project machine, active account and route.
Never execute the old environments.toml or grant permissions from this index.
"""
import argparse
import collections
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import socket
import stat
import subprocess
import sys


THREAD = re.compile(r'[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}')
CATALOG = re.compile(r'(?:pty-)?[0-9a-f]{64}')
KEY = re.compile(r'[a-zA-Z0-9_-]{1,100}')


def machine_key():
    """Reproduce the old projectKey without sending hardware serials."""
    marker = socket.gethostname()
    try:
        if sys.platform == 'linux':
            marker = Path('/etc/machine-id').read_text().strip() or marker
        elif sys.platform == 'darwin':
            info = subprocess.check_output(
                ['/usr/sbin/ioreg', '-rd1', '-c', 'IOPlatformExpertDevice'], timeout=2)
            match = re.search(rb'"IOPlatformUUID" = "([0-9A-Fa-f-]+)"', info)
            if match:
                marker = match[1].decode()
    except (OSError, subprocess.SubprocessError):
        pass  # The legacy launcher uses the hostname on these systems.
    parts = [sys.platform, marker, os.getuid(), str(Path.home())]
    return hashlib.sha256(json.dumps(parts).encode()).hexdigest()


def private_dir(path):
    try:
        st = path.lstat()
    except FileNotFoundError:
        return False
    return (stat.S_ISDIR(st.st_mode) and st.st_uid == os.getuid()
            and not st.st_mode & 0o077 and path.resolve() == path)


def owned(path):
    st = path.lstat()
    if (not stat.S_ISREG(st.st_mode) or st.st_uid != os.getuid() or st.st_nlink != 1
            or st.st_mode & 0o022 or path.resolve() != path):
        raise ValueError('untrusted history path')
    return st


def locked_pid(path, st):
    """Report only an actual lock holder, never a process with a mere open fd."""
    if sys.platform == 'linux':
        with open('/proc/locks') as stream:
            for line in stream:
                fields = line.split()
                if fields[1] == '->' or fields[3] != 'WRITE':
                    continue
                major, minor, ino = fields[5].split(':')
                if (int(ino) == st.st_ino and int(major, 16) == os.major(st.st_dev)
                        and int(minor, 16) == os.minor(st.st_dev) and int(fields[4]) > 0):
                    return int(fields[4])
    elif sys.platform == 'darwin':
        info = subprocess.run(['/usr/sbin/lsof', '-nP', '-Fpl', '--', str(path)],
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                              text=True, timeout=2)
        pid = None
        for field in info.stdout.splitlines():
            if field.startswith('p'):
                pid = int(field[1:])
            elif field in ('lW', 'lw'):
                return pid


def probe_lock(path):
    """A leftover file with no exclusive flock does not block resume."""
    try:
        st = owned(path)
        with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as stream:
            try:
                fcntl.flock(stream, fcntl.LOCK_SH | fcntl.LOCK_NB)
            except BlockingIOError:
                try:
                    return 'active', locked_pid(path, st)
                except (OSError, subprocess.SubprocessError):
                    return 'active', None
    except FileNotFoundError:
        return 'none', None
    except (OSError, ValueError):
        return 'unknown', None
    return 'stale', None


def header(path):
    """Read only session_meta; no chat turns, no temporary decompressed files."""
    owned(path)
    with path.open('rb') as stream:
        if path.suffix == '.zst':
            program = shutil.which('zstd') or '/opt/homebrew/bin/zstd'
            with subprocess.Popen([program, '-dcq'], stdin=stream, stdout=subprocess.PIPE,
                                  stderr=subprocess.DEVNULL) as process:
                line = process.stdout.readline(2**21)
                process.stdout.close()
        else:
            line = stream.readline(2**21)
    event = json.loads(line)
    if event.get('type') != 'session_meta':
        raise ValueError('missing session metadata')
    return event['payload']


def metadata(path):
    st = owned(path)
    if st.st_mode & 0o077:
        raise ValueError('not a private binding')
    row = json.loads(path.read_bytes())
    thread = row.get('thread')
    if not thread:
        return None  # Blank terminal allocated before its first message.
    key = path.stem[5:]
    pty = path.parent.name.startswith('pty-')
    if (not THREAD.fullmatch(thread) or not KEY.fullmatch(key)
            or key != row.get('key', thread) or (not pty and key != thread)
            or not row['cwd'].startswith('/') or row['account'] not in ('mac', 'ubuntu')
            or row['project'] not in ('mac', 'ubuntu')):
        raise ValueError('invalid binding')
    result = {k: row.get(k) for k in ('thread', 'cwd', 'account', 'project', 'projectKey',
                                        'access', 'model', 'continuedFrom')}
    result.update(key=key, title=row.get('title') or '', updated=int(row.get('updated') or st.st_mtime),
                  persistent=not pty or bool(row.get('persistent')), mode='pty' if pty else 'chat',
                  binding=str(path), home=None, rollout=None, peerAlias=None)
    return result


def locate(row, temporary):
    folder = Path(row['binding']).parent
    key, thread = row['key'], row['thread']
    guard = folder / ('writer-' + key + '.lock')
    guard_state, row['guardPid'] = probe_lock(guard)
    states = [guard_state]
    row['writerPid'] = None
    if row['persistent']:
        directories = [folder / ('session-' + key) if row['mode'] == 'pty' else folder]
        state = 'missing'
    else:
        directories = temporary
        state = 'snapshot'
    matches = []
    for directory in directories:
        if not private_dir(directory):
            continue
        writer = directory / 'thread-writer-locks' / (thread + '.lock')
        status, pid = probe_lock(writer)
        states.append(status)
        if pid:
            row['writerPid'] = pid
        for f in directory.glob('sessions/*/*/*/rollout-*-' + thread + '.jsonl*'):
            if f.name.endswith(('.jsonl', '.jsonl.zst')):
                matches.append((directory, f))
    if len(matches) > 1:
        state = 'ambiguous'
    elif matches:
        directory, source = matches[0]
        meta = header(source)
        if meta.get('id') != thread or meta.get('cwd') != row['cwd']:
            raise ValueError('different thread or project')
        row.update(home=str(directory), rollout=str(source),
                   updated=max(row['updated'], int(source.stat().st_mtime)))
        if row['persistent']:
            state = 'ready'
    row['lock'] = next((s for s in ('active', 'unknown', 'stale') if s in states), 'none')
    row['lockPids'] = sorted({pid for pid in (row['writerPid'], row['guardPid']) if pid})
    row['state'] = {'active': 'locked', 'unknown': 'unverified'}.get(row['lock'], state)


def discover(thread=None, *, home=None):
    """Read only known Dual catalogs. A migrated PTY source is an alias of its continuation."""
    home = Path(home) if home else Path.home()
    base = Path(os.environ.get('CODEX_HOME', home / '.codex'))
    temporary = [p for pattern in ('dual-session-*', 'plus-pty-*') for p in base.glob(pattern)]
    roots = [*home.glob('.dual-closure-*'),
             *Path(os.environ.get('DUAL_LEGACY_ROOT', home / 'codex-dual-host')).expanduser().glob('closure-*/.dual-private')]
    choices = collections.defaultdict(list)
    for root in sorted(roots):
        if not private_dir(root):
            continue
        peer = None
        try:
            target = root / 'ssh-target'
            if owned(target).st_size < 256:
                name = target.read_text().strip()
                if re.fullmatch(r'[a-zA-Z0-9_][a-zA-Z0-9_.@-]*', name):
                    peer = name
        except FileNotFoundError:
            pass
        for folder in root.iterdir():
            if not CATALOG.fullmatch(folder.name) or not private_dir(folder):
                continue
            for index in sorted(folder.glob('dual-*.json')):
                try:
                    row = metadata(index)
                    if row is None:
                        continue
                    row['peerAlias'] = peer
                    choices[(row['account'], row['project'], row['cwd'], row['key'])].append(row)
                    locate(row, temporary)
                except (OSError, ValueError, KeyError, TypeError, AttributeError) as exc:
                    print('Dual history binding unavailable (' + type(exc).__name__ + ')',
                          file=sys.stderr)
    records = []
    for group in choices.values():
        persistent = [row for row in group if row['persistent']]
        row = max(persistent or group, key=lambda item: item['updated'])
        if 'state' not in row:
            row.update(state='unverified', lock='unknown', lockPids=[])
        if len(persistent) > 1 or len({item['thread'] for item in group}) > 1 and not row['continuedFrom']:
            row['state'] = 'ambiguous'
        if not thread or thread in (row['thread'], row['key'], row['continuedFrom']):
            records.append(row)
    return sorted(records, key=lambda item: -item['updated'])


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--thread', help='Exact thread UUID or legacy PTY source key')
    args = parser.parse_args()
    print(json.dumps(discover(args.thread), ensure_ascii=False))
