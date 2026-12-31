"""User-owned SSH connections. Only a matching OpenSSH host key can activate a node."""

import asyncio
import json
import re
import shlex
import shutil
import sys
import tempfile
from contextlib import suppress
from ipaddress import ip_address
from pathlib import Path
from urllib.parse import urlsplit

import aiohttp
from enroll import KEY, SOCKET, STATE, backend, issue_key
from node import GUARD_HEADER
from share_policy import mux
from transport import ORIGIN, TIMEOUT

ROOT = Path(__file__).resolve().parent.parent
REGISTRY = STATE / "sources.json"
STUDIO = "http://127.0.0.1:19421/"
IDENT = re.compile(r"^[a-z][a-z0-9-]{0,31}$")
SSH_ID = re.compile(r"^[a-zA-Z0-9_][a-zA-Z0-9._-]*$")


def hosts():
    f = Path.home() / ".ssh/config"
    names = []
    if f.exists():
        for line in f.read_text().splitlines():
            parts = line.partition("#")[0].strip().replace("=", " ", 1).split()
            if parts and parts[0].lower() == "host":
                names.extend(n for n in parts[1:] if SSH_ID.fullmatch(n))
    return list(dict.fromkeys(names))


def origin(url):
    parsed = urlsplit(url)
    if (
        parsed.scheme != "https"
        or parsed.username is not None
        or not parsed.hostname
        or parsed.path not in ("", "/", "/v1", "/v1/")
        or parsed.query
        or parsed.fragment
    ):
        raise ValueError("请填写 HTTPS 网关域名，可带 /v1")
    if parsed.port is not None and not 0 < parsed.port < 65536:
        raise ValueError("无效的 HTTPS 端口")
    return "https://" + parsed.netloc


LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")


def endpoint(value):
    """Normalize a DNS/IP host with an optional SSH port. IPv6 ports need brackets."""
    text = value.strip().lower()
    port = None
    if text.startswith("["):
        match = re.fullmatch(r"\[([a-f0-9:.]+)\](?::([0-9]{1,5}))?", text)
        if not match or ":" not in match[1]:
            raise ValueError("带端口的 IPv6 请填写 [地址]:端口")
        host, port = match.groups()
    elif text.count(":") == 1:
        host, port = text.split(":")
    else:
        host = text
    if port is not None:
        if not re.fullmatch("[0-9]{1,5}", port) or not 1 <= int(port) <= 65535:
            raise ValueError("SSH 端口应为 1 至 65535 的整数")
        port = int(port)
    host = host.removesuffix(".")
    if not host or len(host) > 253 or "%" in host:
        raise ValueError("请输入 IP 地址或域名，可带 SSH 端口")
    if ":" in host or re.fullmatch(r"[0-9.]+", host):
        try:
            ip = ip_address(host)
        except ValueError:
            raise ValueError("IP 地址格式不正确，IPv6 带端口时请使用方括号") from None
        if ip.is_loopback or ip.is_unspecified or ip.is_multicast or ip.is_reserved:
            raise ValueError("请输入远程主机地址")
        return str(ip), port, "ipv6" if ip.version == 6 else "lan"
    if not all(LABEL.fullmatch(label) for label in host.split(".")):
        raise ValueError("请输入主机名，不含协议、用户名或路径")
    if host == "localhost" or host.endswith(".localhost"):
        raise ValueError("请输入远程主机地址")
    return host, port, "dns"


def route_parts(key):
    # Old targets are plain hostnames and IPs. Delimiters cannot appear in a
    # validated host, SSH alias or port. Never store arbitrary proxy commands.
    if key.startswith("@jump|"):
        _, alias, value = key.split("|", 2)
        if not SSH_ID.fullmatch(alias):
            raise ValueError("跳板机别名无效")
        return "jump", alias, value
    if key.startswith(("@private|", "@cloudflare|")):
        tag, value = key.split("|", 1)
        return tag[1:], "", value
    return "direct", "", key


