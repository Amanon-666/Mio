#!/usr/bin/env python3
"""Install the pinned MIT workbench from local source and its vendored browser assets."""
import argparse
import base64
import hashlib
import re
import tarfile
import urllib.request
from pathlib import Path
import os
import shutil
import subprocess
import tempfile

import core_dist
from run import checked_node

HERE = Path(__file__).resolve().parent
COMMIT = '51d4fcc7a12fa62b2a5293a1555f653e7ee6ac5d'


def install_herdr(target, previous, requested):
    """Preserve existing persistent terminals without requiring Core on new installs."""
    if os.uname().sysname != 'Darwin':
        return
    if (previous / 'Herdr Core.app').is_dir():
        shutil.copytree(previous, target, symlinks=True)
    elif requested:
        arch = {'arm64': 'aarch64', 'x86_64': 'x86_64'}[os.uname().machine]
        target.mkdir()
        with core_dist.package("macos-" + arch) as tmp:
            subprocess.run(['/usr/bin/tar', '-xzf', '-', '-C', target, 'Herdr Core.app',
                            'LICENSE', 'THIRD-PARTY-NOTICES'], stdin=tmp, check=True)
    else:
        return
    signing = 'anchor apple generic and identifier "dev.herdr.core" and certificate leaf[subject.OU] = "2W9652Q7QR"'
    subprocess.run(['/usr/bin/codesign', '--verify', '--strict', '-R=' + signing, target / 'Herdr Core.app'], check=True)


def install_docx(node, deps, vendor):
    # docx-preview creates elements with global document/Node. Bind both to
    # the script-disabled preview frame so no document styles touch Studio.
    subprocess.run([node, 'node_modules/esbuild/bin/esbuild', 'node_modules/docx-preview/dist/docx-preview.mjs',
                    '--bundle', '--minify', '--global-name=docx',
                    '--banner:js=export function wordReader({document, Node}) {',
                    '--footer:js=return docx; }',
                    '--outfile=' + str((vendor / 'docx-preview.js').resolve())], cwd=deps, check=True)
    modules = Path(deps) / 'node_modules'
    shutil.copy2(modules / 'docx-preview/LICENSE', vendor / 'LICENSE.docx-preview')
    shutil.copy2(modules / 'jszip/LICENSE.markdown', vendor / 'LICENSE.jszip')


def install_katex(vendor):
    # Keep formulae and fonts local, including in standalone Studio builds.
    version = '0.19.1'
    digest = 'jG8uKntjSEcm2EpQOh0XturpPuuC9r3Sq5HLHdsFdWZT27E672SF19QEi+of0/YeOy15lDgRhKvr5614uRrEfA=='
    target = vendor / 'katex'
    (target / 'fonts').mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryFile() as tmp:
        with urllib.request.urlopen(f'https://registry.npmjs.org/katex/-/katex-{version}.tgz', timeout=60) as response:
            shutil.copyfileobj(response, tmp)
        tmp.seek(0)
        if hashlib.sha512(tmp.read()).digest() != base64.b64decode(digest):
            raise ValueError('KaTeX 校验失败')
        tmp.seek(0)
        with tarfile.open(fileobj=tmp, mode='r:gz') as archive:
            for entry in archive:
                source = Path(entry.name)
                if not entry.isfile():
                    continue
                if entry.name in ('package/LICENSE', 'package/dist/katex.min.js', 'package/dist/katex.min.css'):
                    dest = target / source.name
                elif source.parent == Path('package/dist/fonts') and source.suffix == '.woff2':
                    dest = target / 'fonts' / source.name
                else:
                    continue
                with archive.extractfile(entry) as src, dest.open('wb') as out:
                    shutil.copyfileobj(src, out)


