#!/usr/bin/env python3
"""Fast offline checks of the HLS proxy: it only fetches a camera's own
stream, keeps complete playlists and keys briefly, streams segments, and
follows a camera whose stream address changes while the backend runs.

Run from the repository root:
    backend/.venv/bin/python backend/scripts/hls_proxy_path_test.py

No database, gateway, or running backend is required. The `filename` part of
`/api/hls/{camera_id}/{viewer}/{filename}` is caller-controlled, so this pins
down that it cannot reach another camera's directory, the gateway root, or
another host. `httpx.MockTransport` stands in for the gateway in the relay
checks.
"""

import asyncio
import sys
import time
from pathlib import Path
from types import SimpleNamespace

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi import HTTPException  # noqa: E402
from fastapi.responses import StreamingResponse  # noqa: E402

from app.routers import hls_proxy  # noqa: E402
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

    asyncio.run(relay_checks())
    print("PASS: HLS proxy paths stay inside the camera's stream and the keys it was given; "
          "complete playlists and keys are kept briefly, segments are streamed and never kept")
    return 0


VOD = '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="/enc.key"\n#EXTINF:6.0,\nseg00000.ts\n#EXT-X-ENDLIST\n'
LIVE = "#EXTM3U\n#EXTINF:6.0,\nseg00041.ts\n"
SEGMENT = b"\x47" * 4096


