#!/usr/bin/env python3
"""Fast offline checks that the HLS proxy only fetches a camera's own stream.

Run from the repository root:
    backend/.venv/bin/python backend/scripts/hls_proxy_path_test.py

No database, gateway, or running backend is required. The `filename` part of
`/api/hls/{camera_id}/{viewer}/{filename}` is caller-controlled, so this pins
down that it cannot reach another camera's directory, the gateway root, or
another host.
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.routers.hls_proxy import (  # noqa: E402
    _ABSOLUTE_URI_RE,
    _rewrite_absolute_uris,
    _upstream_url,
)

HLS_URL = "https://media.example.invalid/live/cam-a/index.m3u8"
BASE = "https://media.example.invalid/live/cam-a/"


def main() -> int:
    no_keys: set[str] = set()

    # Ordinary playback: master, child playlist, segments in a subdirectory.
    assert _upstream_url(HLS_URL, "index.m3u8", no_keys) == BASE + "index.m3u8"
    assert _upstream_url(HLS_URL, "video1_stream.m3u8", no_keys) == BASE + "video1_stream.m3u8"
    assert _upstream_url(HLS_URL, "stream_0/seg00012.ts", no_keys) == BASE + "stream_0/seg00012.ts"
    assert _upstream_url(HLS_URL, "_absolutely.ts", no_keys) == BASE + "_absolutely.ts", (
        "the marker needs its slash; a name that merely starts with it is an ordinary file"
    )

    # Leaving the camera's directory.
    for escape in (
        "../cam-b/index.m3u8",
        "stream_0/../../cam-b/index.m3u8",
        "..",
        "../../cameras.json",
    ):
        assert _upstream_url(HLS_URL, escape, no_keys) is None, f"{escape!r} must not leave the camera"

    # Leaving the gateway.
    for foreign in (
        "https://elsewhere.example.invalid/x.m3u8",
        "//elsewhere.example.invalid/x.m3u8",
        "http://127.0.0.1:8000/api/cameras",
        "ftp:x",
    ):
        assert _upstream_url(HLS_URL, foreign, no_keys) is None, f"{foreign!r} must not change host"

    # What survives one round of percent-decoding by the server.
    for smuggled in ("%2e%2e/cam-b/index.m3u8", "..%2fcam-b/index.m3u8", "..\\cam-b\\index.m3u8"):
        assert _upstream_url(HLS_URL, smuggled, no_keys) is None, f"{smuggled!r} must be refused"

    # Absolute-path URIs: only the ones this proxy rewrote for this viewer.
    playlist = '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="/enc.key?v=2",IV=0x01\n#EXTINF:2.0,\nseg00001.ts\n'
    rewritten = _rewrite_absolute_uris(playlist, "cam-a", "v1")
    assert 'URI="/api/hls/cam-a/v1/_abs/enc.key?v=2"' in rewritten
    keys = {uri.split("?", 1)[0] for uri in _ABSOLUTE_URI_RE.findall(playlist)}
    assert keys == {"/enc.key"}
    assert _upstream_url(HLS_URL, "_abs/enc.key", keys) == "https://media.example.invalid/enc.key"
    assert _upstream_url(HLS_URL, "_abs/enc.key", no_keys) is None, "a viewer never given the key cannot ask for it"
    for other in ("_abs/cameras.json", "_abs/live/cam-b/index.m3u8", "_abs//elsewhere.example.invalid/enc.key"):
        assert _upstream_url(HLS_URL, other, keys) is None, f"{other!r} was never in this viewer's playlist"

    print("PASS: HLS proxy paths stay inside the camera's stream and the keys it was given")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
