#!/usr/bin/env python3
"""Time the sandbox gateway itself, with this application out of the path.

Run it before changing code for a slow or stalling video wall: it says
whether the gateway or this application is the slow side.

Run from the repository root. Close the backend's video wall first for `hls`,
because signing in takes the one session the gateway allows this IP, and
stop ANPR workers and relays first for `rtsp`, because their streams count
towards what the gateway will give one client:
    backend/.venv/bin/python backend/scripts/gateway_timing.py web
    backend/.venv/bin/python backend/scripts/gateway_timing.py hls 1 3 6
    backend/.venv/bin/python backend/scripts/gateway_timing.py rtsp 1 3 6

Cameras come from the registry (run a catalogue sync first); the numbers
after the mode are how many to open at once, one step each. It prints
timings and sizes only, never a URL, host, or credential, and keeps nothing:
media bytes are counted and dropped. A step is capped at 6 cameras, the most
that ran clean on 2026-10-08; twelve RTSP streams from one client slowed the
gateway for minutes.

How to read it is in docs/handoffs/camera-scale-50.md.
"""

import asyncio
import os
import re
import statistics
import sys
import time
from collections import Counter
from pathlib import Path
from urllib.parse import urljoin, urlparse

import httpx

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))
os.chdir(BACKEND)  # Settings reads .env from the working directory

from sqlalchemy import select  # noqa: E402

from app.config import get_settings  # noqa: E402
from app.db import async_session  # noqa: E402
from app.models.camera import Camera  # noqa: E402
from app.pipeline.catalogue import sandbox_login, sandbox_rtsp_url  # noqa: E402

MAX_CAMERAS = 6
RTSP_SECONDS = 8
SEGMENTS_PER_CAMERA = 2
# The gateway serves HLS to a browser User-Agent only.
BROWSER_UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36"
)
settings = get_settings()
# Phrases in ffmpeg's error output, first match wins. A 401 on 2026-10-10 was the
# account's watch-time cooldown, not a changed password (docs/sandbox-access.md).
REASONS = [
    ("401 Unauthorized", "401 refused: watch-time cooldown, or a wrong sign-in pair"),
    ("403 Forbidden", "403 refused"),
    ("404 Not Found", "404 no such stream"),
    ("Connection refused", "connection refused"),
    ("timed out", "network timeout"),
    ("Connection reset", "gateway closed the connection"),
    ("End of file", "gateway closed the connection"),
]


def med(values):
    return statistics.median(values) if values else 0.0


async def sandbox_cameras(column, host):
    """(camera_id, url) for registry cameras whose stream lives on the sandbox."""
    async with async_session() as session:
        rows = (await session.execute(select(Camera.camera_id, column).order_by(Camera.camera_id))).all()
    found = [(cid, url) for cid, url in rows if url and urlparse(url).hostname == host]
    if not found:
        sys.exit("No sandbox cameras in the registry. Run a catalogue sync first.")
    return found


def why(failed):
    return ", ".join(f"{n} x {reason}" for reason, n in failed.most_common())


def pick(cameras, offset, count):
    """`count` cameras starting at `offset`, wrapping round the registry."""
    chosen = (cameras[offset:] + cameras[:offset])[:count]
    if len(chosen) < count:
        print(f"\nasked for {count} cameras, the registry has {len(chosen)}")
    return chosen


async def web():
    """Is the web host slow before any video is involved?"""
    base = settings.sandbox_browser_base_url
    parts = urlparse(base)
    started = time.perf_counter()
    try:
        _, writer = await asyncio.wait_for(
            asyncio.open_connection(parts.hostname, parts.port or (443 if parts.scheme == "https" else 80)), 10
        )
    except (OSError, asyncio.TimeoutError) as exc:
        # The exception text names the address, so only its type is shown.
        print(f"TCP connect failed: {type(exc).__name__}")
        return
    print(f"TCP connect: {time.perf_counter() - started:.2f}s")
    writer.close()
    for attempt in range(3):
        async with httpx.AsyncClient(timeout=60.0, headers={"User-Agent": BROWSER_UA}) as client:
            started = time.perf_counter()
            try:
                resp = await client.get(f"{base}/auth/login")
                print(f"sign-in page {attempt + 1}: HTTP {resp.status_code}, {len(resp.content)} bytes "
                      f"in {time.perf_counter() - started:.2f}s")
            except httpx.HTTPError as exc:
                print(f"sign-in page {attempt + 1}: {type(exc).__name__} after {time.perf_counter() - started:.2f}s")
    print("Under 1s is healthy. Seconds here, with a fast connect, is the gateway's own server.")