def install_pdfjs(vendor):
    # The viewer and its worker run locally. No document is sent to a CDN.
    version = '6.5.438'
    digest = 'vg8Pw1x+AFKy4AMDvhuWl5cOYV8d698UoEANoFFhc79hqXDnZQqnOXoxw3HG907WHOg1JYOvLhP756boddFxpA=='
    target = vendor / 'pdfjs'
    url = f'https://registry.npmjs.org/pdfjs-dist/-/pdfjs-dist-{version}.tgz'
    with tempfile.TemporaryFile() as tmp:
        with urllib.request.urlopen(url, timeout=60) as response:
            shutil.copyfileobj(response, tmp)
        tmp.seek(0)
        if hashlib.sha512(tmp.read()).digest() != base64.b64decode(digest):
            raise ValueError('PDF.js 校验失败')
        tmp.seek(0)
        files = {'build/pdf.min.mjs': 'pdf.js', 'build/pdf.worker.min.mjs': 'pdf.worker.js', 'LICENSE': 'LICENSE'}
        with tarfile.open(fileobj=tmp, mode='r:gz') as archive:
            for entry in archive:
                name = entry.name.removeprefix('package/')
                if not entry.isfile() or not (name in files or name.startswith(('cmaps/', 'standard_fonts/'))
                                              or name.endswith('_nowasm_fallback.js')):
                    continue
                dest = target / files.get(name, name)
                dest.parent.mkdir(parents=True, exist_ok=True)
                with archive.extractfile(entry) as src, dest.open('wb') as out:
                    shutil.copyfileobj(src, out)


def version_ui(public):
    """Version only bundled code. The shell and session data stay uncached."""
    index = public / 'index.html'

    def version(match):
        attr, name = match.groups()
        base = public.parents[2] / 'shared' if name == 'model-reasoning.js' else public
        revision = hashlib.sha256((base / name).read_bytes()).hexdigest()[:20]
        return f'{attr}="/{name}?mio={revision}"'

    index.write_text(re.sub(r'(src|href)="/([\w./-]+\.(?:css|js))(?:\?[^"]*)?"',
                            version, index.read_text(encoding='utf-8')), encoding='utf-8')


