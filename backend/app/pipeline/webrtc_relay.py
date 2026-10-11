"""Local MediaMTX relay for low-latency WebRTC/WHEP preview.

The relay prefers a camera's RTSP endpoint and forces TCP; when only HLS is
available it uses that instead. FFmpeg republishes the selected source into
a local MediaMTX RTSP path, and MediaMTX serves real WHEP/WebRTC to the
focused frontend player. Raw source URLs stay inside the backend process.

Mirrors the lifecycle pattern already used twice in this codebase
(analytics.py's worker manifest/orphan-kill/supervisor tick, and
investigate.py's separate ingest manifest+supervisor) -- its own manifest
file, its own tick, deliberately not merged with either. Two kinds of
process share one manifest here: exactly one MediaMTX instance, and up to
`max_concurrent_webrtc_relays` per-camera ffmpeg relays.

One relay serves every viewer of its camera (the focused player and a wall
tile read the same MediaMTX path) and the camera's analytics workers, which
read that path over RTSP, so a camera that is watched and analysed opens the
gateway once. A relay that someone is watching is never evicted for a wall
tile: at the cap the tile is refused and plays HLS. A relay a worker reads is
never evicted at all (see set_worker_streams).

Everything MediaMTX exposes (RTSP ingest, WHEP, its control API) is bound to
127.0.0.1 only. That is enough for this project's current same-machine
dev/demo topology, but it means the WebRTC *media* plane (unlike the
WHEP signaling, which the router proxies and RBAC-gates same as HLS) is not
tunnelled through the backend -- a browser on a different host could never
reach it. See docs/webrtc-relay-testing.md.
"""

import asyncio
import contextlib
import json
import logging
import os
import re
import signal
import subprocess
import threading
import time
from dataclasses import dataclass
from pathlib import Path

import httpx

from app.config import get_settings
from app.log_stream import redact_urls
from app.security import require_stream_url

logger = logging.getLogger("sentinel.webrtc_relay")

_REPO_ROOT = Path(__file__).resolve().parents[3]
# Same directory analytics.py and investigate.py already use and that is
# already gitignored (multi-object-tracking/worker_logs/) -- reused here
# rather than inventing a second runtime directory with its own gitignore
# entry, even though this module has no ML dependency of its own.
_LOG_DIR = _REPO_ROOT / "multi-object-tracking" / "worker_logs"
_MANIFEST_PATH = _LOG_DIR / "webrtc_manifest.json"
_MEDIAMTX_CONFIG_PATH = _LOG_DIR / "mediamtx.yml"

SUPERVISOR_INTERVAL_SECONDS = 15.0
_SHUTDOWN_GRACE_SECONDS = 3.0
# A relay counts as watched from the offer that asked for it until its reader
# shows up in MediaMTX: the start timeout, plus this for the answer and ICE.
_ATTACH_GRACE_SECONDS = 7.0
# ffmpeg's socket timeout for an RTSP source. A source that goes silent ends
# the relay (about 30 s later, measured) instead of leaving a live process
# with no video; with no timeout ffmpeg waits on it for good.
_RTSP_IO_TIMEOUT_MICROSECONDS = 15_000_000
# What ffmpeg says when a copied packet's time is behind the one before it
# (older builds say "Non-monotonous"), and the RTSP muxer's video clock.
_BACKWARDS_DTS = re.compile(rb"Non-monoton(?:ic|ous) DTS[^;]*; previous: (-?\d+), current: (-?\d+)")
_RELAY_TICKS_PER_SECOND = 90_000

# A wall of tiles and the analytics supervisor ask for relays together. Two
# start at a time, so the gateway is not opened by all of them in one instant.
relay_starts = asyncio.Semaphore(2)


class RelayBudgetFull(RuntimeError):
    """Every relay slot is being watched; the caller should play HLS."""


class MediaMtxDown(RuntimeError):
    """No relay was tried, so this says nothing about the RTSP source."""


