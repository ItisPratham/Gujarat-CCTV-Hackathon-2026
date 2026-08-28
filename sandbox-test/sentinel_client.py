#!/usr/bin/env python3
"""Sentinel sandbox client: catalogue fetch, frame grab, live-clip recording.

Examples
    python3 sentinel_client.py list
    python3 sentinel_client.py list --save catalogue.json
    python3 sentinel_client.py frame 2
    python3 sentinel_client.py record 2 --duration 30
    python3 sentinel_client.py record 2 --duration 30 --protocol rtsp
    python3 sentinel_client.py record-all --duration 15

Follows the Integrator's Guide: reads camera URLs from /api/ingest instead of
hardcoding the URL pattern, forces RTSP over TCP, and reconnects with backoff
on read failure. "record" builds a full video file by continuously consuming
the live stream for the requested duration -- this is the sanctioned way to
get a complete clip. It deliberately does not touch the /stream/<id> browser
playback endpoint: per the guide that path answers range requests for a media
player and intentionally yields a partial file to a plain HTTP client: it is
not a bulk-download path.
"""

import argparse
import json
import os
import sys
import time
from datetime import datetime, timezone

import cv2
import requests

DEFAULT_HOST = "live.corp8.cloud"
RTSP_PROBE_TIMEOUT_US = 5_000_000


def catalogue_url(host: str) -> str:
    return f"https://{host}/api/ingest"


def fetch_catalogue(host: str) -> list[dict]:
    resp = requests.get(catalogue_url(host), timeout=15)
    resp.raise_for_status()
    data = resp.json()
    return data.get("cameras", data if isinstance(data, list) else [])


def find_camera(cameras: list[dict], camera_id: str) -> dict:
    for cam in cameras:
        if str(cam.get("id")) == str(camera_id):
            return cam
    raise SystemExit(f"Camera id {camera_id!r} not found in catalogue.")


def probe_rtsp(rtsp_url: str) -> bool:
    os.environ["OPENCV_FFMPEG_CAPTURE_OPTIONS"] = (
        f"rtsp_transport;tcp|timeout;{RTSP_PROBE_TIMEOUT_US}"
    )
    cap = cv2.VideoCapture(rtsp_url, cv2.CAP_FFMPEG)
    ok = cap.isOpened() and cap.read()[0]
    cap.release()
    return ok


def resolve_url(host: str, camera: dict, protocol: str) -> tuple[str, str]:
    rtsp_url = camera.get("rtsp_url")
    hls_url = camera.get("hls_live_url")
    if hls_url and hls_url.startswith("/"):
        hls_url = f"https://{host}{hls_url}"

    if protocol == "rtsp":
        if not rtsp_url:
            raise SystemExit("Camera has no rtsp_url in the catalogue.")
        return rtsp_url, "rtsp"
    if protocol == "hls":
        if not hls_url:
            raise SystemExit("Camera has no hls_live_url in the catalogue.")
        return hls_url, "hls"

    # auto: RTSP is what the guide recommends for AI inference, so try it
    # first with a short timeout, and fall back to HLS if it's unreachable
    # (e.g. RTSP's non-standard port is blocked on this network).
    if rtsp_url:
        print("  probing RTSP...", end=" ", flush=True)
        if probe_rtsp(rtsp_url):
            print("reachable")
            return rtsp_url, "rtsp"
        print("unreachable, falling back to HLS")
    if hls_url:
        return hls_url, "hls"
    raise SystemExit("Camera has neither a reachable RTSP stream nor an HLS URL.")


def open_capture(url: str, protocol: str) -> cv2.VideoCapture:
    if protocol == "rtsp":
        os.environ["OPENCV_FFMPEG_CAPTURE_OPTIONS"] = "rtsp_transport;tcp|timeout;5000000"
    else:
        os.environ["OPENCV_FFMPEG_CAPTURE_OPTIONS"] = (
            "reconnect;1|reconnect_streamed;1|reconnect_delay_max;5|timeout;10000000"
        )
    return cv2.VideoCapture(url, cv2.CAP_FFMPEG)


def cmd_list(args):
    cameras = fetch_catalogue(args.host)
    print(f"{len(cameras)} cameras in catalogue at {args.host}\n")
    for cam in cameras:
        status = "LIVE" if cam.get("live") else "down"
        res = f"{cam.get('width')}x{cam.get('height')}" if cam.get("width") else "?"
        print(
            f"  [{str(cam.get('id')):>3}] {status:4}  {cam.get('name', ''):<12} "
            f"{cam.get('location', ''):<35} codec={cam.get('codec') or '?':<5} {res}"
        )
    if args.save:
        with open(args.save, "w") as f:
            json.dump(cameras, f, indent=2)
        print(f"\nSaved full catalogue to {args.save}")


def cmd_frame(args):
    cameras = fetch_catalogue(args.host)
    camera = find_camera(cameras, args.camera)
    url, proto = resolve_url(args.host, camera, args.protocol)
    print(f"Camera {args.camera} ({camera.get('location')}) via {proto.upper()}: {url}")

    cap = open_capture(url, proto)
    if not cap.isOpened():
        raise SystemExit(f"Could not open stream via {proto}.")
    ok, frame = cap.read()
    cap.release()
    if not ok:
        raise SystemExit("Connected but failed to read a frame.")

    os.makedirs(args.out, exist_ok=True)
    ts = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    out_path = os.path.join(args.out, f"cam{args.camera}_{ts}.jpg")
    cv2.imwrite(out_path, frame)
    print(f"Saved frame: {out_path}  ({frame.shape[1]}x{frame.shape[0]})")