def install(upstream, root):
    node = checked_node()
    dest = root / 'agent'
    dest.mkdir()
    # Use committed files only, even if the source checkout has local edits.
    with tempfile.TemporaryFile() as archive:
        subprocess.run(['git', '-C', upstream, 'archive', COMMIT, 'LICENSE', 'package.json',
                        'package-lock.json', 'apps', 'shared',
                        ':(exclude)apps/mobile-web/public/terminal-panel.*'], stdout=archive, check=True)
        archive.seek(0)
        subprocess.run(['tar', '-xf', '-', '-C', dest], stdin=archive, check=True)
    # The activity patch adjusts descriptor rendering after the shell is in place.
    for layer in ('history-dedup', 'studio', 'workbench', 'activity', 'presentation', 'stream', 'appearance', 'rail',
                  'resume', 'attach-ui', 'model-ui', 'unread', 'preview', 'board', 'codex-chat', 'talk', 'api-source', 'math'):
        patch = HERE / (layer + '.patch')
        subprocess.run(['git', 'apply', '--no-index', patch], cwd=dest, check=True)
    shutil.copy2(HERE / 'launch.cjs', dest)
    for file in ('access.cjs', 'models.cjs', 'cli-options.cjs', 'codex-profiles.cjs', 'board.cjs', 'collab.cjs', 'live-rounds.cjs', 'flow.cjs', 'team.cjs', 'team-store.cjs', 'orca-brief.js', 'herdr.cjs', 'terminal-host.cjs',
                 'conversations.cjs', 'claude-chat.cjs', 'agy-chat.cjs', 'changes.cjs', 'turn-changes.cjs', 'file-ledger.cjs'):
        shutil.copy2(HERE / file, dest / 'apps/relay')
    for name in ('history.cjs', 'provider-host.cjs', 'providers.cjs', 'native-replies.cjs', 'team-mcp.cjs', 'team-launch.cjs', 'codex-chat.cjs'):
        shutil.copy2(HERE / name, dest / 'shared')
    # Only agent-common's stdio transport is needed, no dashboard or native database.
    shutil.copytree(HERE / 'runtime/agent-common', dest / 'shared/agent-common')
    shutil.copy2(HERE / 'runtime/LICENSE.relay', dest / 'shared')
    public = dest / 'apps/mobile-web/public'
    for license_name in ('LICENSE.orca','LICENSE.xyflow'):
        shutil.copy2(HERE / 'runtime' / license_name, public / 'vendor')
    install_pdfjs(public / 'vendor')
    install_katex(public / 'vendor')
    # Use the upstream terminal service and xterm assets with the pinned PTY.
    with tempfile.TemporaryDirectory() as deps:
        for name in ('package.json', 'package-lock.json'):
            shutil.copy2(HERE / 'runtime' / name, deps)
        # npm normally uses /usr/bin/env node. Honor a custom binary name too.
        (Path(deps) / 'node').symlink_to(node)
        env = dict(os.environ, PATH=os.pathsep.join((deps, str(node.parent), os.environ['PATH'])))
        subprocess.run(['npm', 'ci', '--ignore-scripts', '--no-fund', '--no-audit'], cwd=deps, env=env, check=True)
        shutil.copy2(HERE / 'runtime/build-diffs.cjs', deps)
        subprocess.run([node, 'build-diffs.cjs', str((public / 'vendor/diffs').resolve())], cwd=deps, check=True)
        install_docx(node, deps, public / 'vendor')
        # Only Studio on macOS runs the PTY. Keep the native runtime, not
        # the Windows binaries, compiler headers or build dependencies.
        modules = Path(deps) / 'node_modules'
        for name in ('xstate','eventsource-parser','@xterm/headless','@xterm/addon-serialize','@dagrejs/graphlib','diff'):
            shutil.copytree(modules / name, dest / 'node_modules' / name)
        source = modules / 'node-pty'
        pty = dest / 'node_modules/node-pty'
        shutil.copytree(source / 'lib', pty / 'lib', ignore=shutil.ignore_patterns('*.map', '*.test.js'))
        for name in ('LICENSE', 'package.json'):
            shutil.copy2(source / name, pty)
        for folder in (source / 'prebuilds').glob('darwin-*'):
            target = pty / 'prebuilds' / folder.name
            shutil.copytree(folder, target)
            (target / 'spawn-helper').chmod(0o755)
        shutil.copy2(modules / 'sortablejs/Sortable.min.js', public / 'vendor')
        shutil.copy2(modules / 'sortablejs/LICENSE', public / 'vendor/LICENSE.sortablejs')
        shutil.copy2(modules / 'dockview-core/dist/dockview-core.min.js', public / 'vendor/dockview-core.min.js')
        shutil.copy2(modules / 'dockview-core/LICENCE.md', public / 'vendor/LICENSE.dockview-core')
        for name in ('drawflow.min.js', 'drawflow.min.css'):
            shutil.copy2(modules / 'drawflow/dist' / name, public / 'vendor')
        shutil.copy2(modules / '@dagrejs/dagre/dist/dagre.min.js', public / 'vendor')
        for name in ('drawflow', '@dagrejs/dagre', '@dagrejs/graphlib'):
            shutil.copy2(modules / name / 'LICENSE', public / 'vendor' / ('LICENSE.' + Path(name).name))
    for name in ('thread-reply.js', 'thread-reply.css', 'thread-find.js', 'thread-find.css',
                 'thread-text.js', 'thread-transfer.js', 'thread-transfer.css', 'thread-actions.js', 'thread-actions.css', 'thread-groups.css',
                 'people.js', 'people.css', 'changes.js', 'changes.css', 'timeline.js', 'members.js', 'members.css', 'start-chat.js', 'terminal-view.js', 'conversation-view.js', 'notify.js', 'conversations.js', 'conversations.css',
                 'windows.js', 'windows.css', 'orca-brief.js', 'flow.js', 'flow.css', 'team-chat.js', 'rounds.js', 'team.css', 'profiles.js', 'quick-open.js', 'quick-open.css', 'board.js', 'board.css', 'file-preview.js', 'file-preview.css', 'files.css', 'files.js', 'file-actions.js', 'compact.css', 'icons.js', 'workbench.js', 'composer.css', 'composer.js',
                 'activity.css', 'activity.js', 'options.js', 'options.css', 'messages.js', 'messages.css',
                 'stream.js', 'stream.css', 'math.js', 'math.css', 'host-picker.js', 'host-picker.css', 'surface.css', 'type.css'):
        shutil.copy2(HERE / name, public)
    shutil.copy2(HERE.parent / 'ui/appearance.js', public)
    shutil.copytree(HERE.parent / 'ui/arts', public / 'arts')
    version_ui(public)
    shutil.copy2(HERE / 'run.py', root)
    for filename in ('apps/relay/cli-options.cjs', 'apps/relay/codex-profiles.cjs', 'apps/relay/board.cjs', 'apps/relay/collab.cjs', 'apps/relay/live-rounds.cjs', 'shared/native-replies.cjs',
                     'apps/relay/team.cjs', 'apps/relay/team-store.cjs', 'apps/relay/flow.cjs', 'apps/relay/conversations.cjs',
                     'apps/relay/changes.cjs', 'apps/relay/turn-changes.cjs', 'apps/relay/file-ledger.cjs', 'apps/relay/claude-chat.cjs', 'apps/relay/agy-chat.cjs', 'shared/codex-chat.cjs', 'shared/team-mcp.cjs', 'shared/team-launch.cjs',
                     'apps/mobile-web/public/thread-reply.js', 'apps/mobile-web/public/thread-find.js',
                     'apps/mobile-web/public/thread-text.js', 'apps/mobile-web/public/thread-transfer.js', 'apps/mobile-web/public/thread-actions.js',
                     'apps/mobile-web/public/people.js', 'apps/mobile-web/public/changes.js', 'apps/mobile-web/public/timeline.js', 'apps/mobile-web/public/members.js', 'apps/mobile-web/public/start-chat.js', 'apps/mobile-web/public/terminal-view.js', 'apps/mobile-web/public/conversation-view.js',
                     'apps/mobile-web/public/notify.js', 'apps/mobile-web/public/conversations.js', 'apps/mobile-web/public/windows.js', 'apps/mobile-web/public/quick-open.js', 'apps/mobile-web/public/rounds.js', 'apps/mobile-web/public/team-chat.js', 'apps/mobile-web/public/flow.js', 'apps/mobile-web/public/orca-brief.js', 'apps/mobile-web/public/profiles.js', 'apps/mobile-web/public/board.js', 'shared/providers.cjs',
                     'shared/provider-host.cjs', 'apps/relay/server.js', 'apps/host-agent/agent.js', 'launch.cjs',
                     'apps/mobile-web/public/app.js', 'apps/mobile-web/public/appearance.js', 'apps/mobile-web/public/arts/backdrop.js', 'apps/mobile-web/public/workbench.js',
                     'apps/mobile-web/public/icons.js', 'apps/mobile-web/public/activity.js',
                     'apps/mobile-web/public/composer.js', 'apps/mobile-web/public/options.js',
                     'apps/mobile-web/public/file-actions.js', 'apps/mobile-web/public/files.js',
                     'apps/mobile-web/public/file-preview.js', 'apps/mobile-web/public/messages.js', 'apps/mobile-web/public/stream.js',
                     'apps/mobile-web/public/host-picker.js', 'apps/mobile-web/public/markdown-renderer.js', 'apps/mobile-web/public/math.js',
                     'apps/relay/herdr.cjs', 'apps/relay/terminal-host.cjs', 'apps/relay/access.cjs', 'apps/relay/models.cjs', 'shared/history.cjs'):
        subprocess.run([node, '--check', filename], cwd=dest, check=True)
    shutil.copy2(HERE / 'start-agent', root)
    shutil.copy2(HERE / 'install-agent.py', root)
    shutil.copy2(HERE / 'core_dist.py', root)
    (root / '.dual-studio').write_text(COMMIT + '\n', encoding='ascii')


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument('--dest', type=Path, default=Path('~/.local/share/dual-next/studio'))
    parser.add_argument('--source', type=Path, default=HERE.parent / 'upstream/remote_codex')
    parser.add_argument('--with-herdr', action='store_true', help='安装 Herdr Core，使终端在工作台后台重启后仍可接回')
    args = parser.parse_args()
    dest = args.dest.expanduser().absolute()
    if dest.is_symlink() or (dest.exists() and not (dest / '.dual-studio').is_file() and any(dest.iterdir())):
        parser.error('目标目录不是独立的 Dual Studio 安装目录。')
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='.studio-build-', dir=dest.parent) as temp:
        stage = Path(temp) / 'studio'
        stage.mkdir()
        install_herdr(stage / 'herdr', dest / 'herdr', args.with_herdr)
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
