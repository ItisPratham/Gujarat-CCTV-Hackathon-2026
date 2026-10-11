#!/usr/bin/env python3
"""Fast offline checks of what the backend lets reach a worker, ffmpeg or
ffprobe: model weights from the server's own list only, and camera URLs with
an http, https, rtsp or rtsps scheme only.

Run from the repository root:
    backend/.venv/bin/python backend/scripts/worker_input_allowlist_test.py

No database, source endpoint, model or subprocess is required: every rejected
input must fail before a process is started, so subprocess.run and Popen are
replaced with a function that fails the test.
"""

import asyncio
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi import HTTPException  # noqa: E402
from pydantic import ValidationError  # noqa: E402

from app.pipeline import capture, probe  # noqa: E402
from app.pipeline.webrtc_relay import _relay_input_args  # noqa: E402
from app.routers import analytics, investigate  # noqa: E402
from app.routers.analytics import require_allowed_model  # noqa: E402
from app.routers.webrtc import _preview_source  # noqa: E402
from app.schemas import CameraCreate  # noqa: E402
from app.security import require_stream_url  # noqa: E402

GOOD_URLS = (
    "http://127.0.0.1:8888/cam/index.m3u8",
    "https://media.example.invalid/cam/index.m3u8",
    "rtsp://127.0.0.1:8554/cam",
    "rtsps://stream.example.invalid/cam",
    "RTSP://stream.example.invalid/cam",
)
BAD_URLS = (
    "file:///etc/passwd",
    "FILE:///etc/passwd",
    "/etc/passwd",
    "clips/local.mp4",
    "concat:/etc/passwd|/etc/hosts",
    "data:text/plain;base64,AAAA",
    "subfile,,start,0,end,64,,:/etc/passwd",
    "http:/etc/passwd",
    " http://media.example.invalid/cam",
    "rtsp://",
    "",
    None,
)
BAD_MODELS = (
    "/tmp/evil.pt",
    "../evil.pt",
    "https://evil.example.invalid/yolo11n.pt",
    "yolo11s.pt",
    "",
)


def rejects(call, *args, error=ValueError):
    try:
        call(*args)
    except error as exc:
        return exc
    raise AssertionError(f"{getattr(call, '__name__', call)} accepted {args!r}")


def no_process(*_args, **_kwargs):
    raise AssertionError("a rejected input must never start a process")


def cam(rtsp_url=None, hls_url=None):
    return SimpleNamespace(camera_id="cam", rtsp_url=rtsp_url, hls_url=hls_url)


def main() -> int:
    # Models: what the server picks is allowed, anything else is not.
    for model in {*analytics._DEFAULT_MODEL.values(), *investigate._INGEST_MODEL.values(), "yolo11x.pt", "yolo11n.pt"}:
        assert require_allowed_model(model) == model
    for model in BAD_MODELS:
        assert "model must be one of" in str(rejects(require_allowed_model, model))

    # URLs: four schemes, and the message never repeats the URL.
    for url in GOOD_URLS:
        assert require_stream_url(url) == url
    for url in BAD_URLS:
        assert "passwd" not in str(rejects(require_stream_url, url))

    real_run, real_popen = subprocess.run, subprocess.Popen
    subprocess.run = subprocess.Popen = no_process
    try:
        # Both worker launch paths refuse the model first, before the
        # database (session is None here) and before a process.
        for model in BAD_MODELS:
            rejects(asyncio.run, analytics._start_worker("cam", "person", model, None))
            rejects(asyncio.run, investigate._spawn_ingest_worker(SimpleNamespace(model=model), None))

        for url in filter(None, BAD_URLS):
            # Worker source: HLS as the frame source, and as the fallback.
            rejects(analytics._analytics_source, cam(hls_url=url))
            rejects(analytics._analytics_worker_source_args, cam(hls_url=url))
            rejects(analytics._analytics_worker_source_args, cam(rtsp_url=GOOD_URLS[2], hls_url=url))
            # WHEP preview: 422 from the router, and the relay's ffmpeg refuses too.
            assert rejects(_preview_source, cam(hls_url=url), error=HTTPException).status_code == 422
            rejects(_relay_input_args, url, "hls")
            rejects(_relay_input_args, url, "rtsp")
            # Probe and survey capture report a failed camera; a batch goes on.
            for rtsp in (True, False):
                assert asyncio.run(probe._ffprobe(url, rtsp=rtsp, timeout_seconds=1)) is None
                assert asyncio.run(capture._ffmpeg_grab(url, "unused.jpg", rtsp=rtsp, timeout_seconds=1)) is False
            # Manual onboarding refuses it at write time.
            for field in ("rtsp_url", "hls_url"):
                rejects(lambda: CameraCreate(name="n", location_text="l", **{field: url}), error=ValidationError)
    finally:
        subprocess.run, subprocess.Popen = real_run, real_popen

    # Good URLs still pass every site; a blank form field is still "no URL".
    assert analytics._analytics_source(cam(hls_url=GOOD_URLS[0])) == (GOOD_URLS[0], "hls")
    assert _preview_source(cam(hls_url=GOOD_URLS[1])) == (GOOD_URLS[1], "hls")
    assert _relay_input_args(GOOD_URLS[0], "hls") == ["-re", "-i", GOOD_URLS[0]]
    created = CameraCreate(name="n", location_text="l", rtsp_url=GOOD_URLS[2], hls_url="")
    assert created.rtsp_url == GOOD_URLS[2] and created.hls_url == ""
    assert CameraCreate(name="n", location_text="l").hls_url is None

    print("PASS: model allowlist at both worker launch paths, stream URL scheme at probe, capture, worker, preview, relay and onboarding")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