async def relay_checks() -> None:
    """The handler itself, against a stand-in gateway."""
    hits: list[str] = []
    order: list[str] = []
    refuse = False
    bodies: list["Lazy"] = []

    class Lazy(httpx.AsyncByteStream):
        """A body the gateway sends chunk by chunk, that knows how far it got."""

        def __init__(self):
            self.sent, self.closed = 0, False
            bodies.append(self)

        async def __aiter__(self):
            for _ in range(4):
                self.sent += 1
                yield SEGMENT[:1024]

        async def aclose(self):
            self.closed = True

    def gateway(request: httpx.Request) -> httpx.Response:
        hits.append(request.url.path)
        order.append("upstream")
        assert request.headers["user-agent"] == "TestBrowser/1", "the player's User-Agent goes upstream"
        if refuse:
            return httpx.Response(403, stream=Lazy())
        if request.url.path.endswith("slow.ts"):
            return httpx.Response(200, stream=Lazy(), headers={"content-type": "video/mp2t"})
        if request.url.path == "/signin.key":
            return httpx.Response(200, text="<html>sign in</html>", headers={"content-type": "text/html"})
        if request.url.path == "/live/cam-a/index.m3u8":
            return httpx.Response(200, text=VOD, headers={"content-type": "application/vnd.apple.mpegurl"})
        if request.url.path in ("/live/cam-b/index.m3u8", "/gov-camera-cam-b/index.m3u8"):
            return httpx.Response(200, text=LIVE, headers={"content-type": "application/vnd.apple.mpegurl"})
        if request.url.path == "/enc.key":
            return httpx.Response(200, content=b"k" * 16, headers={"content-type": "application/octet-stream"})
        return httpx.Response(200, content=SEGMENT, headers={"content-type": "video/mp2t"})

    class Session:
        async def close(self):
            order.append("db released")

    # What the registry holds for each camera. The handler reads it from the
    # row the authorisation check returns, on every request.
    sources: dict[str, str | None] = {"cam-a": HLS_URL, "cam-b": HLS_URL.replace("cam-a", "cam-b"), "cam-none": None}

    async def allow(_session, _auth, camera_id, *_args):
        return SimpleNamespace(hls_url=sources[camera_id])

    async def no_sign_in(*_args):
        raise AssertionError("an offline check must not sign in to the gateway")

    hls_proxy.get_authorised_camera = allow
    hls_proxy.sandbox_login = no_sign_in
    hls_proxy._client = httpx.AsyncClient(transport=httpx.MockTransport(gateway))
    hls_proxy._signed_in_at = time.time()
    # An idle proxy closes its client on the next request; a viewer already
    # on the books keeps the stand-in one.
    hls_proxy._last_used[("cam-a", "earlier")] = time.time()
    request = SimpleNamespace(url=SimpleNamespace(query=""), headers={"user-agent": "TestBrowser/1"})

    async def get(camera_id, viewer, filename):
        return await hls_proxy.hls_proxy(camera_id, viewer, filename, request, auth=None, session=Session())

    # A complete playlist is fetched once and rewritten per viewer.
    first = await get("cam-a", "v1", "index.m3u8")
    second = await get("cam-a", "v2", "index.m3u8")
    assert hits.count("/live/cam-a/index.m3u8") == 1, "a rebuild or second tile must not fetch the playlist again"
    assert b'URI="/api/hls/cam-a/v1/_abs/enc.key"' in first.body
    assert b'URI="/api/hls/cam-a/v2/_abs/enc.key"' in second.body, "a kept playlist is still rewritten for its viewer"
    assert order[:2] == ["db released", "upstream"], "the DB connection goes back before the gateway wait"

    # The key too, and only for a viewer whose playlist listed it.
    assert (await get("cam-a", "v1", "_abs/enc.key")).body == b"k" * 16
    assert (await get("cam-a", "v2", "_abs/enc.key")).body == b"k" * 16
    assert hits.count("/enc.key") == 1
    try:
        await get("cam-a", "never-saw-a-playlist", "_abs/enc.key")
    except HTTPException as exc:
        assert exc.status_code == 404
    else:
        raise AssertionError("a kept key must not skip the per-viewer check")

    # A live playlist is fetched every time.
    await get("cam-b", "v1", "index.m3u8")
    await get("cam-b", "v1", "index.m3u8")
    assert hits.count("/live/cam-b/index.m3u8") == 2, "a live playlist must never be kept"

    # A camera whose stream address changes between two requests (government
    # mode and demo mode do this) is fetched from the new address at once.
    sources["cam-b"] = "https://relay.example.invalid/gov-camera-cam-b/index.m3u8"
    await get("cam-b", "v1", "index.m3u8")
    assert hits[-1] == "/gov-camera-cam-b/index.m3u8", "the proxy must not remember a camera's old address"
    assert hits.count("/live/cam-b/index.m3u8") == 2
    await get("cam-b", "v1", "seg00042.ts")
    assert hits[-1] == "/gov-camera-cam-b/seg00042.ts", "segments follow the new address too"
    try:
        await get("cam-none", "v1", "index.m3u8")
    except HTTPException as exc:
        assert exc.status_code == 404
    else:
        raise AssertionError("a camera without a stream address has nothing to relay")

    # Segments are streamed through and never kept.
    for _ in range(2):
        segment = await get("cam-a", "v1", "seg00000.ts")
        assert isinstance(segment, StreamingResponse)
        assert b"".join([chunk async for chunk in segment.body_iterator]) == SEGMENT
    assert hits.count("/live/cam-a/seg00000.ts") == 2
    assert all(not url.endswith(".ts") for url in hls_proxy._static), "no segment may be held in memory"
    assert segment.headers["cache-control"] == "no-store", "the browser must not keep a segment either"

    # Streamed for real: the player has its first chunk before the gateway has
    # sent the rest, and a player that goes away ends the gateway download.
    slow = await get("cam-a", "v1", "slow.ts")
    assert await slow.body_iterator.__anext__() == SEGMENT[:1024]
    assert bodies[-1].sent == 1, "the proxy must not read a segment ahead of the player"
    await slow.body_iterator.aclose()
    assert bodies[-1].closed, "a player that leaves must close the gateway response"

    # A 200 that is not a key (this gateway has answered with a sign-in page)
    # passes through once and is never kept.
    hls_proxy._abs_uris[("cam-a", "v1")].add("/signin.key")
    for _ in range(2):
        assert b"sign in" in (await get("cam-a", "v1", "_abs/signin.key")).body
    assert hits.count("/signin.key") == 2

    # Kept entries run out.
    for url, (_, body, content_type, is_playlist) in list(hls_proxy._static.items()):
        hls_proxy._static[url] = (time.time() - 1, body, content_type, is_playlist)
    await get("cam-a", "v1", "index.m3u8")
    assert hits.count("/live/cam-a/index.m3u8") == 2

    # A refused session is still a 502 that drops the session.
    refuse = True
    hls_proxy._signed_in_at -= hls_proxy._RESIGN_INTERVAL + 1
    client = hls_proxy._client
    try:
        await get("cam-a", "v1", "seg00001.ts")
    except HTTPException as exc:
        assert exc.status_code == 502
    else:
        raise AssertionError("a refused segment must not be relayed")
    assert hls_proxy._client is None, "a refused session is forgotten so the next request signs in again"
    assert bodies[-1].closed, "a refused response is closed too"
    await client.aclose()


if __name__ == "__main__":
    raise SystemExit(main())