async def hls(steps):
    """Playlist, key and first segments per camera, straight from the gateway."""
    cameras = await sandbox_cameras(Camera.hls_url, urlparse(settings.sandbox_browser_base_url).hostname)
    limits = httpx.Limits(max_connections=64, max_keepalive_connections=64)
    async with httpx.AsyncClient(follow_redirects=True, timeout=90.0, limits=limits,
                                 headers={"User-Agent": BROWSER_UA}) as client:
        started = time.perf_counter()
        await sandbox_login(client, settings)
        print(f"sign-in: {time.perf_counter() - started:.1f}s")

        async def fetch(url):
            started, size, first = time.perf_counter(), 0, None
            try:
                async with client.stream("GET", url) as resp:
                    async for chunk in resp.aiter_bytes():
                        first = first or time.perf_counter() - started
                        size += len(chunk)
                    status = resp.status_code
            except httpx.HTTPError as exc:
                status = type(exc).__name__
            return {"status": status, "first": first or 0.0, "s": time.perf_counter() - started, "bytes": size}

        async def camera(url):
            started = time.perf_counter()
            try:
                resp = await client.get(url)
            except httpx.HTTPError as exc:
                return {"status": type(exc).__name__, "playlist_s": time.perf_counter() - started, "segments": []}
            text, url = resp.text, str(resp.url)
            if "#EXT-X-STREAM-INF" in text:  # a master playlist: follow its first variant
                variant = next(line for line in text.splitlines() if line and not line.startswith("#"))
                resp = await client.get(urljoin(url, variant))
                text, url = resp.text, str(resp.url)
            info = {"status": resp.status_code, "playlist_s": time.perf_counter() - started, "segments": [],
                    "durations": [float(d) for d in re.findall(r"#EXTINF:([0-9.]+)", text)]}
            if resp.status_code != 200 or not info["durations"]:
                return info  # an error page has no segments to time
            names = [line for line in text.splitlines() if line and not line.startswith("#")][:SEGMENTS_PER_CAMERA]
            key = re.search(r'#EXT-X-KEY:[^\n]*URI="([^"]+)"', text)
            jobs = [fetch(urljoin(url, name)) for name in names]
            if key:
                jobs.append(fetch(urljoin(url, key.group(1))))
            done = await asyncio.gather(*jobs)
            info["segments"] = done[:len(names)]
            info["first_frame_s"] = time.perf_counter() - started
            return info

        offset = 0
        for count in steps:
            chosen = pick(cameras, offset, count)
            offset += count
            started = time.perf_counter()
            infos = await asyncio.gather(*(camera(url) for _, url in chosen))
            wall = time.perf_counter() - started
            if not any(info["status"] == 200 and info.get("durations") for info in infos):
                print(f"\n{len(chosen)} camera(s): REFUSED, playlists answered "
                      f"{sorted({str(i['status']) for i in infos})} with no segments listed. "
                      "Something else holds the gateway session, or the sign-in is wrong. Not a speed result.")
                break
            segments = [s for info in infos for s in info["segments"]]
            good = [s for s in segments if s["status"] == 200 and s["bytes"]]
            duration = med([d for info in infos for d in info.get("durations", [])]) or 1.0
            total_mbps = sum(s["bytes"] for s in good) * 8 / wall / 1e6
            ratio = med([s["s"] for s in good]) / duration
            print(f"\n{len(chosen)} camera(s): playlists {sorted({str(i['status']) for i in infos})}, "
                  f"segments ok {len(good)}/{len(segments)}")
            print(f"  playlist median {med([i['playlist_s'] for i in infos]):.1f}s, "
                  f"segment first byte median {med([s['first'] for s in good]):.1f}s")
            print(f"  one {duration:.0f}s segment took a median of {med([s['s'] for s in good]):.1f}s "
                  f"(x{ratio:.1f} of its length), worst {max([s['s'] for s in good] or [0]):.1f}s")
            print(f"  time to a first frame median {med([i['first_frame_s'] for i in infos if 'first_frame_s' in i]):.1f}s, "
                  f"gateway delivered {total_mbps:.2f} Mbps in total")
            print("  " + ("OK: segments arrive faster than they play." if good and ratio < 1 else
                          "TOO SLOW: the gateway cannot feed this many tiles without stalling."))
            await asyncio.sleep(3)