def cmd_record(args):
    cameras = fetch_catalogue(args.host)
    camera = find_camera(cameras, args.camera)
    url, proto = resolve_url(args.host, camera, args.protocol)
    print(
        f"Camera {args.camera} ({camera.get('location')}) via {proto.upper()} "
        f"for {args.duration:.0f}s: {url}"
    )

    os.makedirs(args.out, exist_ok=True)
    ts = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    out_path = os.path.join(args.out, f"cam{args.camera}_{ts}.mp4")

    writer = None
    fourcc = cv2.VideoWriter_fourcc(*"mp4v")
    frames_written = 0
    reconnects = 0
    backoff = 2.0
    cap = None
    start = None  # set on the first real frame -- duration counts footage, not connect time

    def reconnect(attempt_no):
        nonlocal cap
        if cap is not None:
            cap.release()
        print(f"  connecting (attempt {attempt_no})...")
        cap = open_capture(url, proto)

    reconnect(1)
    try:
        while start is None or time.monotonic() - start < args.duration:
            if not cap.isOpened():
                reconnects += 1
                if reconnects > args.max_reconnects:
                    print("  too many reconnects, stopping early")
                    break
                print(f"  open failed, retrying in {backoff:.0f}s...")
                time.sleep(backoff)
                backoff = min(backoff * 2, 30.0)
                reconnect(reconnects + 1)
                continue

            ok, frame = cap.read()
            if not ok:
                reconnects += 1
                if reconnects > args.max_reconnects:
                    print("  too many reconnects, stopping early")
                    break
                print(f"  read failed, retrying in {backoff:.0f}s...")
                time.sleep(backoff)
                backoff = min(backoff * 2, 30.0)
                reconnect(reconnects + 1)
                continue

            backoff = 2.0  # reset after a clean read
            if start is None:
                start = time.monotonic()
            if writer is None:
                h, w = frame.shape[:2]
                fps = cap.get(cv2.CAP_PROP_FPS)
                if not fps or fps <= 0 or fps > 120:
                    fps = 25.0  # just for output playback speed, not for any timing logic
                writer = cv2.VideoWriter(out_path, fourcc, fps, (w, h))
                print(f"  recording {w}x{h} @ {fps:.1f}fps -> {out_path}")

            writer.write(frame)
            frames_written += 1
    finally:
        if cap is not None:
            cap.release()
        if writer is not None:
            writer.release()

    elapsed = time.monotonic() - start if start is not None else 0.0
    if frames_written == 0:
        raise SystemExit("No frames were captured -- recording failed.")
    print(
        f"Done: {frames_written} frames, {elapsed:.1f}s elapsed, "
        f"{reconnects} reconnect(s) -> {out_path}"
    )


def cmd_record_all(args):
    cameras = fetch_catalogue(args.host)
    live = [c for c in cameras if c.get("live")]
    print(f"{len(live)} live cameras -- recording {args.duration:.0f}s from each\n")
    for cam in live:
        sub_args = argparse.Namespace(**vars(args))
        sub_args.camera = cam["id"]
        try:
            cmd_record(sub_args)
        except SystemExit as e:
            print(f"  camera {cam['id']} failed: {e}")
        print()


def build_parser():
    p = argparse.ArgumentParser(description="Sentinel sandbox client")
    p.add_argument("--host", default=DEFAULT_HOST, help="sandbox host (default: %(default)s)")
    sub = p.add_subparsers(dest="cmd", required=True)

    p_list = sub.add_parser("list", help="fetch and print the camera catalogue")
    p_list.add_argument("--save", help="also save the raw catalogue JSON to this path")
    p_list.set_defaults(func=cmd_list)

    p_frame = sub.add_parser("frame", help="grab a single frame from one camera")
    p_frame.add_argument("camera", help="camera id, e.g. 2")
    p_frame.add_argument("--protocol", choices=["auto", "rtsp", "hls"], default="auto")
    p_frame.add_argument("--out", default="captures")
    p_frame.set_defaults(func=cmd_frame)

    p_rec = sub.add_parser("record", help="record a live clip from one camera")
    p_rec.add_argument("camera", help="camera id, e.g. 2")
    p_rec.add_argument("--duration", type=float, default=30.0, help="seconds to record")
    p_rec.add_argument("--protocol", choices=["auto", "rtsp", "hls"], default="auto")
    p_rec.add_argument("--out", default="captures")
    p_rec.add_argument("--max-reconnects", type=int, default=8)
    p_rec.set_defaults(func=cmd_record)

    p_all = sub.add_parser("record-all", help="record a clip from every live camera")
    p_all.add_argument("--duration", type=float, default=15.0)
    p_all.add_argument("--protocol", choices=["auto", "rtsp", "hls"], default="auto")
    p_all.add_argument("--out", default="captures")
    p_all.add_argument("--max-reconnects", type=int, default=8)
    p_all.set_defaults(func=cmd_record_all)

    return p


def main():
    args = build_parser().parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
