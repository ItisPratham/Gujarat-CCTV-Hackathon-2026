#!/usr/bin/env python3
"""Fast offline checks for analytics and preview transport selection.

Run from the repository root:
    backend/.venv/bin/python backend/scripts/analytics_source_selection_test.py

No database, source endpoint, model, or worker subprocess is required. The
test keeps the custom-stream regression covered: inference prefers RTSP/TCP,
retains HLS as a bounded fallback/time anchor, and focused browser preview
selects an RTSP/TCP-to-WHEP relay without exposing the raw endpoint. It also
pins down which weights live "vehicle" mode loads with and without the
fine-tuned file, and that Investigate ingest stays on stock yolo11x.
"""

import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import urlparse

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.models.camera import Camera  # noqa: E402
from app.pipeline import catalogue, webrtc_relay  # noqa: E402
from app.pipeline.catalogue import sandbox_rtsp_url  # noqa: E402
from app.pipeline.webrtc_relay import _relay_input_args  # noqa: E402
from app.routers import analytics, investigate  # noqa: E402
from app.routers.analytics import (  # noqa: E402
    _analytics_source,
    _analytics_worker_source_args,
    _rtsp_capture_options,
)
from app.routers.webrtc import _preview_source  # noqa: E402
from app.schemas import CameraOut  # noqa: E402


def camera(camera_id: str, *, hls_url: str | None = None, rtsp_url: str | None = None) -> Camera:
    return Camera(
        camera_id=camera_id,
        camera_number=1,
        name="Analytics source test",
        location_text="Synthetic test source",
        hls_url=hls_url,
        rtsp_url=rtsp_url,
        analytics_enabled=False,
        analytics_finetuned_enabled=False,
        created_at=datetime.now(timezone.utc),
        updated_at=datetime.now(timezone.utc),
    )


