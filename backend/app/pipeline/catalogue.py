"""Catalogue client for the Sentinel sandbox /api/ingest endpoint.

The catalogue is the contract: camera IDs, URLs, and availability all come
from here at request time. Never hardcode or reconstruct a stream URL.
"""

from dataclasses import dataclass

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


def _empty_to_none(value):
    if value in ("", 0, 0.0, None):
        return None
    return value


async def fetch_catalogue() -> list[CatalogueCamera]:
    settings = get_settings()
    async with httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.get(settings.sandbox_catalogue_url)
        resp.raise_for_status()
        data = resp.json()

    raw_cameras = data.get("cameras", data if isinstance(data, list) else [])
    cameras = []
    for raw in raw_cameras:
        cameras.append(
            CatalogueCamera(
                camera_id=str(raw["id"]),
                camera_number=int(raw["number"]),
                name=raw.get("name") or f"Camera {raw['number']}",
                location=raw.get("location") or "",
                codec=_empty_to_none(raw.get("codec")),
                live=bool(raw.get("live")),
                width=_empty_to_none(raw.get("width")),
                height=_empty_to_none(raw.get("height")),
                fps=_empty_to_none(raw.get("fps")),
                bitrate_kbps=_empty_to_none(raw.get("bitrate_kbps")),
                rtsp_url=raw.get("rtsp_url") or "",
                webrtc_url=raw.get("webrtc_url") or "",
                hls_url=_resolve_hls(raw.get("hls_live_url"), settings.sandbox_browser_base_url),
            )
        )
    return cameras
