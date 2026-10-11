#!/usr/bin/env python3
"""Fast offline check of the WebRTC relay budget.

Run from the repository root:
    backend/.venv/bin/python backend/scripts/webrtc_relay_budget_test.py

No database, gateway, MediaMTX, ffmpeg, or running backend is required: the
processes, MediaMTX's reader list and its API are stubbed. It pins down that
a camera has one relay however many viewers ask, that eviction at the cap
never picks a relay with a reader or one still being negotiated, that a wall
tile is refused (503, no RTSP-down switch) when every relay is watched while
the focused player takes the oldest one, that a dead or hung relay is
replaced, that nothing starts while MediaMTX is down, and that the offer
route returns its database connection before it waits on the relay.
"""

import asyncio
import sys
import tempfile
import time
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi import HTTPException  # noqa: E402

from app.pipeline import webrtc_relay as relay  # noqa: E402
from app.routers import webrtc  # noqa: E402

SOURCE = "rtsp://example.invalid/cam"


class _Proc:
    pid = 0

    def __init__(self, argv=None, **_kwargs):
        self.argv = argv
        self.returncode = None

    def poll(self):
        return self.returncode

    def terminate(self):
        self.returncode = -15


class _MediaMtxApi:
    """Stands in for httpx.AsyncClient: no path is ever ready."""

    def __init__(self, **_kwargs):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_exc):
        return False

    async def get(self, *_args, **_kwargs):
        return SimpleNamespace(status_code=200, json=lambda: {"ready": False})


class _Session:
    closed = False

    async def close(self) -> None:
        self.closed = True


class _Request:
    async def body(self) -> bytes:
        return b"never read: every offer here stops at the relay"


