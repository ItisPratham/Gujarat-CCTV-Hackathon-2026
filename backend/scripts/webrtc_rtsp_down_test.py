#!/usr/bin/env python3
"""Fast offline check of the WHEP route's "RTSP is down" switch.

Run from the repository root:
    backend/.venv/bin/python backend/scripts/webrtc_rtsp_down_test.py

No database, gateway, MediaMTX, ffmpeg, or running backend is required: the
relay and the MediaMTX negotiation are stubbed. It pins down that one failed
RTSP relay makes later offers fail without starting ffmpeg, that `retry=1`
and the end of the window both try again, that a relay becoming ready clears
the switch, that neither an HLS-fed relay nor a rejected SDP trips it, and
that a failure from one source leaves another source's cameras alone.
"""

import asyncio
import sys
import time
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi import HTTPException  # noqa: E402

from app.routers import webrtc  # noqa: E402

RTSP_CAM = SimpleNamespace(rtsp_url="rtsp://example.invalid/cam", hls_url="https://example.invalid/cam.m3u8")
HLS_CAM = SimpleNamespace(rtsp_url=None, hls_url="https://example.invalid/hls-only.m3u8")
# A second RTSP source, as a local publisher next to the gateway would be.
LOCAL_CAM = SimpleNamespace(rtsp_url="rtsp://127.0.0.1:8556/cam", hls_url=None)
KEY = ("example.invalid", None)


class _Request:
    async def body(self) -> bytes:
        return b"any body: the relay fails before the SDP is read"


class _Session:
    async def close(self) -> None:
        pass


class _MediaMtx:
    """Stands in for httpx.AsyncClient: MediaMTX turns the offer down."""

    def __init__(self, **_kwargs):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_exc):
        return False

    async def post(self, *_args, **_kwargs):
        return SimpleNamespace(status_code=400, headers={}, content=b"")


async def run() -> None:
    cameras = {"rtsp": RTSP_CAM, "hls": HLS_CAM, "local": LOCAL_CAM}
    starts: list[str] = []
    relay_up = False

    async def authorised_camera(_session, _auth, camera_id, _role):
        return cameras[camera_id]

    async def ensure_relay_running(camera_id, _url, _transport, priority=False):
        starts.append(camera_id)

    async def wait_path_ready(camera_id, _timeout):
        if not relay_up:
            raise RuntimeError(f"Relay for camera {camera_id} exited before the stream became ready")

    webrtc.get_authorised_camera = authorised_camera
    webrtc.webrtc_relay = SimpleNamespace(
        relay_starts=asyncio.Semaphore(2),
        ensure_relay_running=ensure_relay_running, wait_path_ready=wait_path_ready
    )
    webrtc.httpx = SimpleNamespace(AsyncClient=_MediaMtx, HTTPError=Exception)

    async def offer(camera_id: str, retry: bool = False) -> str:
        try:
            await webrtc.webrtc_whep_offer(camera_id, _Request(), retry=retry, auth=None, session=_Session())
        except HTTPException as exc:
            assert exc.status_code == 502, exc.status_code
            return exc.detail
        raise AssertionError("every offer in this check ends in a 502")

    def tripped() -> bool:
        return time.monotonic() < webrtc._rtsp_down_until.get(KEY, 0.0)

    # An HLS-fed relay that fails says nothing about RTSP.
    assert (await offer("hls")).startswith("WebRTC relay failed to start")
    assert starts == ["hls"] and not tripped()

    # The first failed RTSP relay is attempted, and trips the switch.
    assert (await offer("rtsp")).startswith("WebRTC relay failed to start")
    assert starts == ["hls", "rtsp"] and tripped()
    remaining = webrtc._rtsp_down_until[KEY] - time.monotonic()
    assert 0 < remaining <= webrtc._RTSP_DOWN_WINDOW_SECONDS == 120.0

    # The next offer gets the same 502 without ffmpeg being started.
    assert (await offer("rtsp")).startswith("WebRTC relay failed to start")
    assert starts == ["hls", "rtsp"], "no relay may start while the switch is on"

    # The switch is about RTSP only: an HLS-fed camera is still attempted.
    await offer("hls")
    assert starts == ["hls", "rtsp", "hls"]

    # retry=1 goes through, and a second failure starts a new window.
    webrtc._rtsp_down_until[KEY] = time.monotonic() + 1.0
    await offer("rtsp", retry=True)
    assert starts[-1] == "rtsp" and len(starts) == 4
    assert webrtc._rtsp_down_until[KEY] - time.monotonic() > 100.0

    # Another source is still tried while this one is switched off, and its
    # own failure does not move this source's window.
    await offer("local")
    assert starts[-1] == "local" and len(starts) == 5
    assert set(webrtc._rtsp_down_until) == {KEY, ("127.0.0.1", 8556)}
    del webrtc._rtsp_down_until[("127.0.0.1", 8556)]

    # So does an ordinary offer once the window has passed.
    webrtc._rtsp_down_until[KEY] = time.monotonic() - 0.001
    await offer("rtsp")
    assert len(starts) == 6 and tripped()

    # A relay that becomes ready clears the switch. MediaMTX then rejecting
    # the SDP (an HEVC camera, say) is the browser's side and must not set it.
    relay_up = True
    assert (await offer("rtsp", retry=True)).startswith("Relay rejected the offer")
    assert len(starts) == 7 and webrtc._rtsp_down_until == {}
    assert (await offer("rtsp")).startswith("Relay rejected the offer")
    assert len(starts) == 8 and webrtc._rtsp_down_until == {}


def main() -> int:
    asyncio.run(run())
    print("PASS: a failed RTSP relay skips ffmpeg for 120 s for its source only; "
          "retry=1, the window ending and a ready relay lift it")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
