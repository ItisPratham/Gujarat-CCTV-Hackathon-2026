from urllib.parse import urljoin

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_session
from app.models.camera import Camera

router = APIRouter()

_M3U8_CONTENT_TYPES = ("mpegurl",)

# One persistent client per camera, reused across requests, so the
# `cookieCheck` cookie the gateway sets on the very first redirect is still
# present on every later request for that camera's media playlist and
# segments -- without it the gateway 302-loops back to the cookie check
# forever. A fresh browser session (page reload) reuses the same
# server-side client, which is fine: the cookie isn't per-viewer.
_clients: dict[str, httpx.AsyncClient] = {}
# LL-HLS parts here live for a fraction of a second (PART-TARGET~0.32s) --
# a DB round trip on every single part/segment request is latency this
# stream's live window can't spare. hls_url is effectively static per
# camera, so it's cached after the first lookup instead of re-queried.
_hls_url_cache: dict[str, str] = {}


def _client_for(camera_id: str) -> httpx.AsyncClient:
    client = _clients.get(camera_id)
    if client is None or client.is_closed:
        client = httpx.AsyncClient(follow_redirects=True, timeout=15.0)
        _clients[camera_id] = client
    return client


@router.get("/hls/{camera_id}/{filename:path}")
async def hls_proxy(
    camera_id: str,
    filename: str,
    request: Request,
    session: AsyncSession = Depends(get_session),
):
    """
    Relays HLS playlists and segments through the backend so the browser
    never makes a cross-origin request to the streaming gateway directly.

    This exists because the gateway's edge sends a duplicated
    `Access-Control-Allow-Origin` header (`*, *`) on every response --
    confirmed with `curl -v`, not a proxy artifact. That's malformed per the
    CORS spec, and every CORS-enforcing browser (Chrome/Firefox/Safari)
    rejects it outright, which silently breaks hls.js played from a
    browser. It does not affect the ANPR/person-counting workers: OpenCV
    and ffmpeg don't enforce CORS. Routing playback through this
    same-origin proxy means the browser never evaluates that header.
    """
    hls_url = _hls_url_cache.get(camera_id)
    if hls_url is None:
        result = await session.execute(select(Camera.hls_url).where(Camera.camera_id == camera_id))
        hls_url = result.scalar_one_or_none()
        if not hls_url:
            raise HTTPException(status_code=404, detail="Camera has no stream URL")
        _hls_url_cache[camera_id] = hls_url

    base = hls_url.rsplit("/", 1)[0] + "/"
    upstream_url = urljoin(base, filename)
    if request.url.query:
        upstream_url = f"{upstream_url}?{request.url.query}"

    client = _client_for(camera_id)
    try:
        upstream = await client.get(upstream_url)
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail=f"Upstream fetch failed: {exc}") from exc

    if upstream.status_code >= 400:
        raise HTTPException(status_code=502, detail=f"Upstream returned {upstream.status_code}")

    content_type = upstream.headers.get("content-type", "application/octet-stream")
    if filename.endswith(".m3u8") or any(t in content_type for t in _M3U8_CONTENT_TYPES):
        return Response(content=upstream.content, media_type="application/vnd.apple.mpegurl")
    return Response(content=upstream.content, media_type=content_type)
