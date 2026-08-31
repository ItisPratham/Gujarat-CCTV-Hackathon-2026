#!/usr/bin/env python3
"""Fast offline checks for analytics source selection and RTSP/TCP setup.

Run from the repository root:
    backend/.venv/bin/python backend/scripts/analytics_source_selection_test.py

No database, source endpoint, model, or worker subprocess is required. The
test keeps the custom-stream regression covered: a registry camera with only
an RTSP endpoint must launch from that endpoint, not fall back to catalogue
discovery, and its child process must set FFmpeg's TCP transport option.
"""

import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.models.camera import Camera  # noqa: E402
from app.routers.analytics import _analytics_source, _rtsp_capture_options  # noqa: E402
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
        created_at=datetime.now(timezone.utc),
        updated_at=datetime.now(timezone.utc),
    )


def main() -> int:
    hls = camera("hls", hls_url="https://example.invalid/live.m3u8", rtsp_url="rtsp://example.invalid/also")
    assert _analytics_source(hls)[1] == "hls", "HLS must remain preferred for source-time anchoring"

    rtsp = camera("rtsp", rtsp_url="rtsp://example.invalid/custom")
    url, transport = _analytics_source(rtsp)
    assert transport == "rtsp" and url == rtsp.rtsp_url, "RTSP-only camera must use its registry endpoint"
    assert CameraOut.model_validate(rtsp).analytics_stream_available is True
    assert CameraOut.model_validate(rtsp).stream_available is False, "RTSP is not browser-playable"

    try:
        _analytics_source(camera("none"))
    except RuntimeError as exc:
        assert "no HLS or RTSP" in str(exc)
    else:
        raise AssertionError("a camera without an analytics source must fail before worker launch")

    options = _rtsp_capture_options("timeout;60000000|rw_timeout;60000000")
    assert "timeout;60000000" in options and "rtsp_transport;tcp" in options
    assert _rtsp_capture_options(options).count("rtsp_transport;tcp") == 1
    print("PASS: HLS/RTSP selection, private capability flags, and RTSP/TCP options")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