def cloudflare_client(config, hostname):
    if "." not in hostname or endpoint(hostname)[2] != "dns":
        raise ValueError("请填写已由 Cloudflare Access 保护的 SSH 专用域名")
    # The published model service and the SSH origin must be separate.
    sources = json.loads(REGISTRY.read_text())["sources"] if REGISTRY.exists() else []
    if any(urlsplit(row.get("url", "")).hostname == hostname for row in [config, *sources]):
        raise ValueError("模型 API 域名不能作为 SSH 线路，请使用独立的 Access 域名")
    binary = shutil.which("cloudflared") or shutil.which(
        "cloudflared", path="/opt/homebrew/bin:/usr/local/bin"
    )
    if not binary:
        raise ValueError("本机未安装 cloudflared")
    return binary


async def check_access(config, key):
    if not key.startswith("@cloudflare|"):
        return
    hostname, port, _ = endpoint(route_parts(key)[2])
    if port:
        raise ValueError("Cloudflare SSH 只需填写专用域名")
    # cloudflared access ssh can open a login browser. Don't start it during
    # background reconnects unless the official client already has a session.
    binary = cloudflare_client(config, hostname)
    proc = await asyncio.create_subprocess_exec(
        binary,
        "access",
        "token",
        "--app",
        "https://" + hostname,
        stdin=-3,
        stdout=-1,
        stderr=-3,
    )
    try:
        async with asyncio.timeout(7):
            has_session = bool((await proc.communicate())[0].strip()) and proc.returncode == 0
    except TimeoutError:
        raise ValueError("Cloudflare Access 授权检查超时") from None
    finally:
        await terminate(proc)
    if not has_session:
        raise ValueError(
            "请确认 SSH 域名已受 Access 保护，并在本机运行 cloudflared access login https://"
            + hostname
        )


PAIR = ("@mesh", "@relay")
# Paired relay setup can take over a minute. LAN probes still race in parallel.
PAIR_TIMEOUT = 85
SSH_BASE = [
    "/usr/bin/ssh",
    "-T",
    "-o",
    "BatchMode=yes",
    "-o",
    "ExitOnForwardFailure=yes",
    "-o",
    "StrictHostKeyChecking=yes",
    "-o",
    "UpdateHostKeys=no",
    "-o",
    "ForwardAgent=no",
    "-o",
    "ForwardX11=no",
    "-o",
    "RemoteCommand=none",
    "-o",
    "PermitLocalCommand=no",
]


def ssh_args(config, candidate=None):
    alias = config["host"]
    if not SSH_ID.fullmatch(alias):
        raise ValueError("无效的 SSH 主机别名")
    mesh = candidate in PAIR
    proxied = candidate and candidate.startswith(("@jump|", "@cloudflare|"))
    timeout = str(PAIR_TIMEOUT) if mesh else "12" if proxied else "5"
    opts = [
        *SSH_BASE,
        "-o",
        "ConnectTimeout=" + timeout,
        "-o",
        "ServerAliveInterval=7",
        "-o",
        "ServerAliveCountMax=3",
    ]
    if config.get("hostKeyAlias"):
        opts += ["-o", "HostKeyAlias=" + config["hostKeyAlias"]]
    if mesh:
        command = shlex.quote(str(ROOT / "mesh/proxy"))
        command += " --relay" if candidate == "@relay" else " --direct"
        opts += ["-o", "ProxyCommand=" + command]
    elif candidate and candidate != "@alias":
        kind, jump, target = route_parts(candidate)
        host, port, _ = endpoint(target)
        opts += ["-o", "HostName=" + host]
        if port:
            opts += ["-p", str(port)]
        if kind == "jump":
            if jump.lower() == alias.lower() or jump not in hosts():
                raise ValueError("请从本机 SSH 配置中选择其他跳板机")
            # ProxyJump does not pass the final host's BatchMode or host-key
            # settings to the jump process. Run its ssh -W equivalent explicitly.
            cmd = [
                *SSH_BASE,
                "-o",
                "ConnectTimeout=6",
                "-o",
                "ProxyCommand=none",
                "-o",
                "ClearAllForwardings=yes",
                "-o",
                "ControlMaster=no",
                "-S",
                "none",
                "-W",
                "[%h]:%p",
                jump,
            ]
            opts += ["-o", "ProxyCommand=" + shlex.join(cmd)]
        elif kind == "cloudflare":
            if port:
                raise ValueError("Cloudflare SSH 只需填写专用域名")
            cmd = [cloudflare_client(config, host), "access", "ssh", "--hostname", host]
            opts += ["-o", "ProxyCommand=" + shlex.join(cmd)]
        else:
            opts += ["-o", "ProxyCommand=none"]
    return opts