def _mediamtx_config(settings) -> str:
    return f"""\
logLevel: warn
logDestinations: [file]
logFile: {_LOG_DIR / "mediamtx.log"}

rtsp: yes
rtspAddress: 127.0.0.1:{settings.mediamtx_rtsp_port}
rtspTransports: [tcp]
rtmp: no
hls: no
srt: no
# Enabled by default and auto-generates a self-signed cert (auto.crt/
# auto.key) in the process's cwd the moment mediamtx starts, even though
# nothing here uses it -- unused surface, turned off explicitly.
moq: no

webrtc: yes
webrtcAddress: 127.0.0.1:{settings.mediamtx_webrtc_port}
# Loopback-only ICE candidate: this relay's media plane is not proxied (see
# module docstring), so it is deliberately restricted to the same-machine
# topology rather than advertising every interface IP.
webrtcLocalUDPAddress: 127.0.0.1:8189
webrtcLocalTCPAddress: ""
webrtcIPsFromInterfaces: no
webrtcAdditionalHosts: [127.0.0.1]
webrtcICEServers2: []

api: yes
apiAddress: 127.0.0.1:{settings.mediamtx_api_port}

paths:
  all_others:
"""


@dataclass
class _RelayHandle:
    camera_id: str
    proc: subprocess.Popen
    last_active: float
    # What the relay reads, kept to notice a camera whose source was replaced.
    # Never logged: it may carry the sandbox sign-in pair.
    source_url: str


_mediamtx_proc: subprocess.Popen | None = None
_relays: dict[str, _RelayHandle] = {}
# What the analytics workers read, kept current by routers/analytics.py.
# A camera in `_worker_cameras` has a worker on its relay path: that relay is
# never evicted or reaped, whoever asks. `_direct_worker_streams` counts
# workers holding an RTSP connection of their own; each takes a slot, so
# relays and direct worker streams together stay at the cap.
_worker_cameras: set[str] = set()
_direct_worker_streams = 0
# The cap check reads MediaMTX's API between counting relays and starting one.
_start_lock = asyncio.Lock()


def _save_manifest() -> None:
    _LOG_DIR.mkdir(parents=True, exist_ok=True)
    entries = [{"kind": "relay", "camera_id": cid, "pid": h.proc.pid} for cid, h in _relays.items()]
    if _mediamtx_proc is not None and _mediamtx_proc.poll() is None:
        entries.append({"kind": "mediamtx", "pid": _mediamtx_proc.pid})
    _MANIFEST_PATH.write_text(json.dumps(entries))


def kill_orphans_from_previous_run() -> None:
    """Called once at startup, before this module starts anything of its own.
    Same reasoning as analytics.kill_orphans_from_previous_run: a pid
    recorded in the manifest by a prior backend process cannot be reattached
    to (Popen has no "adopt an existing pid" API), so the only safe move is
    to kill it and let this run start fresh."""
    if not _MANIFEST_PATH.exists():
        return
    try:
        entries = json.loads(_MANIFEST_PATH.read_text())
    except (json.JSONDecodeError, OSError):
        entries = []

    for entry in entries:
        pid = entry.get("pid")
        if not pid:
            continue
        try:
            os.kill(pid, signal.SIGTERM)
        except OSError:
            continue  # already exited, or not ours to signal
        logger.info(
            "Killed orphaned %s pid=%s (camera=%s) from a previous run",
            entry.get("kind"), pid, entry.get("camera_id"),
        )

    with contextlib.suppress(OSError):
        _MANIFEST_PATH.unlink()


async def ensure_mediamtx_running() -> None:
    """Idempotent within one process: safe to call once at lifespan
    startup. Generates the config fresh each time (cheap, and keeps it in
    sync with current settings) but only spawns a process if none is
    already tracked and alive."""
    global _mediamtx_proc
    if _mediamtx_proc is not None and _mediamtx_proc.poll() is None:
        return

    settings = get_settings()
    _LOG_DIR.mkdir(parents=True, exist_ok=True)
    _MEDIAMTX_CONFIG_PATH.write_text(_mediamtx_config(settings))

    log_path = _LOG_DIR / "mediamtx.stdout.log"
    log_file = open(log_path, "ab")  # noqa: SIM115 - lives for the subprocess's lifetime
    _mediamtx_proc = subprocess.Popen(
        [settings.mediamtx_bin, str(_MEDIAMTX_CONFIG_PATH)],
        stdout=log_file,
        stderr=subprocess.STDOUT,
    )
    _save_manifest()

    deadline = time.monotonic() + settings.webrtc_relay_start_timeout_seconds
    api_url = f"http://127.0.0.1:{settings.mediamtx_api_port}/v3/paths/list"
    async with httpx.AsyncClient(timeout=2.0) as client:
        while time.monotonic() < deadline:
            if _mediamtx_proc.poll() is not None:
                raise RuntimeError(
                    f"mediamtx exited immediately (code {_mediamtx_proc.returncode}); see {log_path}"
                )
            try:
                resp = await client.get(api_url)
                if resp.status_code == 200:
                    logger.info("mediamtx running (pid=%s)", _mediamtx_proc.pid)
                    return
            except httpx.HTTPError:
                pass
            await asyncio.sleep(0.2)
    raise RuntimeError(f"mediamtx did not become ready within {settings.webrtc_relay_start_timeout_seconds}s")