def main() -> int:
    both = camera("both", hls_url="https://example.invalid/live.m3u8", rtsp_url="rtsp://example.invalid/also")
    assert _analytics_source(both) == (both.rtsp_url, "rtsp"), "inference must prefer RTSP"
    source_args, transport = _analytics_worker_source_args(both)
    assert transport == "rtsp"
    assert source_args == [
        "--url", both.rtsp_url,
        "--fallback-url", both.hls_url,
        "--timestamp-url", both.hls_url,
    ]
    assert _preview_source(both) == (both.rtsp_url, "rtsp"), "focused preview must prefer RTSP"

    rtsp = camera("rtsp", rtsp_url="rtsp://example.invalid/custom")
    url, transport = _analytics_source(rtsp)
    assert transport == "rtsp" and url == rtsp.rtsp_url, "RTSP-only camera must use its registry endpoint"
    assert CameraOut.model_validate(rtsp).analytics_stream_available is True
    assert CameraOut.model_validate(rtsp).stream_available is False, "RTSP is not browser-playable"
    assert CameraOut.model_validate(rtsp).webrtc_preview_available is True
    assert _analytics_worker_source_args(rtsp)[0] == ["--url", rtsp.rtsp_url]

    try:
        _analytics_source(camera("none"))
    except RuntimeError as exc:
        assert "no HLS or RTSP" in str(exc)
    else:
        raise AssertionError("a camera without an analytics source must fail before worker launch")

    options = _rtsp_capture_options("timeout;60000000|rw_timeout;60000000")
    assert "timeout;60000000" in options and "rtsp_transport;tcp" in options
    assert _rtsp_capture_options(options).count("rtsp_transport;tcp") == 1
    assert _relay_input_args(rtsp.rtsp_url, "rtsp") == [
        "-rtsp_transport", "tcp", "-timeout", "15000000", "-i", rtsp.rtsp_url,
    ]
    assert _relay_input_args(both.hls_url, "hls") == ["-re", "-i", both.hls_url]
    # Sandbox RTSP takes the sign-in pair as userinfo, added at use time only.
    signed_in = SimpleNamespace(
        sandbox_stream_host="stream.example.invalid",
        sandbox_access_email="officer@example.invalid",
        sandbox_access_password="p@ss/word:1",
        sandbox_browser_base_url="https://grid.example.invalid",
    )
    bare = "rtsp://stream.example.invalid:8554/stream/cam01"
    authed = sandbox_rtsp_url(bare, signed_in)
    assert authed == "rtsp://officer%40example.invalid:p%40ss%2Fword%3A1@stream.example.invalid:8554/stream/cam01"
    assert urlparse(authed).hostname == "stream.example.invalid" and urlparse(authed).port == 8554
    assert sandbox_rtsp_url(authed, signed_in) == authed, "a URL that already names a user is left alone"
    assert sandbox_rtsp_url(rtsp.rtsp_url, signed_in) == rtsp.rtsp_url, "another camera's host never gets the pair"
    for missing in ("sandbox_access_email", "sandbox_access_password", "sandbox_stream_host"):
        partial = SimpleNamespace(**{**vars(signed_in), missing: None})
        assert sandbox_rtsp_url(bare, partial) == bare, f"no {missing}: the URL is unchanged"

    # The call sites use it: a worker, the WHEP relay and the probe get the
    # signed URL, while the registry row keeps the bare one.
    sandbox = camera("sandbox", rtsp_url=bare)
    real_settings, catalogue.get_settings = catalogue.get_settings, lambda: signed_in
    try:
        assert _analytics_source(sandbox) == (authed, "rtsp")
        assert _analytics_worker_source_args(sandbox)[0] == ["--url", authed]
        assert _preview_source(sandbox) == (authed, "rtsp")
        assert sandbox.rtsp_url == bare
    finally:
        catalogue.get_settings = real_settings

    # The sandbox's HLS host serves playlists only to the backend's signed-in
    # session, so a worker gets neither a fallback nor a timestamp URL there
    # and never polls it. HLS on any other host is still passed, and so is the
    # sandbox's own when no sign-in is configured.
    gated = camera("gated", rtsp_url=bare, hls_url="https://grid.example.invalid/cam01/index.m3u8")
    elsewhere = camera("elsewhere", rtsp_url=bare, hls_url=both.hls_url)
    hls_args = ["--fallback-url", gated.hls_url, "--timestamp-url", gated.hls_url]
    real = catalogue.get_settings, analytics.get_settings
    try:
        catalogue.get_settings = analytics.get_settings = lambda: signed_in
        assert _analytics_worker_source_args(gated)[0] == ["--url", authed]
        assert _analytics_worker_source_args(elsewhere)[0] == [
            "--url", authed, "--fallback-url", both.hls_url, "--timestamp-url", both.hls_url,
        ]
        # With the camera's relay up the worker reads its loopback path, which
        # carries no sign-in pair. The HLS rule is the same either way.
        relay_settings, webrtc_relay.get_settings = webrtc_relay.get_settings, lambda: SimpleNamespace(mediamtx_rtsp_port=8554)
        try:
            assert _analytics_worker_source_args(gated, relayed=True) == (["--url", "rtsp://127.0.0.1:8554/gated"], "rtsp")
            assert _analytics_worker_source_args(elsewhere, relayed=True)[0] == [
                "--url", "rtsp://127.0.0.1:8554/elsewhere", "--fallback-url", both.hls_url, "--timestamp-url", both.hls_url,
            ]
        finally:
            webrtc_relay.get_settings = relay_settings
        no_sign_in = SimpleNamespace(**{**vars(signed_in), "sandbox_access_password": None})
        catalogue.get_settings = analytics.get_settings = lambda: no_sign_in
        assert _analytics_worker_source_args(gated)[0] == ["--url", bare, *hls_args]
    finally:
        catalogue.get_settings, analytics.get_settings = real

    # "vehicle_finetuned" (ANPR wherever no model is chosen) loads the newest
    # fine-tuned file when one is next to the workers and stock yolo11x when
    # none is. "vehicle" (the "Baseline" choice) and Investigate ingest are
    # stock either way, and the allowlist is still the server's own files.
    real_dir = analytics._WORKER_DIR
    with tempfile.TemporaryDirectory() as tmp:
        analytics._WORKER_DIR = Path(tmp)
        try:
            assert analytics._vehicle_model() == "yolo11x.pt", "no fine-tuned file: stock weights"
            assert analytics._finetuned_vehicle_model() == analytics._FINETUNED_VEHICLE_MODEL
            for stamp in ("20260913-232921", "20260101-000000"):
                (Path(tmp) / f"yolo11x-veh5-960-{stamp}_best.pt").touch()
            newest = "yolo11x-veh5-960-20260913-232921_best.pt"
            assert analytics._vehicle_model() == analytics._finetuned_vehicle_model() == newest
        finally:
            analytics._WORKER_DIR = real_dir
    assert analytics._DEFAULT_MODEL["vehicle"] == investigate._INGEST_MODEL["vehicle"] == "yolo11x.pt"
    assert analytics._DEFAULT_MODEL["vehicle_finetuned"] == analytics._vehicle_model()
    for model in analytics._DEFAULT_MODEL.values():
        assert analytics.require_allowed_model(model) == model
    for model in ("/tmp/yolo11x.pt", "yolo11x-veh5-960-20990101-000000_best.pt"):
        try:
            analytics.require_allowed_model(model)
        except ValueError:
            continue
        raise AssertionError(f"allowlist accepted {model!r}")

    print("PASS: RTSP-first inference/WHEP selection, HLS fallback, TCP enforcement, sandbox RTSP sign-in, "
          "no worker HLS on the gated sandbox host, stock weights for vehicle mode, and fine-tuned weights "
          "for vehicle_finetuned when present")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
