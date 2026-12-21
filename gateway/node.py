"""Run the pinned codex-lb on a per-user private socket, never on an open TCP port."""

from pathlib import Path
import os
import sys
import fcntl
import shutil, subprocess, re
import secrets

STATE = Path(os.environ.get("DUAL_STATE", Path.home() / ".local/state/dual-next"))
SOCKET = STATE / "node.sock"


def native_bin():
    override = os.environ.get("DUAL_NATIVE_BIN")
    if override:
        return override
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
        CODEX_LB_DASHBOARD_AUTH_MODE="disabled",  # gated by the private socket and owner UI
        CODEX_LB_REQUEST_LOG_RETENTION_DAYS="30",
    )
    from app.cli import _run_server
    from app.main import app
    from catalog import CatalogEncoding
    import continuity

    continuity.install()
    app.add_middleware(CatalogEncoding)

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
