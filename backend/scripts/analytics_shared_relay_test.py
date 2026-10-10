#!/usr/bin/env python3
"""Fast offline check that a camera and its analytics workers share one relay.

Run from the repository root:
    backend/.venv/bin/python backend/scripts/analytics_shared_relay_test.py

No database, gateway, MediaMTX, ffmpeg, model, or running backend is required:
the worker and relay processes, MediaMTX's reader list and the path wait are
stubbed. It pins down that a worker reads the camera's local relay path when
MediaMTX runs and the relay is ready, and the source itself otherwise; that
the sign-in pair then reaches only the relay's ffmpeg; that the relay starts
and is ready before the worker does; the slot rule (a worker's relay is never
taken, a worker takes a viewer's, a direct worker stream takes a slot); that
the idle reaper keeps a relay a worker reads and lets it go afterwards; that
the supervisor restarts a relay that died under a worker, with backoff; and
that the relay stops itself when its source's timestamps go backwards.
"""

import asyncio
import logging
import sys
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.models.camera import Camera  # noqa: E402
from app.pipeline import catalogue  # noqa: E402
from app.pipeline import webrtc_relay as relay  # noqa: E402
from app.routers import analytics, webrtc  # noqa: E402

SETTINGS = SimpleNamespace(
    max_concurrent_webrtc_relays=2, webrtc_relay_start_timeout_seconds=8.0,
    webrtc_relay_idle_timeout_seconds=120.0, mediamtx_rtsp_port=1, mediamtx_api_port=1,
    max_concurrent_vehicle_workers=3, max_concurrent_vehicle_finetuned_workers=3,
    max_concurrent_person_workers=3, max_concurrent_suspicious_workers=3,
    backend_base_url="http://backend.invalid", analytics_open_timeout_seconds=60.0,
    evidence_dir="evidence", sandbox_catalogue_url="https://grid.example.invalid/api/ingest",
    sandbox_browser_base_url="https://grid.example.invalid", worker_api_token=None,
    sandbox_stream_host="stream.example.invalid",
    sandbox_access_email="officer@example.invalid", sandbox_access_password="not-a-real-secret",
)


def bare(camera_id: str) -> str:
    return f"rtsp://stream.example.invalid:8554/stream/{camera_id}"


def signed(camera_id: str) -> str:
    return f"rtsp://officer%40example.invalid:not-a-real-secret@stream.example.invalid:8554/stream/{camera_id}"


class _Proc:
    pid = 0

    def __init__(self, argv=None):
        self.argv = argv or []
        self.returncode = None

    def poll(self):
        return self.returncode

    def terminate(self):
        self.returncode = -15

    def wait(self, timeout=None):
        return self.returncode


class _Session:
    async def get(self, _model, camera_id):
        now = datetime.now(timezone.utc)
        return Camera(
            camera_id=camera_id, camera_number=1, name="Shared relay test", location_text="Synthetic",
            rtsp_url=bare(camera_id), hls_url=None, analytics_enabled=False,
            analytics_finetuned_enabled=False, created_at=now, updated_at=now,
        )

    async def close(self) -> None:
        pass


