#!/usr/bin/env python3
"""Install the pinned MIT workbench from local source and its vendored browser assets."""
import argparse
import base64
import hashlib
import json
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
from theme import apply_theme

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


def assemble(upstream, dest):
    """Lay out the workbench source tree without downloading browser assets.

    The installer and the tests share this step, so a module missing from
    modules.json or a patch that no longer applies fails in both.
    """
    # Use committed files only, even if the source checkout has local edits.
    with tempfile.TemporaryFile() as archive:
        subprocess.run(['git', '-C', upstream, 'archive', COMMIT, 'LICENSE', 'package.json',
                        'package-lock.json', 'apps', 'shared',
                        ':(exclude)apps/mobile-web/public/terminal-panel.*'], stdout=archive, check=True)
        archive.seek(0)
        subprocess.run(['tar', '-xf', '-', '-C', dest], stdin=archive, check=True)
    # Every upstream file belongs to a single adapter. Apply them together;
    # no patch consumes the output of another patch.
    patches = [HERE / 'patches' / (name + '.patch') for name in ('shared', 'host', 'relay', 'web')]
    subprocess.run(['git', 'apply', '--no-index', *patches], cwd=dest, check=True)

    def module(name, folder):
        return Path(shutil.copy2(HERE / name, dest / folder))

    modules = json.loads((HERE / 'modules.json').read_text(encoding='utf-8'))
    compiled = [module('launch.cjs', '.')]
    compiled += [module(name, 'apps/relay') for name in modules['relay']]
    compiled += [module(name, 'shared') for name in modules['shared']]
    # Only agent-common's stdio transport is needed, no dashboard or native database.
    shutil.copytree(HERE / 'runtime/agent-common', dest / 'shared/agent-common')
    shutil.copy2(HERE / 'runtime/LICENSE.relay', dest / 'shared')
    public = dest / 'apps/mobile-web/public'
    # Load order and membership are both defined by index.html.
    names = set(re.findall(r'(?:src|href)="/([\w.-]+\.(?:js|css))(?=[?"])',
                           (public / 'index.html').read_text(encoding='utf-8')))
    names.update(modules.get('web', []))
    for name in sorted(names):
        if (HERE / name).is_file():
            compiled.append(module(name, public))
    shutil.copy2(HERE.parent / 'ui/appearance.js', public)
    shutil.copytree(HERE.parent / 'ui/arts', public / 'arts')
    compiled.extend([dest / 'apps/relay/server.js', dest / 'apps/host-agent/agent.js',
                     dest / 'apps/host-agent/codex-app-server-runner.js', dest / 'shared/codex-discovery.js',
                     public / 'app.js', public / 'appearance.js', public / 'arts/backdrop.js',
                     public / 'markdown-renderer.js'])
    return compiled


def check_syntax(node, dest, files):
    for filename in files:
        if filename.suffix in ('.js', '.cjs'):
            subprocess.run([node, '--check', filename], cwd=dest, check=True)


def install(upstream, root):
    node = checked_node()
    dest = root / 'agent'
    dest.mkdir()
    compiled = assemble(upstream, dest)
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
        for name in ('build-diffs.cjs', 'highlight.mjs', 'theme.mjs'):
            shutil.copy2(HERE / 'runtime' / name, deps)
        subprocess.run([node, 'build-diffs.cjs', str((public / 'vendor/diffs').resolve())], cwd=deps, check=True)
        install_docx(node, deps, public / 'vendor')
        # Only Studio on macOS runs the PTY. Keep the native runtime, not
        # the Windows binaries, compiler headers or build dependencies.
        modules = Path(deps) / 'node_modules'
        for name in ('@xterm/headless','@xterm/addon-serialize','@dagrejs/graphlib','diff'):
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
        # The page's xterm is upstream's 6.0. This GPU renderer is the
        # release made for it, pinned and verified by the lockfile.
        shutil.copy2(modules / '@xterm/addon-webgl/lib/addon-webgl.js', public / 'vendor/xterm/addon-webgl.js')
        shutil.copy2(modules / '@xterm/addon-webgl/LICENSE', public / 'vendor/xterm/LICENSE.addon-webgl')
        shutil.copy2(modules / 'dockview-core/dist/dockview-core.min.js', public / 'vendor/dockview-core.min.js')
        shutil.copy2(modules / 'dockview-core/LICENCE.md', public / 'vendor/LICENSE.dockview-core')
        for name in ('drawflow.min.js', 'drawflow.min.css'):
            shutil.copy2(modules / 'drawflow/dist' / name, public / 'vendor')
        shutil.copy2(modules / '@dagrejs/dagre/dist/dagre.min.js', public / 'vendor')
        for name in ('drawflow', '@dagrejs/dagre', '@dagrejs/graphlib'):
            shutil.copy2(modules / name / 'LICENSE', public / 'vendor' / ('LICENSE.' + Path(name).name))
    # rail.css loads last. Private rules join it before the files are versioned.
    apply_theme(public / 'rail.css', public / 'arts', 'studio.css')
    version_ui(public)
    shutil.copy2(HERE / 'run.py', root)
    check_syntax(node, dest, compiled)
    shutil.copy2(HERE / 'start-agent', root)
    shutil.copy2(HERE / 'install-agent.py', root)
    shutil.copy2(HERE / 'core_dist.py', root)
    (root / '.dual-studio').write_text(COMMIT + '\n', encoding='ascii')


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument('--dest', type=Path, default=Path('~/.local/share/dual-next/studio'))
    parser.add_argument('--local', action='store_true', help='使用本机 CLI，无模型网关')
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
        index = Path("agent/apps/mobile-web/public/index.html")
        prior = dest / index
        if args.local or (prior.is_file() and "<html data-mio-local " in prior.read_text()):
            page = stage / index
            page.write_text(page.read_text().replace("<html ", "<html data-mio-local ", 1))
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
