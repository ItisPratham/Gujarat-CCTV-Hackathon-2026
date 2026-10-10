"""Catalogue client for the Sentinel sandbox /api/ingest endpoint.

The catalogue is the contract: camera IDs, URLs, and availability all come
from here at request time. Never hardcode or reconstruct a stream URL --
the one exception is the 2026-09-01 integrator's-guide sandbox
(parse_gov_feed_catalogue below), whose own catalogue deliberately carries
only {id, name} and documents RTSP/WHEP/HLS as fixed URL templates keyed
on that id; constructing them here is following that contract, not
bypassing it.
"""

import html
import re
from dataclasses import dataclass
from urllib.parse import quote, urlparse

import httpx

from app.config import get_settings


@dataclass(frozen=True)
class CatalogueCamera:
    camera_id: str
    camera_number: int
    name: str
    location: str
    codec: str | None
    live: bool
    width: int | None
    height: int | None
    fps: float | None
    bitrate_kbps: int | None
    rtsp_url: str
    webrtc_url: str
    hls_url: str  # resolved to an absolute URL


def _resolve_hls(path_or_url: str | None, browser_base_url: str) -> str:
    if not path_or_url:
        return ""
    if path_or_url.startswith("http://") or path_or_url.startswith("https://"):
        return path_or_url
    return f"{browser_base_url}{path_or_url}"


def _text(value) -> str | None:
    """A catalogue string, or None when the entry carries none (absent,
    blank, or not a string)."""
    return (value.strip() or None) if isinstance(value, str) else None


def _positive(value, cast):
    """A catalogue number as `cast` (int or float), or None when the entry
    carries none: absent, empty, zero, negative, or not a number. The
    registry columns are typed, so a wrong type must not reach the sync."""
    if isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return cast(number) if 0 < number < float("inf") else None


def parse_sentinel_default(data: dict | list, browser_base_url: str) -> list[CatalogueCamera]:
    """Parses the one catalogue JSON shape this project has seen (see
    docs/model1-build-spec.md's schema table). Split out from the HTTP fetch
    below so both the original single-source sync and the newer named
    catalogue_sources adapter registry (app/pipeline/catalogue_sources.py)
    share this one proven-correct parser instead of duplicating it."""
    raw_cameras = data.get("cameras", data if isinstance(data, list) else []) if isinstance(data, dict) else data
    cameras = []
    for raw in raw_cameras:
        cameras.append(
            CatalogueCamera(
                camera_id=str(raw["id"]),
                camera_number=int(raw["number"]),
                name=raw.get("name") or f"Camera {raw['number']}",
                location=raw.get("location") or "",
                codec=_text(raw.get("codec")),
                live=bool(raw.get("live")),
                width=_positive(raw.get("width"), int),
                height=_positive(raw.get("height"), int),
                fps=_positive(raw.get("fps"), float),
                bitrate_kbps=_positive(raw.get("bitrate_kbps"), int),
                rtsp_url=raw.get("rtsp_url") or "",
                webrtc_url=raw.get("webrtc_url") or "",
                hls_url=_resolve_hls(raw.get("hls_live_url"), browser_base_url),
            )
        )
    return cameras


_GOV_FEED_ID_RE = re.compile(r"^cam(\d+)$")


def parse_gov_feed_catalogue(data: list[dict], settings) -> list[CatalogueCamera]:
    """The 2026-09-01 integrator's-guide sandbox: each entry is only
    ``{"id": "cam01", "name": "01 Chiman bhai Bridge"}`` -- no per-camera
    media URLs, no sequential/unique number in `name` (several cameras
    share a leading number, and at least one has none at all -- confirmed
    against the real 30-camera response, not assumed). `camera_number` is
    therefore taken from the id's own numeric suffix, which the guide
    documents as stable (`cam01`..`cam30`) and every observed row matched.

    Every property an entry does carry is read: `codec`, `width`, `height`,
    `fps`, `bitrate_kbps`, `live` and `location`, under the field names the
    earlier catalogue used (parse_sentinel_default above). One that is
    absent or of the wrong type stays None, and the stream probe derives it
    (app/pipeline/probe.py). `live` defaults to True and `location` to the
    name, as before.

    Stream URLs: the camera id comes from the catalogue, and nothing else
    about a URL does. The path templates (`/stream/<id>` for RTSP,
    `/stream/<id>/whep` for WHEP, `/<id>/index.m3u8` for HLS) come from the
    integrator's guide, and the hosts and ports from settings. No camera id
    is written in this code.

    RTSP and WHEP are served directly off `sandbox_stream_host`. They took
    no credentials on 2026-09-01; since 2026-10-08 RTSP answers 401 without
    the sign-in pair, which sandbox_rtsp_url() below adds when a URL is
    used. The URL stored here stays bare. HLS stays on the CDN/browser host and
    needs the session cookie `fetch_catalogue` already obtained to fetch
    even the catalogue itself -- so unlike RTSP, playback of this hls_url
    outside an already-authenticated client (i.e. hls_proxy.py) will fail.
    """
    cameras = []
    for raw in data:
        camera_id = str(raw["id"])
        match = _GOV_FEED_ID_RE.match(camera_id)
        camera_number = int(match.group(1)) if match else 0
        rtsp_url = (
            f"rtsp://{settings.sandbox_stream_host}:{settings.sandbox_rtsp_port}/stream/{camera_id}"
            if settings.sandbox_stream_host else ""
        )
        webrtc_url = (
            f"http://{settings.sandbox_stream_host}:{settings.sandbox_webrtc_port}/stream/{camera_id}/whep"
            if settings.sandbox_stream_host else ""
        )
        cameras.append(
            CatalogueCamera(
                camera_id=camera_id,
                camera_number=camera_number,
                name=raw.get("name") or camera_id,
                location=_text(raw.get("location")) or raw.get("name") or "",
                codec=_text(raw.get("codec")),
                live=raw["live"] if isinstance(raw.get("live"), bool) else True,
                width=_positive(raw.get("width"), int),
                height=_positive(raw.get("height"), int),
                fps=_positive(raw.get("fps"), float),
                bitrate_kbps=_positive(raw.get("bitrate_kbps"), int),
                rtsp_url=rtsp_url,
                webrtc_url=webrtc_url,
                hls_url=f"{settings.sandbox_browser_base_url}/{camera_id}/index.m3u8",
            )
        )
    return cameras


