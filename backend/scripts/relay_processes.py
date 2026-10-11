"""Process checks shared by the two recorded-feed relays
(government_feed_relay.py and live_test_relay.py).

A relay writes down the PIDs it starts so a later `stop` can end them. A PID
alone is not an identity: once that process exits, the OS is free to hand the
same number to an unrelated program -- another checkout's relay on this
machine included. So nothing here signals a PID before confirming, from its
command line, that it is still the process this relay started.

This also replaces the POSIX "signal 0" liveness probe. On Windows os.kill()
maps every signal except the two console events to TerminateProcess, so
os.kill(pid, 0) does not ask whether a process exists: it ends it.
"""

import contextlib
import os
import signal
import subprocess
import sys
import time

import httpx


def _normalise(text: str) -> str:
    return text.replace("\\", "/").lower()


def command_lines(pids) -> dict[int, str]:
    """pid -> command line, for those of `pids` that are running right now.
    Raises OSError/SubprocessError if the process table cannot be read."""
    wanted = sorted({int(pid) for pid in pids})
    if not wanted:
        return {}
    if os.name == "nt":
        where = " OR ".join(f"ProcessId={pid}" for pid in wanted)
        script = (
            f'Get-CimInstance Win32_Process -Filter "{where}" | '
            'ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }'
        )
        args = ["powershell", "-NoProfile", "-NonInteractive", "-Command", script]
    else:
        args = ["ps", "-ww", "-o", "pid=,args=", "-p", ",".join(map(str, wanted))]
    output = subprocess.run(args, capture_output=True, text=True, timeout=30).stdout
    found: dict[int, str] = {}
    for line in output.splitlines():
        pid, _, command_line = line.strip().partition(" ")
        if pid.isdigit() and int(pid) in wanted:
            found[int(pid)] = command_line.strip()
    return found


def still_ours(pids: dict[str, int], marker_for) -> set[str]:
    """Names from a relay's pid file whose process is running *and* is still
    the one that relay started. `marker_for(name)` returns text only that
    process's command line contains: this checkout's generated mediamtx.yml
    path, or the relay URL an ffmpeg publisher was pointed at.

    If the process table cannot be read, nothing is treated as ours -- the
    caller then leaves every PID alone rather than guessing."""
    try:
        lines = command_lines(pids.values())
    except (OSError, subprocess.SubprocessError) as exc:
        print(f"could not read the process table ({exc}); treating no recorded pid as running", file=sys.stderr)
        return set()
    return {
        name for name, pid in pids.items()
        if _normalise(marker_for(name)) in _normalise(lines.get(int(pid), ""))
    }


def terminate(pid: int) -> None:
    """End one process. Only ever call this for a name still_ours() returned."""
    with contextlib.suppress(OSError):
        os.kill(pid, signal.SIGTERM)


def wait_for_mediamtx(proc: subprocess.Popen, api_port: int, ports: str, log_path: str, timeout: float = 10.0) -> None:
    """Block until the mediamtx just started as `proc` answers on its API port.

    Watching `proc` matters as much as the port: if another program already
    holds these ports, this mediamtx exits at once while that program may
    happily answer the API probe. Treating that as "ready" would publish this
    relay's cameras into someone else's server, or serve someone else's
    streams as this relay's own."""
    def exited() -> SystemExit:
        return SystemExit(
            f"mediamtx exited straight away (code {proc.returncode}). Ports {ports} are probably "
            f"in use by another program -- see {log_path}"
        )

    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            raise exited()
        try:
            if httpx.get(f"http://127.0.0.1:{api_port}/v3/paths/list", timeout=1.0).status_code == 200:
                # One more look: a failed bind can take a moment to end the process.
                time.sleep(0.5)
                if proc.poll() is not None:
                    raise exited()
                return
        except httpx.HTTPError:
            pass
        time.sleep(0.3)
    raise SystemExit("mediamtx did not become ready")