async def studio_registry():
    pid = None
    try:
        async with aiohttp.ClientSession(
            timeout=aiohttp.ClientTimeout(total=1)
        ) as client:
            async with client.get(STUDIO + "health", allow_redirects=False) as r:
                if r.status != 200 or not r.headers.get("X-Dual-Pid"):
                    return None, None
                pid = r.headers["X-Dual-Pid"]
            async with client.get(
                STUDIO + "api/hosts", headers={"Sec-Fetch-Site": "same-origin"}, allow_redirects=False
            ) as r:
                r.raise_for_status()
                return pid, await r.json()
    except (aiohttp.ClientError, asyncio.TimeoutError, ValueError):
        return pid, None


async def terminate(proc):
    if proc is None or proc.returncode is not None:
        return
    with suppress(ProcessLookupError):
        proc.terminate()
    try:
        await asyncio.wait_for(proc.wait(), 5)
    except TimeoutError:
        with suppress(ProcessLookupError):
            proc.kill()
        await proc.wait()


class Source:
    def __init__(self, cfg):
        self.cfg = cfg
        self.id = cfg["id"]
        if not IDENT.fullmatch(self.id):
            raise ValueError("节点标识无效")
        self.local = bool(cfg.get("local"))
        self.socket = SOCKET if self.local else STATE / ("s-" + self.id + ".sock")
        self.control = STATE / ("ssh-" + self.id + ".ctl")
        self.keyfile = KEY if self.local else STATE / ("source-" + self.id + ".key")
        self.url = origin(cfg["url"]) if cfg.get("url") else None
        self.online = self.local
        self.host_socket = STATE / ("host-" + self.id + ".sock")
        self.host_client = (aiohttp.ClientSession(
            connector=aiohttp.UnixConnector(path=str(self.host_socket)),
            timeout=aiohttp.ClientTimeout(total=19), cookie_jar=aiohttp.DummyCookieJar(),
            raise_for_status=True,
        ) if cfg.get("standalone") else None)
        self.proc = None
        self.link = None
        self.retry_wake = asyncio.Event()
        self.agent = None
        self.relay_port = self.gateway_port = None
        self.error = ""
        self.last_connect = None
        self.shared_guard = False
        self.client = aiohttp.ClientSession(
            connector=aiohttp.UnixConnector(path=str(self.socket), limit=80, keepalive_timeout=60),
            trust_env=False,
            auto_decompress=False,
            timeout=TIMEOUT,
            cookie_jar=aiohttp.DummyCookieJar(),
        )
        self.public = (
            aiohttp.ClientSession(
                connector=aiohttp.TCPConnector(keepalive_timeout=60),
                trust_env=False,
                auto_decompress=False,
                timeout=TIMEOUT,
                cookie_jar=aiohttp.DummyCookieJar(),
            )
            if self.url
            else None
        )
        self.quota = None
        self.catalog = None
        self.seen_models = frozenset()
        self.last_accounts = []
        self.cache = None
        self.admin = None
        self.admin_port = None
        self.on_connect = None
        self.on_disconnect = None
        self.policy_task = None
        self.status_lock = asyncio.Lock()
        self.status_probe = None

    def invalidate_probe(self):
        if self.status_probe:
            self.status_probe.cancel()
            self.status_probe = None
        # An outstanding read belongs to the previous connection or account set.
        self.quota_lock = asyncio.Lock()
        self.cache = self.quota = self.catalog = None

    @property
    def via(self):
        if self.online:
            if self.local:
                return "本机"
            tag = (self.last_connect or "").partition("|")[0]
            return {
                "@mesh": "配对私网",  # ICE may also finish over the paired relay.
                "@relay": "加密中继",
                "@jump": "SSH 跳板",
                "@private": "虚拟私网",
                "@cloudflare": "Cloudflare Access",
            }.get(tag, "SSH")
        return "公网" if self.url and self.keyfile.exists() else "离线"

    def address(self):
        if self.online:
            return self.client, ORIGIN
        if self.url and self.keyfile.exists():
            return self.public, self.url
        raise ConnectionError("未连接")

    def token(self):
        if not self.keyfile.exists():
            raise ConnectionError("尚未分配 API 权限")
        return self.keyfile.read_text().strip()

    def start(self):
        if self.cfg.get("host"):
            self.link = asyncio.create_task(self.watch_ssh())

    def reconnect(self):
        if not self.link or self.link.done():
            self.start()
        elif not self.online:
            self.retry_wake.set()
        elif self.cfg.get("agent") and (not self.agent or self.agent.done()):
            self.agent = asyncio.create_task(self.run_studio())

    async def stop(self):
        self.invalidate_probe()
        self.on_disconnect = None
        if self.link:
            self.link.cancel()
            with suppress(asyncio.CancelledError):
                await self.link
            self.link = None
        if self.admin:
            await self.admin.cleanup()
        await self.client.close()
        if self.host_client:
            await self.host_client.close()
            self.host_socket.unlink(missing_ok=True)
        if self.public:
            await self.public.close()
        if self.cfg.get("host"):
            self.socket.unlink(missing_ok=True)

    async def watch_ssh(self):
        backoff = 1
        while True:
            self.retry_wake.clear()
            try:
                await self.connect()
            except (
                OSError,
                aiohttp.ClientError,
                RuntimeError,
                ValueError,
            ) as e:
                self.error = "SSH 未连接，请核对主机和 Dual 节点服务"
                print("ssh:", self.id, type(e).__name__, file=sys.stderr, flush=True)
            finally:
                had_link = self.online
                self.online = False
                self.relay_port = self.gateway_port = None
                if self.policy_task:
                    self.policy_task.cancel()
                if had_link:
                    self.invalidate_probe()
                    if self.on_disconnect:
                        self.on_disconnect(self)
                if self.agent:
                    self.agent.cancel()
                    with suppress(asyncio.CancelledError):
                        await self.agent
                    self.agent = None
                await terminate(self.proc)
                self.proc = None
                self.socket.unlink(missing_ok=True)
                self.control.unlink(missing_ok=True)
            if had_link:
                # A live master dropped. Try every path again without a backoff first.
                backoff = 1
                continue
            with suppress(asyncio.TimeoutError):
                await asyncio.wait_for(self.retry_wake.wait(), backoff)
            backoff = min(backoff * 2, 8)

    async def dial(self, addr, directory, delay):
        if delay:
            await asyncio.sleep(delay)
        host = self.cfg["host"]
        await check_access(self.cfg, addr)
        opts = ssh_args(self.cfg, addr)
        home = self.cfg.get("home")
        if not home:
            check = await asyncio.create_subprocess_exec(
                *opts,
                "-S",
                "none",
                host,
                'test -S "$HOME/.local/state/dual-next/node.sock" && printf "%s" "$HOME"',
                stdin=-3,
                stdout=-1,
                stderr=-3,
            )
            try:
                home = (await asyncio.wait_for(check.communicate(), 10))[0].decode()
            finally:
                await terminate(check)
            if check.returncode:
                raise ConnectionError()
        if not re.fullmatch(r"/[a-zA-Z0-9_./-]+", home) or ".." in home:
            raise ValueError("远端主目录不受支持")
        # Each candidate gets its own temporary control and model sockets. Even
        # a slow authenticated endpoint must not hold up a working alternative.
        control = directory / "c"
        sock = directory / "s"
        directory.mkdir(mode=0o700)
        extra = []
        if self.host_client:
            extra = ["-L", str(directory / "h") + ":" + home + "/.local/state/dual-next/host-control.sock"]
        proc = await asyncio.create_subprocess_exec(
            *opts,
            "-M",
            "-S",
            str(control),
            "-o",
            "ControlPersist=no",
            "-L",
            str(sock) + ":" + home + "/.local/state/dual-next/node.sock",
            *extra,
            "-N",
            host,
            stdin=-3,
            stdout=-3,
            stderr=-3,
        )
        try:
            async with asyncio.timeout(PAIR_TIMEOUT + 14 if addr in PAIR else 14):
                while not (control.is_socket() and sock.is_socket()):
                    if proc.returncode is not None:
                        raise ConnectionError()
                    await asyncio.sleep(0.05)
                async with (
                    backend(sock) as probe,
                    probe.get(ORIGIN + "/health", allow_redirects=False) as response,
                ):
                    if response.status != 200:
                        raise ConnectionError()
                    guarded = response.headers.get(GUARD_HEADER) == "1"
            return proc, control, sock, guarded
        except BaseException:
            await terminate(proc)
            raise

    def targets(self):
        paths = list(dict.fromkeys(self.cfg.get("targets") or ["@alias"]))
        preferred = self.cfg.get("preferredTarget")
        if "@mesh" in paths:
            if "@relay" not in paths:
                paths.append("@relay")
            if preferred == "@relay":
                paths.remove("@mesh")
        if preferred in paths:
            paths.remove(preferred)
            paths.insert(0, preferred)
        return paths

    async def race(self):
        # Only the selected master may issue an owner key, start Studio or sync policy.
        # Renaming both Unix listeners preserves existing ssh -S and model clients.
        with tempfile.TemporaryDirectory(prefix=".r-", dir=STATE) as scratch:
            attempts = {}
            wake = None
            try:
                pending = set()
                while True:
                    paths = self.targets()
                    for task in pending:
                        if attempts[task] not in paths:
                            task.cancel()
                    running = {attempts[t] for t in pending}
                    for index, addr in enumerate(paths):
                        # Recheck LAN while pairing, but run each paired mode only once per race.
                        if addr in running or (addr in PAIR and addr in attempts.values()):
                            continue
                        fallback = addr == "@relay" and "@mesh" in paths
                        if fallback:
                            index = paths.index("@mesh")
                        delay = min(index * 0.25, 0.75) + (3.5 if fallback else 0)
                        if index and paths[0] == self.cfg.get("preferredTarget"):
                            delay += 1.0
                        directory = Path(scratch) / str(len(attempts))
                        task = asyncio.create_task(self.dial(addr, directory, delay))
                        attempts[task] = addr
                        pending.add(task)
                    self.retry_wake.clear()
                    wake = asyncio.create_task(self.retry_wake.wait())
                    while pending:
                        # Revisit direct addresses while a long relay handshake runs.
                        running = {attempts[t] for t in pending}
                        retry = set(paths).difference(running, PAIR)
                        timeout = 5 if retry and not running.isdisjoint(PAIR) else None
                        done, _ = await asyncio.wait(
                            pending | {wake}, timeout=timeout, return_when=asyncio.FIRST_COMPLETED
                        )
                        for task in done - {wake}:
                            pending.remove(task)
                            if task.cancelled():
                                continue
                            try:
                                proc, control, sock, guarded = task.result()
                            except (OSError, aiohttp.ClientError, RuntimeError, ValueError):
                                continue
                            addr = attempts[task]
                            if addr not in self.targets() or proc.returncode is not None:
                                await terminate(proc)
                                continue
                            self.proc = proc
                            self.shared_guard = guarded
                            if self.host_client:
                                (sock.parent / "h").replace(self.host_socket)
                            sock.replace(self.socket)
                            control.replace(self.control)
                            return addr
                        if not done or wake in done:
                            wake.cancel()
                            break
                    else:
                        raise ConnectionError("SSH 线路暂不可用")
            finally:
                if wake:
                    wake.cancel()
                for task in attempts:
                    task.cancel()
                results = await asyncio.gather(*attempts, return_exceptions=True)
                await asyncio.gather(
                    *(
                        terminate(value[0])
                        for value in results
                        if isinstance(value, tuple) and value[0] is not self.proc
                    )
                )

    async def connect(self):
        addr = await self.race()
        async with asyncio.timeout(14):
            await issue_key(self.client, "Dual · " + self.cfg.get("device", "Mac"), self.keyfile)
        self.invalidate_probe()
        self.online = True
        self.last_connect = addr
        self.error = ""
        if self.cfg.get("agent"):
            self.agent = asyncio.create_task(self.run_studio())
        if self.on_connect:
            self.on_connect(self)
        await self.proc.wait()
        self.error = "SSH 已断开"

    async def wait_for_studio(self, previous_pid):
        # A clean exit on a new relay can be a lost lease. A deliberate
        # dismissal must stay dismissed, even across a gateway restart.
        seen = None
        while self.online:
            pid, registry = await studio_registry()
            if registry is not None:
                if self.id in registry["dismissedHosts"]:
                    return
                if not previous_pid:
                    return pid
                host = next((h for h in registry["hosts"] if h["hostId"] == self.id), None)
                if not host or not host["online"]:
                    return pid if pid != previous_pid else None
                # The last heartbeat can still look online for 30 seconds.
                # A new heartbeat means another agent owns this host.
                if seen and host["lastSeenAt"] != seen:
                    return
                seen = host["lastSeenAt"]
            await asyncio.sleep(5)

    async def run_studio(self):
        # A broken wireless link can leave the old remote sshd holding its
        # listeners. Ask sshd for new loopback ports on this connection.
        host = self.cfg["host"]
        while self.online and self.gateway_port is None:
            try:
                allocated = await mux(
                    self,
                    [
                        "-O",
                        "forward",
                        "-R",
                        "127.0.0.1:0:127.0.0.1:19422",
                        "-R",
                        "127.0.0.1:0:127.0.0.1:19428",
                        host,
                    ],
                )
                self.relay_port, self.gateway_port = map(int, allocated.split())
            except (OSError, ValueError) as exc:
                print("studio forward:", self.id, type(exc).__name__, file=sys.stderr, flush=True)
                await asyncio.sleep(4)
                continue
        if not self.online:
            return
        command = (
            f"exec env DUAL_RELAY_PORT={self.relay_port} DUAL_GATEWAY_PORT={self.gateway_port} "
            '"$HOME/.local/share/dual-next/start-agent" ' + shlex.join([self.id, self.cfg["name"]])
        )
        previous_pid = None
        while self.online:
            pid = await self.wait_for_studio(previous_pid)
            if not pid:
                return
            p = await asyncio.create_subprocess_exec(
                "/usr/bin/ssh",
                "-T",
                "-S",
                str(self.control),
                "-o",
                "BatchMode=yes",
                "-o",
                "ProxyCommand=/usr/bin/false",
                host,
                command,
                stdin=-3,
                stdout=-3,
                stderr=-3,
            )
            try:
                returncode = await p.wait()
            finally:
                await terminate(p)
            previous_pid = None if returncode else pid
            if returncode:
                print("studio agent:", self.id, returncode, file=sys.stderr, flush=True)
            await asyncio.sleep(5)