async def rtsp(steps):
    """Open N cameras over RTSP/TCP at once and copy the stream to nowhere."""
    cameras = await sandbox_cameras(Camera.rtsp_url, settings.sandbox_stream_host)

    async def pull(url):
        started = time.perf_counter()
        proc = await asyncio.create_subprocess_exec(
            "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-rtsp_transport", "tcp",
            "-i", sandbox_rtsp_url(url), "-map", "0:v:0", "-an", "-t", str(RTSP_SECONDS),
            "-c", "copy", "-f", "mpegts", "pipe:1",
            # stderr can name the endpoint, so it is only matched against REASONS, never shown.
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
        )
        size, first, timed_out = 0, None, False
        errors = asyncio.create_task(proc.stderr.read())

        async def drain():
            nonlocal size, first
            while chunk := await proc.stdout.read(65536):
                first = first or time.perf_counter()
                size += len(chunk)

        try:
            await asyncio.wait_for(drain(), timeout=RTSP_SECONDS * 4 + 20)
        except asyncio.TimeoutError:
            proc.kill()
            timed_out = True
        code = await proc.wait()
        media_s = (time.perf_counter() - first) if first else None
        text = (await errors).decode(errors="replace")
        reason = None  # a stream that ran its length needs none, whatever ffmpeg warned
        if not first or media_s <= RTSP_SECONDS * 0.5:
            reason = next((label for needle, label in REASONS if needle in text), None) or (
                "no data within the time limit" if timed_out else
                f"ffmpeg exit {code}" if code else "stream ended early")
        return {"bytes": size, "first": (first - started) if first else None, "media_s": media_s, "reason": reason}

    offset = 0
    for count in steps:
        chosen = pick(cameras, offset, count)
        offset += count
        results = await asyncio.gather(*(pull(url) for _, url in chosen))
        failed = Counter(r["reason"] for r in results if r["reason"])
        if not any(r["first"] for r in results):
            print(f"\n{len(chosen)} stream(s): none opened ({why(failed)}). Not a speed result.")
            break
        # A stream that opened but ended early is a failure too.
        good = [r for r in results if r["first"] and r["media_s"] > RTSP_SECONDS * 0.5]
        pace = med([r["media_s"] / RTSP_SECONDS for r in good])
        print(f"\n{len(chosen)} stream(s): {len(good)} delivered {RTSP_SECONDS}s of video"
              + (f"; failed: {why(failed)}" if failed else ""))
        print(f"  first byte median {med([r['first'] for r in good]):.1f}s, worst {max([r['first'] for r in good] or [0]):.1f}s")
        print(f"  per camera {med([r['bytes'] * 8 / RTSP_SECONDS / 1e6 for r in good]):.2f} Mbps median, "
              f"{sum(r['bytes'] for r in good) * 8 / RTSP_SECONDS / 1e6:.1f} Mbps in total")
        print(f"  {RTSP_SECONDS}s of video arrived in x{pace:.2f} of real time")
        print("  " + ("OK" if len(good) == len(chosen) and pace <= 1.2 else
                      "DEGRADED: stop here, the gateway is not keeping up with this many streams."
                      if good else "FAILED: no stream ran its full length, see the reason above."))
        if len(good) < len(chosen) or pace > 1.2:
            break
        await asyncio.sleep(3)


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else ""
    try:
        steps = [int(arg) for arg in sys.argv[2:]] or [1, 3, 6]
    except ValueError:
        steps = [0]
    if mode not in ("web", "hls", "rtsp") or max(steps) > MAX_CAMERAS or min(steps) < 1:
        sys.exit(f"usage: gateway_timing.py web | hls [N ...] | rtsp [N ...]   (N from 1 to {MAX_CAMERAS})")
    try:
        asyncio.run(web() if mode == "web" else hls(steps) if mode == "hls" else rtsp(steps))
    except KeyboardInterrupt:
        sys.exit("\nstopped")


if __name__ == "__main__":
    main()