async def run(tmp: str) -> None:
    events: list[str] = []
    relay_argv: dict[str, list[str]] = {}
    worker_argv: dict[tuple[str, str], list[str]] = {}
    readers: set[str] = set()
    not_ready: set[str] = set()
    watch_relay_log = relay._watch_relay_log

    def relay_popen(argv, **_kwargs):
        camera_id = argv[-1].rsplit("/", 1)[-1]
        events.append(f"relay:{camera_id}")
        relay_argv[camera_id] = argv
        return _Proc(argv)

    def worker_popen(argv, **_kwargs):
        camera_id = argv[argv.index("--camera-id") + 1]
        mode = "person" if "person_observation_worker.py" in argv[2] else "vehicle"
        events.append(f"worker:{camera_id}")
        worker_argv[(camera_id, mode)] = argv
        return _Proc(argv)

    async def has_readers(_client, camera_id):
        return camera_id in readers

    async def wait_path_ready(camera_id, _timeout):
        await asyncio.sleep(0)  # a real wait yields; two starts must not interleave
        assert camera_id in relay._worker_cameras, "the relay is not kept while its worker starts"
        if camera_id in not_ready:
            relay._evict(camera_id, "not ready in time")
            raise RuntimeError(f"Relay for camera {camera_id} did not become ready")
        events.append(f"ready:{camera_id}")

    relay.subprocess = SimpleNamespace(Popen=relay_popen, DEVNULL=None, PIPE=None)
    relay._watch_relay_log = lambda *_args: None
    relay._has_readers = has_readers
    relay._save_manifest = lambda: None
    relay._LOG_DIR = Path(tmp)
    relay.wait_path_ready = wait_path_ready
    relay.get_settings = analytics.get_settings = catalogue.get_settings = lambda: SETTINGS
    analytics.subprocess = SimpleNamespace(Popen=worker_popen, STDOUT=None, DEVNULL=None, TimeoutExpired=Exception)
    analytics._WORKER_PYTHON = Path(sys.executable)
    analytics._LOG_DIR = Path(tmp)
    analytics._MANIFEST_PATH = Path(tmp) / "workers_manifest.json"
    session = _Session()

    async def start(camera_id: str, mode: str = "vehicle") -> dict:
        return await analytics._start_worker(camera_id, mode, "yolo11n.pt", session)

    def url_of(camera_id: str, mode: str = "vehicle") -> str:
        argv = worker_argv[(camera_id, mode)]
        return argv[argv.index("--url") + 1]

    def stop_all() -> None:
        for key in list(analytics._workers):
            analytics._stop_worker(key)
        relay._relays.clear()
        readers.clear()
        events.clear()

    def age(camera_id: str, seconds: float) -> None:
        relay._relays[camera_id].last_active = time.time() - seconds

    async def refused(camera_id: str, priority: bool) -> bool:
        try:
            await relay.ensure_relay_running(camera_id, bare(camera_id), "rtsp", priority)
        except relay.RelayBudgetFull:
            return True
        return False

    assert webrtc.webrtc_relay.relay_starts is relay.relay_starts, "viewers and workers share the start limit"

    # MediaMTX not running: the worker reads the source itself, as before,
    # signed in, and that stream takes a relay slot.
    relay._mediamtx_proc = None
    status = await start("a")
    assert status["feed"] == "direct" and url_of("a") == signed("a") and not relay._relays
    assert events == ["worker:a"] and relay._direct_worker_streams == 1 and not relay._worker_cameras
    stop_all()
    assert relay._direct_worker_streams == 0

    # MediaMTX running: relay, then its path ready, then the worker, which
    # gets the loopback path. The sign-in pair goes to the relay's ffmpeg only.
    relay._mediamtx_proc = _Proc()
    status = await start("a")
    assert events == ["relay:a", "ready:a", "worker:a"], events
    assert status["feed"] == "relay" and url_of("a") == "rtsp://127.0.0.1:1/a"
    assert signed("a") in relay_argv["a"] and "not-a-real-secret" not in " ".join(worker_argv[("a", "vehicle")])
    assert relay._worker_cameras == {"a"} and relay._direct_worker_streams == 0

    # A second mode on the camera reads the same relay; no second one starts.
    assert (await start("a", "person"))["feed"] == "relay" and url_of("a", "person") == url_of("a")
    assert events.count("relay:a") == 1

    # Two starts for one camera and mode at once: one worker, one relay.
    results = await asyncio.gather(start("b"), start("b"), return_exceptions=True)
    assert sum(isinstance(r, FileExistsError) for r in results) == 1, results
    assert events.count("worker:b") == 1 and events.count("relay:b") == 1

    # A relay a worker reads is kept: not reaped when idle (MediaMTX's reader
    # list is not even asked), and not taken by a tile or the focused player.
    age("a", 600)
    age("b", 600)
    await relay.reap_idle_relays()
    assert set(relay._relays) == {"a", "b"}
    assert await refused("c", priority=False) and await refused("c", priority=True)
    assert set(relay._relays) == {"a", "b"}

    # Every slot feeds a worker: the next worker reads its source directly.
    assert (await start("c"))["feed"] == "direct" and url_of("c") == signed("c")
    assert set(relay._relays) == {"a", "b"} and relay._direct_worker_streams == 1
    analytics._stop_worker(("c", "vehicle"))

    # A worker takes a slot before a viewer does. b's worker stops and a
    # viewer stays on b; the next worker's relay replaces b's.
    analytics._stop_worker(("b", "vehicle"))
    assert relay._worker_cameras == {"a"}
    readers.add("b")
    b_proc = relay._relays["b"].proc
    assert (await start("c"))["feed"] == "relay"
    assert set(relay._relays) == {"a", "c"} and b_proc.poll() is not None

    # Once no worker reads it and nobody watches, the idle reaper lets it go.
    analytics._stop_worker(("c", "vehicle"))
    age("c", 600)
    await relay.reap_idle_relays()
    assert set(relay._relays) == {"a"}
    stop_all()

    # A relay that does not come up: the worker reads the source directly and
    # its stream takes a slot, so relays plus direct streams stay at the cap.
    not_ready.add("d")
    assert (await start("d"))["feed"] == "direct" and "d" not in relay._relays
    assert relay._direct_worker_streams == 1 and not relay._worker_cameras
    assert not await refused("e", priority=False)
    readers.add("e")
    assert await refused("f", priority=False), "a second viewer relay would be a third gateway stream"
    assert len(relay._relays) + relay._direct_worker_streams == SETTINGS.max_concurrent_webrtc_relays
    not_ready.clear()
    stop_all()

    # A relay that dies under a worker is started again on the supervisor's
    # next pass. One that dies again at once waits out a backoff, and a
    # healthy minute clears the count.
    await start("a")
    relay._relays["a"].proc.returncode = 1
    await analytics._keep_worker_relays(session)
    assert events.count("relay:a") == 2 and relay.relay_alive("a")
    relay._relays["a"].proc.returncode = 1
    await analytics._keep_worker_relays(session)
    assert events.count("relay:a") == 2, "restarted again inside the backoff"
    analytics._relay_restarts["a"] = (time.time() - 21, 1)
    await analytics._keep_worker_relays(session)
    assert events.count("relay:a") == 3 and analytics._relay_restarts["a"][1] == 2
    analytics._relay_restarts["a"] = (time.time() - 61, 2)
    await analytics._keep_worker_relays(session)
    assert "a" not in analytics._relay_restarts and events.count("relay:a") == 3
    # A restart that fails is counted too, and the worker stays on the path.
    relay._relays["a"].proc.returncode = 1
    not_ready.add("a")
    await analytics._keep_worker_relays(session)
    assert analytics._relay_restarts["a"][1] == 1 and not relay.relay_alive("a")
    assert analytics._workers[("a", "vehicle")].relayed
    stop_all()

    # The relay's log reader: only [fatal] lines are written, with no URL,
    # and a source whose timestamps go back a second or more stops the relay.
    log_path = Path(tmp) / "relay.log"

    def watch(lines: list[bytes]) -> _Proc:
        proc = _Proc()
        proc.stderr = lines
        watch_relay_log(proc, log_path)
        return proc

    small_step = b"[vost#0:0/copy @ 0x1] [warning] Non-monotonic DTS; previous: 9000, current: 6000; changing to 9001.\n"
    kept = watch([
        b"[error] Error opening input file " + signed("a").encode() + b".\n",
        b"[fatal] Error opening input files: Server returned 401 Unauthorized\n",
        b"[fatal] could not open " + signed("a").encode() + b"\n",
        small_step,
    ])
    written = log_path.read_text()
    assert kept.poll() is None, "a step back of under a second stopped the relay"
    assert "401 Unauthorized" in written and "not-a-real-secret" not in written and "[error]" not in written
    assert "could not open rtsp://<redacted>" in written
    for wording in (b"Non-monotonic DTS", b"Non-monotonous DTS in output stream 0:0"):
        jump = b"[vost#0:0/copy @ 0x1] [warning] " + wording + b"; previous: 444000, current: -264000; changing to 444001.\n"
        log_path.unlink()
        assert watch([jump, jump]).poll() is not None, wording
        assert log_path.read_text().count("timestamps went backwards") == 1


def main() -> int:
    logging.disable(logging.CRITICAL)  # the failed restart below is logged; keep the output to one line
    with tempfile.TemporaryDirectory() as tmp:
        asyncio.run(run(tmp))
    print(
        "PASS: a worker reads its camera's relay path when MediaMTX runs and the source otherwise; relay before "
        "worker; a worker's relay is never taken or reaped; direct streams take a slot; a dead relay is restarted "
        "with backoff; a backwards timestamp stops the relay"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