def set_worker_streams(cameras: set[str], direct: int) -> None:
    global _worker_cameras, _direct_worker_streams
    _worker_cameras, _direct_worker_streams = set(cameras), direct


def local_rtsp_url(camera_id: str) -> str:
    """Where MediaMTX serves a camera's relay: its ffmpeg publishes here and
    an analytics worker reads here. Loopback only, and no credentials."""
    return f"rtsp://127.0.0.1:{get_settings().mediamtx_rtsp_port}/{camera_id}"


def relay_alive(camera_id: str) -> bool:
    handle = _relays.get(camera_id)
    return handle is not None and handle.proc.poll() is None


def _watch_relay_log(proc: subprocess.Popen, log_path: Path) -> None:
    """Read the relay's ffmpeg log for as long as it runs (its own thread).

    ffmpeg cannot copy a timestamp that goes backwards: it rewrites every
    packet after the jump to one tick past the last, so readers see a clock
    that has stopped and never learn that the source started over (measured:
    15 fps frames 0.011 ms apart). When the source goes back a second or more,
    which is its loop restarting, the relay is stopped instead. Every reader
    then sees a drop; a worker reconnects into a new stream epoch and the
    analytics supervisor starts the relay again. A smaller step back is left
    to ffmpeg and costs at most that much time.

    Only `[fatal]` lines reach the log file, as before: lower levels name the
    input URL, which carries the sign-in pair for a sandbox camera.
    """
    stopped = False
    try:
        with open(log_path, "ab") as log_file:
            for line in proc.stderr:
                if b"[fatal]" in line:
                    log_file.write(redact_urls(line.decode("utf-8", errors="replace")).encode())
                    log_file.flush()
                jump = _BACKWARDS_DTS.search(line)
                if jump and not stopped and int(jump[1]) - int(jump[2]) >= _RELAY_TICKS_PER_SECOND:
                    stopped = True  # ffmpeg repeats the warning until it has exited
                    log_file.write(b"source timestamps went backwards; relay stopped so its readers reconnect\n")
                    log_file.flush()
                    with contextlib.suppress(OSError):
                        proc.terminate()
    finally:
        # If the log file cannot be written, keep emptying the pipe: ffmpeg
        # blocks on a full one and the relay would stop sending video.
        for _line in proc.stderr:
            pass


def _relay_input_args(source_url: str, source_transport: str) -> list[str]:
    """FFmpeg input arguments for one private source endpoint."""
    require_stream_url(source_url)
    if source_transport == "rtsp":
        return ["-rtsp_transport", "tcp", "-timeout", str(_RTSP_IO_TIMEOUT_MICROSECONDS), "-i", source_url]
    if source_transport == "hls":
        return ["-re", "-i", source_url]
    raise ValueError("WebRTC relay source transport must be rtsp or hls")


def _evict(camera_id: str, reason: str) -> None:
    handle = _relays.pop(camera_id, None)
    if handle is None:
        return
    logger.info("Stopping WebRTC relay for camera %s (%s)", camera_id, reason)
    with contextlib.suppress(OSError):
        handle.proc.terminate()
    _save_manifest()


