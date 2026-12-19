"""Import unlocked Dual transcripts through SSH into a private Mac home.

Dry run by default. The only install destination is the dedicated legacy-codex
directory; neither an existing destination nor the original sessions are edited.
"""
import argparse
import datetime
import inspect
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

import legacy


def export_visible(project_key):
    """Source-side filter sent through SSH together with legacy.py (no remote install)."""
    from contextlib import ExitStack

    def emit(tag, data, stamp):
        print(json.dumps(dict(timestamp=stamp, type=tag, payload=data), ensure_ascii=False))

    def text(value):
        if re.search(r'-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|\bsk-[A-Za-z0-9_-]{24,}|'
                     r'\bBearer\s+[A-Za-z0-9_.-]{24,}|\bgh[pousr]_[A-Za-z0-9_-]{30,}|'
                     r'\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{20,}\.', value, re.I):
            raise ValueError('疑似敏感内容，已取消导入')
        return value

    def project(stream):
        images = []
        active = False
        for line in stream:
            if not line.endswith(b'\n'):
                raise ValueError('历史记录写入未完成')
            row = json.loads(line)
            data, stamp = row['payload'], row['timestamp']
            kind = data.get('type')
            if row['type'] == 'response_item' and kind == 'message' and data['role'] == 'user':
                # Old event records use /tmp image paths, but the paired input
                # already contains the image. Never open paths found in a chat.
                images.extend(c['image_url'] for c in data['content'] if c['type'] == 'input_image')
            if row['type'] != 'event_msg':
                continue
            if kind in ('task_started', 'task_complete', 'turn_aborted'):
                active = kind == 'task_started'
                fields = ('type', 'turn_id', 'root_turn_id', 'started_at', 'completed_at',
                          'duration_ms', 'model_context_window', 'collaboration_mode_kind', 'reason')
                emit('event_msg', {k: data[k] for k in fields if k in data}, stamp)
                continue
            if kind != 'item_completed' or data['item']['type'] not in ('UserMessage', 'AgentMessage'):
                continue
            item = data['item']
            user = item['type'] == 'UserMessage'
            # Portable (non-paginated) JSONL has two distinct representations.
            # event_msg backs thread/read; response_item supplies model context.
            # Retaining paginated mode would depend on the source's state DB.
            context = []
            for part in item['content']:
                if part['type'] in ('local_image', 'image'):
                    if not images:
                        raise ValueError('无法核对原始图片')
                    url = images.pop(0)
                    if not url.startswith(('data:image/png;base64,', 'data:image/jpeg;base64,',
                                           'data:image/webp;base64,', 'data:image/gif;base64,')):
                        raise ValueError('图片未内嵌')
                    context.append(dict(type='input_image', image_url=url))
                elif part['type'] in ('text', 'Text'):
                    context.append(dict(type='input_text' if user else 'output_text',
                                        text=text(part['text'])))
                else:
                    raise ValueError('无法保留的消息类型')
            if images:
                raise ValueError('图片与原始消息未匹配')
            for q in item.get('questions') or []:
                suffix = '\n' + q['title'] + '\n' + ' / '.join(q['options'])
                context.append(dict(type='output_text', text=text(suffix)))
            message = ''.join(part.get('text', '') for part in context)
            if user:
                urls = [part['image_url'] for part in context if part['type'] == 'input_image']
                visible = dict(type='user_message', message=message, images=urls,
                               local_images=[], text_elements=[])
            else:
                visible = dict(type='agent_message', message=message, phase=item.get('phase'))
            emit('event_msg', visible, stamp)
            response = dict(type='message', id=item['id'], role='user' if user else 'assistant',
                            content=context)
            if not user:
                response.update(phase=item.get('phase'), status='completed')
            emit('response_item', response, stamp)
        if images or active:
            raise ValueError('存在进行中的轮次或未匹配图片')

    account = None
    for row in discover():
        if row['mode'] != 'pty':
            continue
        if (row['account'], row['project'], row['projectKey']) != ('ubuntu', 'mac', project_key):
            continue
        if not row['persistent']:
            continue
        if row['state'] != 'ready':
            raise ValueError('旧会话正在运行或尚不可核验')
        folder = Path(row['binding']).parent
        tid = row['thread']
        with ExitStack() as locked:
            # Legacy Dual opened these with LOCK_EX. Do not create or break locks.
            for path in [folder / ('writer-' + row['key'] + '.lock'),
                         Path(row['home']) / 'thread-writer-locks' / (tid + '.lock')]:
                owned(path)
                handle = locked.enter_context(path.open('rb'))
                fcntl.flock(handle, fcntl.LOCK_SH | fcntl.LOCK_NB)
            if metadata(Path(row['binding']))['thread'] != tid:
                raise ValueError('历史索引已变化')
            source = Path(row['rollout'])
            before = owned(source)
            with source.open('rb') as stream:
                info = json.loads(stream.readline())
                meta = info['payload']
                identity = [meta.get('creator_user_id'), meta.get('creator_account_id')]
                parts = [str(Path.home()/'.codex'), machine_key(), 'ubuntu', identity]
                expected = 'pty-' + hashlib.sha256(json.dumps(parts, sort_keys=True).encode()).hexdigest()
                if (info['type'] != 'session_meta' or meta['id'] != tid
                        or meta['cwd'] != row['cwd'] or not all(identity) or folder.name != expected
                        or (account is not None and identity != account)):
                    raise ValueError('原始用户、目录、工作区或终端记录不匹配')
                account = identity
                fields = ('id', 'session_id', 'timestamp', 'cwd', 'originator', 'cli_version', 'source')
                clean = {k: meta[k] for k in fields if k in meta}
                clean.update(model_provider='dual', thread_name=text(row['title']))
                emit('session_meta', clean, info['timestamp'])
                project(stream)
            after = owned(source)
            if not os.path.samestat(before, after) or before.st_mtime_ns != after.st_mtime_ns:
                raise ValueError('读取期间记录有变化')


