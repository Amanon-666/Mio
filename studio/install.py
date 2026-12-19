#!/usr/bin/env python3
"""Install the pinned MIT workbench from local source and its vendored browser assets."""
import argparse
from pathlib import Path
import os
import shutil
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
COMMIT = '51d4fcc7a12fa62b2a5293a1555f653e7ee6ac5d'


def install(upstream, root):
    dest = root / 'agent'
    dest.mkdir()
    # Use committed files only, even if the source checkout has local edits.
    with tempfile.TemporaryFile() as archive:
        subprocess.run(['git', '-C', upstream, 'archive', COMMIT, 'LICENSE', 'package.json',
                        'package-lock.json', 'apps', 'shared'], stdout=archive, check=True)
        archive.seek(0)
        subprocess.run(['tar', '-xf', '-', '-C', dest], stdin=archive, check=True)
    # The activity patch adjusts descriptor rendering after the shell is in place.
    for layer in ('history-dedup', 'studio', 'workbench', 'activity', 'presentation', 'stream', 'appearance', 'rail',
                  'resume', 'attach-ui', 'model-ui', 'unread'):
        patch = HERE / (layer + '.patch')
        subprocess.run(['git', 'apply', '--no-index', patch], cwd=dest, check=True)
    shutil.copy2(HERE / 'launch.cjs', dest)
    for file in ('access.cjs', 'models.cjs'):
        shutil.copy2(HERE / file, dest / 'apps/relay')
    shutil.copy2(HERE / 'history.cjs', dest / 'shared')
    public = dest / 'apps/mobile-web/public'
    for name in ('compact.css', 'icons.js', 'workbench.js', 'composer.css', 'composer.js',
                 'activity.css', 'activity.js', 'options.js', 'options.css', 'messages.js', 'messages.css',
                 'stream.js', 'stream.css', 'host-picker.js', 'host-picker.css', 'surface.css', 'type.css'):
        shutil.copy2(HERE / name, public)
    shutil.copy2(HERE.parent / 'ui/appearance.js', public)
    shutil.copytree(HERE.parent / 'ui/arts', public / 'arts')
    shutil.copy2(HERE / 'run.py', root)
    node = shutil.which(os.environ.get('DUAL_NODE_BIN', 'node'))
    if not node:
        raise SystemExit('请设置 DUAL_NODE_BIN。')
    subprocess.run([node, '-e', 'if (+process.versions.node.split(".")[0] < 22) throw Error("Node 22+ required")'],
                   cwd=dest, check=True)
    for filename in ('apps/relay/server.js', 'apps/host-agent/agent.js', 'launch.cjs',
                     'apps/mobile-web/public/app.js', 'apps/mobile-web/public/appearance.js', 'apps/mobile-web/public/workbench.js',
                     'apps/mobile-web/public/icons.js', 'apps/mobile-web/public/activity.js',
                     'apps/mobile-web/public/composer.js', 'apps/mobile-web/public/options.js',
                     'apps/mobile-web/public/messages.js', 'apps/mobile-web/public/stream.js',
                     'apps/mobile-web/public/host-picker.js', 'apps/mobile-web/public/markdown-renderer.js',
                     'apps/relay/access.cjs', 'apps/relay/models.cjs', 'shared/history.cjs'):
        subprocess.run([node, '--check', filename], cwd=dest, check=True)
    shutil.copy2(HERE / 'start-agent', root)
    shutil.copy2(HERE / 'install-agent.py', root)
    (root / '.dual-studio').write_text(COMMIT + '\n', encoding='ascii')


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument('--dest', type=Path, default=Path('~/.local/share/dual-next/studio'))
    parser.add_argument('--source', type=Path, default=HERE.parent / 'upstream/remote_codex')
    args = parser.parse_args()
    dest = args.dest.expanduser().absolute()
    if dest.is_symlink() or (dest.exists() and not (dest / '.dual-studio').is_file() and any(dest.iterdir())):
        parser.error('目标目录不是独立的 Dual Studio 安装目录。')
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='.studio-build-', dir=dest.parent) as temp:
        stage = Path(temp) / 'studio'
        stage.mkdir()
        install(args.source.expanduser().resolve(), stage)
        previous = Path(temp) / 'previous'
        if dest.exists():
            dest.rename(previous)
        try:
            stage.rename(dest)
        except OSError:
            if previous.exists():
                previous.rename(dest)
            raise
    print(dest / 'run.py')


if __name__ == '__main__':
    main()