async def _pick_eviction(priority: bool) -> str:
    """The relay to stop for a new camera at the cap: the least recently
    offered one that nobody is watching. With every relay watched, only a
    `priority` caller (the focused player, or a worker) may take the least
    recently offered one; a wall tile is refused and plays HLS. A relay a
    worker reads is never taken, by anyone."""
    settings = get_settings()
    cutoff = time.time() - settings.webrtc_relay_start_timeout_seconds - _ATTACH_GRACE_SECONDS
    free = [cid for cid in _relays if cid not in _worker_cameras]
    async with httpx.AsyncClient(timeout=2.0) as client:
        unwatched = [
            cid for cid in free
            if _relays[cid].last_active < cutoff and not await _has_readers(client, cid)
        ]
    if unwatched or (priority and free):
        return min(unwatched or free, key=lambda cid: _relays[cid].last_active)
    raise RelayBudgetFull("every relay slot is being watched or feeds a worker")


async def ensure_relay_running(
    camera_id: str, source_url: str, source_transport: str, priority: bool = False
) -> None:
    """Ensure one ffmpeg source-to-MediaMTX relay for this camera.

    Deliberately no restart-with-backoff loop here, unlike analytics.py's
    always-on supervisor: a relay only ever exists because a browser is
    actively (right now) negotiating a WHEP session for it, and the frontend
    treats WebRTC as a one-shot attempt that falls back to HLS rather than
    retrying -- so there is no risk of this being hammered in a tight loop
    the way an always-desired analytics worker could be.
    """
    async with _start_lock:
        await _ensure_relay_running(camera_id, source_url, source_transport, priority)


