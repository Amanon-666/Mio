"""One explicitly opened Studio view, scoped to a live SSH master."""

import asyncio
import re
import shlex
import tempfile
from contextlib import suppress
from links import endpoint, ssh_args
from share_policy import mux

# Never unlink a busy listener or alter an existing directory's permissions.
PREPARE = """import errno, os, pwd, socket, stat, sys
from pathlib import Path
if sys.platform != 'linux':
    sys.exit(1)
folder = Path.home() / '.local/state/dual-next/studio'
folder.mkdir(mode=0o700, exist_ok=True)
info = folder.lstat()
if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
    print('permissions')
    sys.exit()
path = folder / 'view.sock'
if os.path.lexists(path):
    info = path.lstat()
    if stat.S_ISSOCK(info.st_mode) and info.st_uid == os.getuid():
        with socket.socket(socket.AF_UNIX) as probe:
            probe.settimeout(1)
            if probe.connect_ex(str(path)) == errno.ECONNREFUSED and path.lstat().st_ino == info.st_ino:
                path.unlink()
    if os.path.lexists(path):
        print('busy')
        sys.exit()
print(pwd.getpwuid(os.getuid()).pw_name, path)
"""


async def view_host(src):
    alias = src.cfg["host"]
    route = src.last_connect or ""
    if not route.startswith("@private|") and not re.fullmatch(r"(?:[0-9]{1,3}\.){3}[0-9]{1,3}", route):
        return alias
    host, port, family = endpoint(route.removeprefix("@private|"))
    if port or family == "ipv6":
        return alias
    # The portable launcher accepts user@host, not ports. Even a plain
    # address may inherit a custom Port from the SSH alias.
    proc = await asyncio.create_subprocess_exec(
        *ssh_args(src.cfg, route), "-G", alias, stdin=-3, stdout=-1, stderr=-3
    )
    config = (await proc.communicate())[0]
    return host if not proc.returncode and b"port 22" in config.splitlines() else alias


class StudioView:
    def __init__(self):
        self.source = None
        self.clients = set()

    def status(self):
        if self.source:
            return {"id": self.source.id, "target": self.target}
        return None

    async def connection(self, reader, writer):
        # Cancelling an SSH listener alone would leave existing tabs connected.
        async def pipe(src, dest):
            while data := await src.read(65536):
                dest.write(data)
                await dest.drain()
            dest.write_eof()

        task = asyncio.current_task()
        self.clients.add(task)
        remote = None
        try:
            if self.source:
                upstream, remote = await asyncio.open_connection("127.0.0.1", 19421)
                async with asyncio.TaskGroup() as group:
                    group.create_task(pipe(reader, remote))
                    group.create_task(pipe(upstream, writer))
        except* OSError:
            pass  # Either end of the private byte stream disconnected.
        finally:
            writer.close()
            if remote:
                remote.close()
            self.clients.discard(task)

    def disconnected(self, src):
        if self.source is src and src is not None:
            self.source = None
            self.server.close()
            for task in self.clients:
                task.cancel()
            self.directory.cleanup()

    async def close(self):
        src = self.source
        if src is None:
            return
        self.disconnected(src)
        try:
            await mux(src, ["-O", "cancel", "-R", self.spec, src.cfg["host"]])
        except OSError as e:
            raise ValueError("已切断工作台访问。SSH 监听未能清理，请在工作站重连后再开启。") from e

    async def open(self, src):
        if self.source:
            raise ValueError("请先关闭已开启的工作台入口")
        host, master = src.cfg["host"], src.proc
        try:
            target = await view_host(src)
            check = (await mux(src, [host, "exec python3 -I -c " + shlex.quote(PREPARE)])).decode().strip()
            if check == "busy":
                raise ValueError("工作站的连接入口已被占用，未覆盖")
            if check == "permissions":
                raise ValueError("工作站的工作台目录须归当前账号所有且仅本人可访问")
            if not re.fullmatch(r"[\w.-]+ /[a-zA-Z0-9_./-]+/view\.sock", check):
                raise ValueError("无法核实工作站的私有目录")
            user, path = check.split()
            if not src.online or src.proc is not master:
                raise ValueError("SSH 连接已变化，请重新开启")
            # A unique private socket fails closed even if SSH cancel is interrupted.
            directory = tempfile.TemporaryDirectory(dir="/tmp", prefix="mio-view-")
            local = directory.name + "/v"
            spec = path + ":" + local
            try:
                server = await asyncio.start_unix_server(self.connection, local, start_serving=False)
                try:
                    await mux(src, ["-O", "forward", "-R", spec, host])
                    await server.start_serving()
                    if not src.online or src.proc is not master:
                        raise ValueError("SSH 连接已变化，请重新开启")
                except BaseException:
                    server.close()
                    raise
            except BaseException:
                directory.cleanup()
                raise
            self.server, self.directory, self.spec = server, directory, spec
            self.source = src
            self.target = f"{user}@{target}:{path}"
        except OSError as e:
            raise ValueError("未能开启临时连接，请确认 SSH 允许远程套接字转发") from e
