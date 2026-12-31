"""Private policy replication over an existing authenticated SSH master."""

import asyncio
import hashlib
import json
import sys
from enroll import STATE, save_json

POLICY = STATE / "edge-policy.json"
HOST_SOCKET = STATE / "host-control.sock"
HOST_POLICY = STATE / "host-policy.json"
PEER = STATE / "peer.sock"


def fingerprint(value):
    return hashlib.sha256(value.encode()).hexdigest()


def staged(plan):
    # Only the local broker's scoped credentials, not a user's public API key, are replicated.
    data = json.loads(plan)
    if not isinstance(data.get("clients"), dict) or "private" not in data:
        raise ValueError("invalid policy")
    save_json(POLICY, data)


async def mux(src, args, payload=None):
    p = await asyncio.create_subprocess_exec(
        "/usr/bin/ssh",
        "-S",
        str(src.control),
        "-o",
        "BatchMode=yes",
        "-o",
        "ProxyCommand=/usr/bin/false",
        "-o",
        "StrictHostKeyChecking=yes",
        *args,
        stdin=-1,
        stdout=-1,
        stderr=-3,
    )
    try:
        output, _ = await asyncio.wait_for(p.communicate(payload), 15)
    finally:
        if p.returncode is None:
            p.kill()
            await p.wait()
    if p.returncode:
        raise ConnectionError("SSH 复用请求未完成")
    return output


async def hosted(src, action, data):
    if not src or not src.host_client:
        raise ConnectionError("常驻服务器控制通道尚未连接")
    import aiohttp
    async with src.host_client.post(
        "http://localhost/" + action,
        json=data,
        raise_for_status=False,
        timeout=aiohttp.ClientTimeout(total=15),
    ) as response:
        if response.status == 409:
            raise ValueError("常驻服务器尚未同步此设备，请稍后重试")
        if response.status >= 400:
            raise RuntimeError(f"常驻服务器返回 HTTP {response.status}")
        return await response.json()


async def push(src, policy):
    await mux(
        src,
        [
            src.cfg["host"],
            'exec "$HOME/.local/share/dual-next/.venv/bin/python" -B "$HOME/.local/share/dual-next/gateway/share_policy.py" set',
        ],
        json.dumps(policy).encode(),
    )


async def bridge(src):
    host = src.cfg["host"]
    await mux(
        src,
        [
            host,
            'exec "$HOME/.local/share/dual-next/.venv/bin/python" -B "$HOME/.local/share/dual-next/gateway/share_policy.py" prepare',
        ],
    )
    remote = src.cfg["home"] + "/.local/state/dual-next/peer.sock:127.0.0.1:19426"
    await mux(src, ["-O", "forward", "-R", remote, host])


if __name__ == "__main__":
    if sys.argv[1] == "set":
        staged(sys.stdin.buffer.read())
    elif sys.argv[1] == "prepare" and PEER.is_socket():
        PEER.unlink()