async def _ensure_relay_running(camera_id: str, source_url: str, source_transport: str, priority: bool) -> None:
    # Before ffmpeg starts: with nowhere to publish it would still open the
    # source, which costs seconds and gateway watch time for nothing.
    if _mediamtx_proc is None or _mediamtx_proc.poll() is not None:
        raise MediaMtxDown("mediamtx is not running")
    if relay_alive(camera_id):
        if _relays[camera_id].source_url == source_url:
            _relays[camera_id].last_active = time.time()
            return
        # Government/demo mode or an edit replaced the camera's source: the
        # running relay still reads the old one. Readers reconnect to the new.
        _evict(camera_id, "source changed")
    for dead_id in [cid for cid, h in _relays.items() if h.proc.poll() is not None]:
        _relays.pop(dead_id, None)  # a dead handle holds no slot

    settings = get_settings()
    if len(_relays) + _direct_worker_streams >= settings.max_concurrent_webrtc_relays:
        _evict(await _pick_eviction(priority), "concurrency cap reached for a new camera")

    _LOG_DIR.mkdir(parents=True, exist_ok=True)
    log_path = _LOG_DIR / f"webrtc-relay-{camera_id}.log"
    proc = subprocess.Popen(
        [
            # Warnings go to _watch_relay_log through a pipe, never straight
            # to a file: below fatal ffmpeg names its input URL when the open
            # fails, and a sandbox URL carries the sign-in pair
            # (catalogue.sandbox_rtsp_url). Only its fatal lines are written.
            "ffmpeg", "-nostdin", "-loglevel", "level+warning",
            *_relay_input_args(source_url, source_transport),
            "-c", "copy",
            "-f", "rtsp", "-rtsp_transport", "tcp",
            local_rtsp_url(camera_id),
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
    )
    threading.Thread(target=_watch_relay_log, args=(proc, log_path), daemon=True).start()
    _relays[camera_id] = _RelayHandle(
        camera_id=camera_id, proc=proc, last_active=time.time(), source_url=source_url
    )
    _save_manifest()
    logger.info(
        "Started WebRTC relay for camera %s over %s (pid=%s), log=%s",
        camera_id, source_transport, proc.pid, log_path,
    )


async def wait_path_ready(camera_id: str, timeout: float) -> None:
    """Polls mediamtx's control API until the path has a live publisher
    (the ffmpeg relay has connected), or raises -- so the router can return
    a clear 502 instead of handing the browser a WHEP negotiation that will
    silently sit there forever."""
    settings = get_settings()
    api_url = f"http://127.0.0.1:{settings.mediamtx_api_port}/v3/paths/get/{camera_id}"
    deadline = time.monotonic() + timeout
    async with httpx.AsyncClient(timeout=2.0) as client:
        while time.monotonic() < deadline:
            if camera_id in _relays and _relays[camera_id].proc.poll() is not None:
                raise RuntimeError(f"Relay for camera {camera_id} exited before the stream became ready")
            try:
                resp = await client.get(api_url)
                if resp.status_code == 200 and resp.json().get("ready"):
                    return
            except httpx.HTTPError:
                pass
            await asyncio.sleep(0.2)
    # A relay still running with no stream is hung on its source. Stop it so
    # the next offer starts a fresh one instead of waiting on this one again.
    _evict(camera_id, "not ready in time")
    raise RuntimeError(f"Relay for camera {camera_id} did not become ready within {timeout}s")


def touch(camera_id: str) -> None:
    if camera_id in _relays:
        _relays[camera_id].last_active = time.time()


async def _has_readers(client: httpx.AsyncClient, camera_id: str) -> bool:
    """Whether MediaMTX still has a WebRTC session reading this path.

    `last_active` is only bumped by a WHEP offer, so on its own it measures
    time since a viewer *connected*, not whether one is still watching -- a
    browser holding a single long session would have its relay reaped out
    from under it after the idle timeout. MediaMTX's own reader list is the
    authoritative answer. Any API failure answers False, so an unreachable
    MediaMTX degrades to the original timeout behaviour rather than keeping
    relays alive forever.
    """
    settings = get_settings()
    try:
        resp = await client.get(f"http://127.0.0.1:{settings.mediamtx_api_port}/v3/paths/get/{camera_id}")
        return resp.status_code == 200 and bool(resp.json().get("readers"))
    except (httpx.HTTPError, ValueError):
        return False


async def reap_idle_relays() -> None:
    settings = get_settings()
    now = time.time()
    candidates = [
        cid for cid, h in _relays.items()
        if cid not in _worker_cameras and now - h.last_active > settings.webrtc_relay_idle_timeout_seconds
    ]
    if not candidates:
        return
    async with httpx.AsyncClient(timeout=2.0) as client:
        for camera_id in candidates:
            if await _has_readers(client, camera_id):
                touch(camera_id)
                continue
            _evict(camera_id, "idle")


async def restart_dead_mediamtx() -> None:
    """Start MediaMTX again if the one this process started has exited. Its
    relays lost their publish target, so they go too; players already fell
    back to HLS when their session dropped. Never started (binary missing)
    stays that way."""
    if _mediamtx_proc is None or _mediamtx_proc.poll() is None:
        return
    logger.warning("mediamtx exited (code %s); restarting it", _mediamtx_proc.returncode)
    for camera_id in list(_relays):
        _evict(camera_id, "mediamtx exited")
    await ensure_mediamtx_running()


async def webrtc_supervisor_loop() -> None:
    while True:
        try:
            await restart_dead_mediamtx()
            await reap_idle_relays()
            # A relay that crashed on its own (source stall, ffmpeg error)
            # is still worth dropping promptly rather than waiting for the
            # idle timeout, so the next WHEP attempt starts a fresh one.
            for camera_id in [cid for cid, h in _relays.items() if h.proc.poll() is not None]:
                _relays.pop(camera_id, None)
                _save_manifest()
        except Exception:  # noqa: BLE001 - the loop must survive a bad tick
            logger.exception("WebRTC relay supervisor tick failed")
        await asyncio.sleep(SUPERVISOR_INTERVAL_SECONDS)


async def shutdown_all() -> None:
    """Unlike the ANPR/ingest workers, a relay or mediamtx itself has no
    purpose once nothing is listening -- it exists only to serve an
    in-progress browser preview. Torn down on graceful shutdown rather than
    left running for the next process to reconcile."""
    global _mediamtx_proc
    procs = [h.proc for h in _relays.values()]
    if _mediamtx_proc is not None:
        procs.append(_mediamtx_proc)
    for proc in procs:
        with contextlib.suppress(OSError):
            proc.terminate()
    deadline = time.monotonic() + _SHUTDOWN_GRACE_SECONDS
    for proc in procs:
        remaining = max(0.0, deadline - time.monotonic())
        try:
            proc.wait(timeout=remaining)
        except subprocess.TimeoutExpired:
            with contextlib.suppress(OSError):
                proc.kill()
    _relays.clear()
    _mediamtx_proc = None
    with contextlib.suppress(OSError):
        _MANIFEST_PATH.unlink()