async def run(tmp: str) -> None:
    started: list[str] = []
    readers: set[str] = set()

    def popen(argv, **_kwargs):
        started.append(argv[-1].rsplit("/", 1)[-1])
        return _Proc(argv)

    async def has_readers(_client, camera_id):
        return camera_id in readers

    relay.subprocess = SimpleNamespace(Popen=popen, DEVNULL=None, PIPE=None)
    relay._watch_relay_log = lambda *_args: None  # no ffmpeg, so no log to read
    relay._has_readers = has_readers
    relay._save_manifest = lambda: None
    relay._LOG_DIR = Path(tmp)
    relay.get_settings = lambda: SimpleNamespace(
        max_concurrent_webrtc_relays=2, webrtc_relay_start_timeout_seconds=8.0,
        mediamtx_rtsp_port=1, mediamtx_api_port=1,
    )

    def age(camera_id: str, seconds: float) -> None:
        relay._relays[camera_id].last_active = time.time() - seconds

    async def start(camera_id: str, priority: bool = False) -> None:
        await relay.ensure_relay_running(camera_id, SOURCE, "rtsp", priority)

    # MediaMTX down (never started, or exited): nothing opens the source.
    for mediamtx in (None, SimpleNamespace(poll=lambda: 1)):
        relay._mediamtx_proc = mediamtx
        try:
            await start("a")
        except relay.MediaMtxDown:
            pass
        else:
            raise AssertionError("a relay started with MediaMTX down")
    assert started == [] and not relay._relays
    relay._mediamtx_proc = _Proc()

    # A replaced source (government/demo mode, an edit) restarts the relay on
    # the new one; the same source again starts nothing.
    new_source = "rtsp://replacement.invalid/cam"
    await start("x")
    old = relay._relays["x"].proc
    await relay.ensure_relay_running("x", new_source, "rtsp", False)
    assert old.poll() is not None and started == ["x", "x"]
    assert relay._relays["x"].proc is not old and new_source in relay._relays["x"].proc.argv
    await relay.ensure_relay_running("x", new_source, "rtsp", False)
    assert started == ["x", "x"] and set(relay._relays) == {"x"}
    relay._relays.clear()
    started.clear()

    # One relay per camera, however many viewers ask for it.
    await start("a")
    await start("a")
    await start("b")
    assert started == ["a", "b"]

    # At the cap with both watched, a wall tile is refused and nothing stops.
    readers.update({"a", "b"})
    age("a", 600)
    age("b", 300)
    try:
        await start("c")
    except relay.RelayBudgetFull:
        pass
    else:
        raise AssertionError("a watched relay was evicted for a wall tile")
    assert set(relay._relays) == {"a", "b"} and started == ["a", "b"]

    # A relay whose offer is still being answered has no reader yet. It counts
    # as watched until the attach grace has passed.
    readers.discard("b")
    age("b", 1)
    try:
        await start("c")
    except relay.RelayBudgetFull:
        pass
    else:
        raise AssertionError("a relay was evicted while its viewer was still connecting")

    # Past the grace with no reader, b goes. Not a: it is the oldest, but watched.
    age("b", 300)
    b_proc = relay._relays["b"].proc
    await start("c")
    assert set(relay._relays) == {"a", "c"} and b_proc.poll() is not None
    assert relay._relays["a"].proc.poll() is None

    # With every relay watched, the focused player takes the oldest one.
    readers.add("c")
    age("c", 60)
    a_proc = relay._relays["a"].proc
    await start("d", priority=True)
    assert set(relay._relays) == {"c", "d"} and a_proc.poll() is not None

    # A relay whose ffmpeg died is replaced on the next offer. The dead handle
    # holds no slot, so the watched relay beside it is left alone.
    readers.add("d")
    dead = relay._relays["d"].proc
    dead.returncode = 1
    await start("d")
    assert relay._relays["d"].proc is not dead and relay._relays["d"].proc.poll() is None
    assert set(relay._relays) == {"c", "d"} and started.count("d") == 2

    # A relay that is running but never produces a stream is hung on its
    # source: it is stopped, so the next offer starts a new one.
    relay.httpx = SimpleNamespace(AsyncClient=_MediaMtxApi, HTTPError=Exception)
    hung = relay._relays["c"].proc
    try:
        await relay.wait_path_ready("c", 0.3)
    except RuntimeError:
        pass
    else:
        raise AssertionError("a path that is not ready was reported ready")
    assert "c" not in relay._relays and hung.poll() is not None

    # The route: a full budget is a 503 that leaves the RTSP-down switch off,
    # `focus=1` is the priority, and the DB connection is back before the wait.
    readers.update({"d", "e"})
    await start("e")
    age("d", 60)
    age("e", 30)
    camera = SimpleNamespace(rtsp_url=SOURCE, hls_url=None)
    sessions: list[_Session] = []

    async def authorised_camera(_session, _auth, _camera_id, _role):
        return camera

    real_ensure = relay.ensure_relay_running

    async def ensure_after_close(*args, **kwargs):
        assert sessions[-1].closed, "the offer still held its DB connection"
        await real_ensure(*args, **kwargs)

    webrtc.get_authorised_camera = authorised_camera
    webrtc.sandbox_rtsp_url = lambda url: url
    webrtc.get_settings = lambda: SimpleNamespace(webrtc_relay_start_timeout_seconds=0.3)
    relay.ensure_relay_running = ensure_after_close

    async def offer(camera_id: str, focus: bool = False) -> int:
        sessions.append(_Session())
        try:
            await webrtc.webrtc_whep_offer(camera_id, _Request(), focus=focus, auth=None, session=sessions[-1])
        except HTTPException as exc:
            return exc.status_code
        raise AssertionError("every offer in this check stops at the relay")

    assert await offer("f") == 503
    assert webrtc._rtsp_down_until == 0.0 and set(relay._relays) == {"d", "e"}

    # The focused player gets a relay (d, the oldest, goes); the 502 is only
    # this check's MediaMTX never reporting the path ready.
    assert await offer("f", focus=True) == 502
    assert started[-1] == "f" and "d" not in relay._relays

    # MediaMTX down: an instant 502 that does not set the switch either.
    webrtc._rtsp_down_until = 0.0
    relay._mediamtx_proc = None
    before = len(started)
    assert await offer("g") == 502
    assert len(started) == before and webrtc._rtsp_down_until == 0.0


def main() -> int:
    with tempfile.TemporaryDirectory() as tmp:
        asyncio.run(run(tmp))
    print(
        "PASS: one relay per camera; a watched relay is never evicted for a tile (503); "
        "a replaced source restarts it; focus takes the oldest; dead and hung relays are replaced; "
        "nothing starts with MediaMTX down"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
