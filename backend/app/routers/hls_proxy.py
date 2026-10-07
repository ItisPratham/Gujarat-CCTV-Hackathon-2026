import asyncio
import re
import time
from urllib.parse import urljoin, urlparse

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth_service import AuthContext, get_authorised_camera, get_current_auth
from app.config import get_settings
from app.db import get_session
from app.models.camera import Camera
from app.pipeline.catalogue import sandbox_login

router = APIRouter()

_M3U8_CONTENT_TYPES = ("mpegurl",)

# One upstream session for the whole proxy. This used to be a client, and
# so a sign-in, per (camera, viewer), because the gateway tracked a live
# playback position per session. As seen 2026-10-07 it allows one session
# per IP and answers 403 "one session per IP" to media requests on any
# other, so every tile's sign-in evicted the other tiles'. Its playlists are
# now complete lists (#EXT-X-ENDLIST), so there is no per-session position
# left for viewers to fight over.
_client: httpx.AsyncClient | None = None
_client_lock = asyncio.Lock()
_signed_in_at = 0.0
_RESIGN_INTERVAL = 10.0
_UPSTREAM_TIMEOUT = 15.0
# Last request per (camera, viewer): what a viewer was allowed to ask for
# (_abs_uris) is forgotten when it goes idle, and the session is closed when
# no viewer is left.
_last_used: dict[tuple[str, str], float] = {}

# hls_url is effectively static per camera and this endpoint is hit for
# every segment, so a DB round trip per request is latency the live window
# can't spare.
_hls_url_cache: dict[str, str] = {}

_CLIENT_IDLE_TIMEOUT = 120.0

# Matches an HLS tag attribute like URI="/enc.key" whose value is an
# *absolute* path. A relative reference (e.g. "seg00000.ts") already
# resolves correctly against wherever the player fetched the m3u8 from --
# this proxy's own URL -- so it needs no rewriting. An absolute one
# (confirmed live: the AES-128 key on the 2026-09-01 government sandbox
# is referenced as URI="/enc.key") resolves against the *page's* origin
# per the HLS/URI spec, not the playlist's directory, so hls.js would
# fetch it from this app's own frontend origin instead of the upstream --
# never proxied, never authenticated, decryption fails silently and every
# segment reads as "invalid data" even though the segment fetch itself
# succeeded. Rewriting it to route through this same per-camera-viewer
# proxy path is the fix.
_ABSOLUTE_URI_RE = re.compile(r'URI="(/[^"]*)"')

# Reserved path segment marking a rewritten absolute-path URI so the route
# handler below can tell it apart from an ordinary (relative) segment/
# sub-playlist filename -- an absolute path like /enc.key must resolve
# against the upstream's own scheme+host root, not against this camera's
# segment directory the way a bare "seg00000.ts" does.
_ABS_MARKER = "_abs"


# The absolute-path URIs this proxy has rewritten into a playlist for each
# (camera, viewer). An "_abs/..." request is honoured only for one of these:
# the gateway's root also serves every other camera and the catalogue, so
# without the list the marker would let a viewer of one camera read them all.
# ponytail: grows for the life of a viewer session, which is fine for one
# static key path; cap it if a gateway ever rotates key paths per segment.
_abs_uris: dict[tuple[str, str], set[str]] = {}


def _rewrite_absolute_uris(playlist_text: str, camera_id: str, viewer: str) -> str:
    prefix = f"/api/hls/{camera_id}/{viewer}/{_ABS_MARKER}"
    return _ABSOLUTE_URI_RE.sub(lambda m: f'URI="{prefix}{m.group(1)}"', playlist_text)


def _upstream_url(hls_url: str, filename: str, abs_uris: set[str]) -> str | None:
    """Where one proxied path is fetched from, or None when it is not part of
    this camera's stream.

    `filename` comes straight from the request. Unchecked, a viewer of one
    camera could ask for `../<another camera>/index.m3u8`, or for a full URL,
    and the backend would fetch it with its own gateway session.
    """
    # The server has already percent-decoded the path once. A "%" or a
    # backslash still present can only be a dot segment smuggled past the
    # checks below for the gateway to normalise instead.
    if "%" in filename or "\\" in filename:
        return None
    if filename.startswith(f"{_ABS_MARKER}/"):
        # A rewritten absolute-path URI (see _rewrite_absolute_uris) --
        # resolve against the upstream's own scheme+host root, matching
        # where the original, unrewritten URI="/..." would have resolved
        # on the upstream itself.
        path = filename[len(_ABS_MARKER):]
        if path not in abs_uris:
            return None
        parsed = urlparse(hls_url)
        return f"{parsed.scheme}://{parsed.netloc}{path}"
    base = hls_url.rsplit("/", 1)[0] + "/"
    # urljoin collapses dot segments and lets an absolute URL replace the
    # base outright, so anything that leaves this camera's directory no
    # longer starts with it.
    upstream_url = urljoin(base, filename)
    return upstream_url if upstream_url.startswith(base) else None


async def _reap_idle_clients() -> None:
    """Forget viewers that have gone away, and close the upstream session
    once none is left. An open session is a held gateway connection
    (GOV-ING-012), so it must not outlive the players it serves."""
    global _client
    now = time.time()
    for key in [k for k, seen in _last_used.items() if now - seen > _CLIENT_IDLE_TIMEOUT]:
        _last_used.pop(key, None)
        _abs_uris.pop(key, None)
    if not _last_used and _client is not None:
        client, _client = _client, None
        if not client.is_closed:
            await client.aclose()


