#!/usr/bin/env python3
"""Offline source-order checks for LiveFrameReader, and what a failed open
leaves in the worker log.

Run from the repository root:
    multi-object-tracking/.venv/bin/python multi-object-tracking/camera_feeds_transport_test.py
"""

import contextlib
import io
import os

import camera_feeds


class FakeCapture:
    attempts = []

    def __init__(self, url, _backend):
        self.url = url
        self.released = False
        self.attempts.append(url)

    def isOpened(self):
        return not self.url.startswith("rtsp://offline")

    def release(self):
        self.released = True

    def set(self, _prop, _value):
        return True

    def get(self, prop):
        if prop == camera_feeds.cv2.CAP_PROP_FRAME_WIDTH:
            return 1280
        if prop == camera_feeds.cv2.CAP_PROP_FRAME_HEIGHT:
            return 720
        if prop == camera_feeds.cv2.CAP_PROP_FPS:
            return 25
        return 0


class RefusedCapture(FakeCapture):
    """An open that fails the way a refused connection does: libav writes the
    endpoint it could not reach to stderr (the real line, as OpenCV 4.11
    printed it against a closed local port), and the capture is not opened."""

    def __init__(self, url, backend):
        super().__init__(url, backend)
        os.write(2, b"[tcp @ 0x14060b880] Connection to tcp://camera.example.invalid:8554?timeout=0 "
                    b"failed: Connection refused\n")

    def isOpened(self):
        return False


def check_failed_open_log_names_no_endpoint():
    original_capture = camera_feeds.cv2.VideoCapture
    camera_feeds.cv2.VideoCapture = RefusedCapture
    # Stand a pipe in for the worker's stderr, to see what reaches it raw.
    saved_stderr = os.dup(2)
    read_fd, write_fd = os.pipe()
    os.dup2(write_fd, 2)
    log = io.StringIO()
    try:
        reader = camera_feeds.LiveFrameReader(
            "rtsp://officer%40example.invalid:hunter2@camera.example.invalid:8554/stream/cam01")
        with contextlib.redirect_stdout(log):
            assert reader._connect() is None
        os.write(2, b"end\n")  # proves stderr is the worker's own again
    finally:
        os.dup2(saved_stderr, 2)
        os.close(saved_stderr)
        os.close(write_fd)
        camera_feeds.cv2.VideoCapture = original_capture
        FakeCapture.attempts.clear()
    raw = os.read(read_fd, 4096)
    os.close(read_fd)
    assert raw == b"end\n", raw
    # The reason survives; the host, the port, the path and the sign-in pair do not.
    assert log.getvalue() == ("[feed] [tcp @ 0x14060b880] Connection to tcp://<redacted> "
                              "failed: Connection refused\n"), log.getvalue()


def main():
    check_failed_open_log_names_no_endpoint()
    original_capture = camera_feeds.cv2.VideoCapture
    camera_feeds.cv2.VideoCapture = FakeCapture
    try:
        hls = "https://example.invalid/live.m3u8"
        reader = camera_feeds.LiveFrameReader(
            "rtsp://offline/camera",
            fallback_url=hls,
            timestamp_url=hls,
        )
        cap = reader._connect()
        assert cap is not None
        assert FakeCapture.attempts == ["rtsp://offline/camera", hls]
        assert reader.transport == "hls"
        assert reader._anchor.master_url == hls

        FakeCapture.attempts.clear()
        reader = camera_feeds.LiveFrameReader(
            "rtsp://online/camera",
            fallback_url=hls,
            timestamp_url=hls,
        )
        cap = reader._connect()
        assert cap is not None
        assert FakeCapture.attempts == ["rtsp://online/camera"]
        assert reader.transport == "rtsp"
        assert reader._anchor.master_url == hls
    finally:
        camera_feeds.cv2.VideoCapture = original_capture

    print("PASS: LiveFrameReader prefers RTSP and falls back to HLS; a failed open logs no endpoint")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
