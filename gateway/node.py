"""Run the pinned codex-lb on a per-user private socket, never on an open TCP port."""

from pathlib import Path
import os
import sys
import fcntl
import shutil, subprocess, re
import secrets

STATE = Path(os.environ.get("DUAL_STATE", Path.home() / ".local/state/dual-next"))
SOCKET = STATE / "node.sock"
GUARD_PREFIX = "/_mio/shared"
GUARD_HEADER = "X-Mio-Shared-Guard"


class SharedGuard:
    """Let paired clients check the broker's auth setting on the broker itself."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        path = scope.get("path", "")
        if path == "/health":
            async def advertise(event):
                if event["type"] == "http.response.start":
                    from starlette.datastructures import MutableHeaders
                    MutableHeaders(scope=event)[GUARD_HEADER] = "1"
                await send(event)
            return await self.app(scope, receive, advertise)
        if path.startswith(GUARD_PREFIX + "/"):
            from app.core.config.settings_cache import get_settings_cache
            from starlette.responses import JSONResponse

            target = path[len(GUARD_PREFIX):]
            if not target.startswith(("/v1/", "/backend-api/codex/")):
                return await JSONResponse({"error": "Unknown API route"}, status_code=404)(scope, receive, send)
            # The broker still validates this device's scoped key. Don't turn
            # the private UDS into a local-guest path if API auth is switched off.
            if not (await get_settings_cache().get()).api_key_auth_enabled:
                unavailable = JSONResponse(
                    {"error": {"code": "unavailable", "message": "API access is disabled"}}, status_code=503,
                )
                return await unavailable(scope, receive, send)
            scope = dict(scope, path=target,
                         raw_path=scope["raw_path"][len(GUARD_PREFIX):])
        return await self.app(scope, receive, send)


def native_bin():
    override = os.environ.get("DUAL_NATIVE_BIN")
    if override:
        return shutil.which(override) or override
    installed = Path(__file__).resolve().parents[1] / "bin/local-codex"
    if installed.is_file() and os.access(installed, os.X_OK):
        return str(installed.resolve())
    paths = (
        "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
        "/usr/lib/chatgpt/resources/codex",
    )
    return (
        next((p for p in paths if os.access(p, os.X_OK)), None)
        or shutil.which("codex")
        or str(Path.home() / ".local/bin/codex")
    )


def start():
    os.umask(0o077)
    STATE.mkdir(parents=True, exist_ok=True, mode=0o700)
    if STATE.stat().st_mode & 0o077 or STATE.stat().st_uid != os.getuid():
        sys.exit(f"Private Dual directory required: {STATE}")
    lock = (STATE / "node.pid").open("a+")
    fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    lock.truncate(0)
    lock.write(str(os.getpid()))
    lock.flush()
    SOCKET.unlink(missing_ok=True)
    os.chdir(STATE)
    cli = native_bin()
    version = subprocess.check_output([cli, "--version"], text=True).strip()
    os.environ.update(
        CODEX_LB_MODEL_REGISTRY_CLIENT_VERSION=re.search(r"\d+\.\d+\.\d+", version).group(),
        CODEX_LB_DATA_DIR=str(STATE / "lb"),
        CODEX_LB_DASHBOARD_BOOTSTRAP_TOKEN=secrets.token_urlsafe(32),
        CODEX_LB_TELEMETRY_ENABLED="false",
        CODEX_LB_CONVERSATION_ARCHIVE_ENABLED="false",
        CODEX_LB_USAGE_REFRESH_INTERVAL_SECONDS="300",
        CODEX_LB_OAUTH_CALLBACK_HOST="127.0.0.1",
        CODEX_LB_RELEASE_CHECK_ENABLED="false",
        # The broker's 120 s application-idle timer ignores WS ping/pong.
        # Leave room for reading/tool use between turns. This is not a retry.
        CODEX_LB_PROXY_DOWNSTREAM_WEBSOCKET_IDLE_TIMEOUT_SECONDS="600",
        CODEX_LB_DASHBOARD_AUTH_MODE="disabled",  # gated by the private socket and owner UI
        CODEX_LB_REQUEST_LOG_RETENTION_DAYS="30",
    )
    from app.cli import _run_server
    from app.main import app
    from catalog import CatalogEncoding
    import continuity

    continuity.install()
    app.add_middleware(CatalogEncoding)
    app.add_middleware(SharedGuard)

    _run_server(
        "app.main:app",
        uds=str(SOCKET),
        proxy_headers=False,
        access_log=False,
        timeout_keep_alive=7200,
        ws_max_size=134217728,
        log_level="warning",
    )


if __name__ == "__main__":
    start()