def receive(target, folder, hostname=None, host_key_alias=None):
    if not re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9_.@-]*', target):
        raise ValueError('请使用原 SSH 别名')
    cmd = ['/usr/bin/ssh', '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
           '-o', 'ClearAllForwardings=yes', '-o', 'ConnectTimeout=10']
    for option, value in [('HostName', hostname), ('HostKeyAlias', host_key_alias)]:
        if value:
            if not re.fullmatch(r'[A-Za-z0-9_.:-]+', value):
                raise ValueError('请使用已验证的主机名或地址')
            cmd += ['-o', option + '=' + value]
    script = Path(legacy.__file__).read_text().split("if __name__ ==")[0]
    script += inspect.getsource(export_visible) + '\nexport_visible(' + repr(legacy.machine_key()) + ')\n'
    with tempfile.TemporaryFile(dir=folder) as wire:
        subprocess.run([*cmd, target, 'python3 -IB -'], input=script.encode(), stdout=wire, check=True)
        wire.seek(0)
        return write_sessions(wire, folder)


def write_sessions(wire, folder):
    from contextlib import ExitStack
    stats = {'threads': 0, 'users': 0, 'assistants': 0, 'images': 0}
    sessions = {}
    with ExitStack() as files:
        for line in wire:
            rec = json.loads(line)
            data = rec['payload']
            if rec['type'] == 'session_meta':
                tid = data['id']
                cwd = Path(data['cwd'])
                if (not legacy.THREAD.fullmatch(tid) or tid in sessions
                        or not cwd.is_absolute() or cwd.resolve() != cwd or not cwd.is_dir()
                        or cwd.lstat().st_uid != os.getuid() or Path.home() not in (cwd, *cwd.parents)):
                    raise ValueError('原始线程或本机项目路径与当前用户不匹配')
                start = datetime.datetime.fromisoformat(data['timestamp'].replace('Z', '+00:00'))
                sub = folder / 'sessions' / start.strftime('%Y/%m/%d')
                sub.mkdir(mode=0o700, parents=True, exist_ok=True)
                path = sub / ('rollout-' + start.strftime('%Y-%m-%dT%H-%M-%S-') + tid + '.jsonl')
                out = files.enter_context(path.open('xb'))
                index = dict(id=tid, thread_name=data['thread_name'], created_at=data['timestamp'])
                sessions[tid] = (index, path)
                stats['threads'] += 1
            elif rec['type'] == 'response_item':
                stats['users' if data['role'] == 'user' else 'assistants'] += 1
                stats['images'] += sum(x['type']=='input_image' for x in data['content'])
            elif rec['type'] != 'event_msg':
                raise ValueError('收到未知记录类型')
            index['updated_at'] = rec['timestamp']
            out.write(line)
    if not sessions:
        raise ValueError('未找到绑定到本机的旧记录')
    with (folder/'session_index.jsonl').open('x') as stream:
        for entry, path in sessions.values():
            stamp = datetime.datetime.fromisoformat(entry['updated_at'].replace('Z', '+00:00')).timestamp()
            os.utime(path, (stamp, stamp))
            print(json.dumps(entry, ensure_ascii=False), file=stream)
    return stats


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('target', help='Known SSH host alias for the old Linux account host')
    parser.add_argument('--hostname')
    parser.add_argument('--host-key-alias')
    parser.add_argument('--install', action='store_true', help='Publish to the fixed, empty Dual home')
    args = parser.parse_args()
    if sys.platform != 'darwin':
        raise SystemExit('请在原 Mac 上执行')
    os.umask(0o077)
    dest = Path.home() / '.local/state/dual-next/legacy-codex'
    parent = None
    if args.install:
        if os.path.lexists(dest):
            raise SystemExit('目标已存在，保持原样')
        parent = dest.parent
        if parent.resolve() != parent:
            raise SystemExit('目标路径包含软链接')
        parent.mkdir(parents=True, mode=0o700, exist_ok=True)
        if parent.stat().st_uid != os.getuid():
            raise SystemExit('目标目录不属于当前用户')
    with tempfile.TemporaryDirectory(prefix='dual-import-', dir=parent) as tmp:
        staged = Path(tmp) / 'legacy'
        staged.mkdir(mode=0o700)
        stats = receive(args.target, staged, args.hostname, args.host_key_alias)
        if args.install:
            # rename of a directory cannot overwrite a populated Codex home.
            if os.path.lexists(dest):
                raise SystemExit('导入期间目标已创建，保持原样')
            staged.rename(dest)
        print(json.dumps(dict(stats, installed=args.install)))


if __name__ == '__main__':
    main()