def sandbox_rtsp_url(url: str, settings=None) -> str:
    """`url` with the sandbox sign-in pair as RTSP userinfo, when it points at
    the sandbox stream host. The gateway answers 401 without it (seen
    2026-10-08; it took no credentials on 2026-09-01).

    Called where a URL is handed to ffmpeg, ffprobe or a worker, and never
    stored: the registry, exports and API responses keep the bare URL. Any
    other camera's URL, and one that already names a user, comes back
    unchanged.
    """
    settings = settings or get_settings()
    parts = urlparse(url)
    email, password = settings.sandbox_access_email, settings.sandbox_access_password
    if not (email and password and settings.sandbox_stream_host):
        return url
    if parts.hostname != settings.sandbox_stream_host.lower() or parts.username:
        return url
    return parts._replace(netloc=f"{quote(email, safe='')}:{quote(password, safe='')}@{parts.netloc}").geturl()


def parse_catalogue_response(resp: httpx.Response, parser, *parser_args) -> list[CatalogueCamera]:
    """Decode a fetched catalogue and run `parser` over it. A body that is
    not JSON (an HTML error or sign-in page, an empty 200) or not the shape
    the parser expects is an upstream failure like a timeout or a 5xx, so
    it is raised as an httpx error: both sync routes already turn those
    into a 502 instead of an opaque 500 of our own."""
    resp.raise_for_status()
    try:
        return parser(resp.json(), *parser_args)
    except (ValueError, LookupError, TypeError, AttributeError) as exc:
        raise httpx.DecodingError(
            f"catalogue response is not the expected JSON "
            f"(content-type {resp.headers.get('content-type')!r}; {type(exc).__name__}: {exc})",
            request=resp.request,
        ) from exc


# The sandbox's sign-in page, recognised by its own form (read off the live
# page 2026-10-07: <form method="POST" action="/auth/login"> with the fields
# `email` and `password`). A rejected sign-in answers 200 with this page
# again, so the status code alone cannot tell it from an accepted one.
# ponytail: recognises one rejection shape. A sandbox that says no some
# other way (a JSON error body, a different page) still passes as signed in
# and shows up later as the catalogue's "not the expected JSON" 502; add
# that shape here when one is seen.
_SIGN_IN_FORM_RE = re.compile(r"""<form\b[^>]*\baction\s*=\s*["']?[^"'\s>]*/auth/login""", re.IGNORECASE)


async def sandbox_login(client: httpx.AsyncClient, settings) -> None:
    """Authenticates `client` against the sandbox's password-gated session
    (see Settings.sandbox_access_password's docstring) -- a no-op, not an
    error, when no password is configured, so a no-auth sandbox is
    unaffected. The resulting cookie lives on `client` itself; callers
    that need it for more than one request (fetch_catalogue, hls_proxy)
    just keep reusing the same client rather than re-authenticating.

    A sign-in the sandbox did not accept is raised as an httpx error, like
    any other upstream failure, with a message that carries neither the URL
    nor a credential: it is relayed to the caller in a 502."""
    if not settings.sandbox_access_password:
        return
    data = {"password": settings.sandbox_access_password}
    if settings.sandbox_access_email:
        data["email"] = settings.sandbox_access_email
    resp = await client.post(f"{settings.sandbox_browser_base_url}/auth/login", data=data)
    # Unescaped first: the form was read through an HTML parser, so that is
    # the only spelling of its action known to be right. An accepted sign-in
    # answers with a redirect, so on a client that does not follow redirects
    # a 3xx is a success unless it points back at the sign-in page.
    if (
        resp.is_error
        or "/auth/login" in resp.headers.get("location", "")
        or _SIGN_IN_FORM_RE.search(html.unescape(resp.text))
    ):
        raise httpx.HTTPStatusError(
            f"sandbox sign-in was rejected (HTTP {resp.status_code}); "
            "check SANDBOX_ACCESS_EMAIL / SANDBOX_ACCESS_PASSWORD",
            request=resp.request,
            response=resp,
        )


async def fetch_catalogue() -> list[CatalogueCamera]:
    settings = get_settings()
    async with httpx.AsyncClient(timeout=15.0, follow_redirects=True) as client:
        await sandbox_login(client, settings)
        resp = await client.get(settings.sandbox_catalogue_url)
    if settings.sandbox_stream_host:
        return parse_catalogue_response(resp, parse_gov_feed_catalogue, settings)
    return parse_catalogue_response(resp, parse_sentinel_default, settings.sandbox_browser_base_url)