async def _upstream_client() -> httpx.AsyncClient:
    """The one signed-in upstream client, created on first use."""
    global _client, _signed_in_at
    async with _client_lock:
        if _client is None or _client.is_closed:
            client = httpx.AsyncClient(follow_redirects=True, timeout=_UPSTREAM_TIMEOUT)
            # A no-op when the configured sandbox doesn't gate HLS behind a
            # login (see sandbox_login's own docstring).
            try:
                await sandbox_login(client, get_settings())
            except httpx.HTTPError as exc:
                # Closed and never kept. A client the gateway gave no session
                # would otherwise be reused, and every playlist it fetched
                # would be reported below as "session expired", which is the
                # wrong cause: the session never existed.
                # ponytail: no backoff of our own, so each player request
                # signs in again until the credentials are fixed. Remember
                # the failure for a few seconds here if the sandbox ever
                # rate-limits sign-in.
                await client.aclose()
                raise HTTPException(status_code=502, detail=f"Upstream sign-in failed: {exc}") from exc
            _client, _signed_in_at = client, time.time()
        return _client


async def _forget_session(client: httpx.AsyncClient) -> None:
    """Drop a session the gateway no longer honours, so the next request
    signs in again. Something else signing in from this IP (a catalogue
    sync, a worker) takes the one session the gateway allows."""
    global _client
    # ponytail: at most one fresh sign-in per _RESIGN_INTERVAL, so two
    # consumers on one IP trade the session slowly rather than on every
    # request. They still cannot both stream; give them one shared session
    # if that is ever needed.
    if _client is client and time.time() - _signed_in_at > _RESIGN_INTERVAL:
        _client = None
        # Closed once its timeout has passed, not now: closing it here would
        # fail every request still in flight on it in the same instant.
        asyncio.get_running_loop().call_later(_UPSTREAM_TIMEOUT + 5, asyncio.ensure_future, client.aclose())


@router.get("/hls/{camera_id}/{viewer}/{filename:path}")
async def hls_proxy(
    camera_id: str,
    viewer: str,
    filename: str,
    request: Request,
    auth: AuthContext = Depends(get_current_auth),
    session: AsyncSession = Depends(get_session),
):
    """Relays HLS playlists and segments through the backend so the browser
    never makes a cross-origin request to the streaming gateway directly.

    This exists because the gateway's edge sends a duplicated
    `Access-Control-Allow-Origin` header (`*, *`) on every response --
    confirmed with `curl -v`, not a proxy artifact. That's malformed per the
    CORS spec, and every CORS-enforcing browser rejects it outright, which
    silently breaks hls.js playback from a browser. It does not affect the
    ANPR/person workers: OpenCV and ffmpeg don't enforce CORS.

    `viewer` is an opaque per-player token and is deliberately part of the
    path, not the query: HLS child playlists and segments are referenced by
    relative URL, so a path prefix is inherited automatically while a query
    parameter would be dropped the moment the master playlist points at
    `video1_stream.m3u8?session=...`.
    """
    await get_authorised_camera(session, auth, camera_id, "viewer")
    hls_url = _hls_url_cache.get(camera_id)
    if hls_url is None:
        result = await session.execute(select(Camera.hls_url).where(Camera.camera_id == camera_id))
        hls_url = result.scalar_one_or_none()
        if not hls_url:
            raise HTTPException(status_code=404, detail="Camera has no stream URL")
        _hls_url_cache[camera_id] = hls_url

    upstream_url = _upstream_url(hls_url, filename, _abs_uris.get((camera_id, viewer), set()))
    if upstream_url is None:
        raise HTTPException(status_code=404, detail="Not part of this camera's stream")
    if request.url.query:
        upstream_url = f"{upstream_url}?{request.url.query}"

    await _reap_idle_clients()
    _last_used[(camera_id, viewer)] = time.time()
    client = await _upstream_client()
    # The gateway answers 403 "browser required" to httpx's own User-Agent
    # (seen 2026-10-07). This request is made for the viewer's player, so it
    # carries that browser's User-Agent.
    user_agent = request.headers.get("user-agent")
    try:
        upstream = await client.get(upstream_url, headers={"User-Agent": user_agent} if user_agent else None)
    except httpx.HTTPError as exc:
        # A timeout has an empty message; name the error so the detail says which.
        raise HTTPException(status_code=502, detail=f"Upstream fetch failed: {type(exc).__name__} {exc}".rstrip()) from exc

    if upstream.status_code >= 400:
        if upstream.status_code in (401, 403):
            await _forget_session(client)
        raise HTTPException(status_code=502, detail=f"Upstream returned {upstream.status_code}")

    content_type = upstream.headers.get("content-type", "application/octet-stream")
    if filename.endswith(".m3u8") or any(t in content_type for t in _M3U8_CONTENT_TYPES):
        # An empty media playlist is how this gateway signals a dead session.
        # Reported as 503 rather than passed through as a valid-but-empty
        # playlist, so the client can tell "session expired, reconnect" apart
        # from "playlist fetched fine".
        if "#EXTINF" not in upstream.text and "#EXT-X-STREAM-INF" not in upstream.text:
            await _forget_session(client)
            raise HTTPException(status_code=503, detail="Upstream playlist is empty (session expired)")
        _abs_uris.setdefault((camera_id, viewer), set()).update(
            uri.split("?", 1)[0] for uri in _ABSOLUTE_URI_RE.findall(upstream.text)
        )
        rewritten = _rewrite_absolute_uris(upstream.text, camera_id, viewer)
        return Response(
            content=rewritten,
            media_type="application/vnd.apple.mpegurl",
            headers={"Cache-Control": "no-store"},
        )
    return Response(content=upstream.content, media_type=content_type)
