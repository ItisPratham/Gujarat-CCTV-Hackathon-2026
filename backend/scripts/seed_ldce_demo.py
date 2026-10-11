#!/usr/bin/env python3
"""
Vehicle-path demo near L.D. College of Engineering / i-Hub, Navrangpura.

One locally recorded clip (recorded-streams/cam7.mp4) is served as four
cameras A-D along a short route ending at i-Hub. Each plays its own copy of
the clip, rotated to start a few seconds further in than the next, so a
vehicle passes A, then B, C and D in turn. (An ffmpeg -ss on the looping
publisher instead gave non-monotonic timestamps on every loop, and the
workers kept resyncing.) The copies are lighter than the original (1920 wide,
15 fps, no audio): ANPR on the 2.5K/30 fps original fell behind live.
cam8.mp4 and cam9.mp4 become two extra cameras nearby, off the route.
Camera positions are illustrative, not where any of this footage was shot.

Everything generated goes to recorded-streams/ldce-demo/ (gitignored): an
mp4 and .json sidecar per camera, which government_feed_relay.py serves as
live RTSP/HLS.
Cameras are created through the API as ordinary manual cameras, so they show
on the Live wall while government mode is off (it hides manual- cameras).
--drive hands ANPR along the route, one camera at a time: A runs until it
alerts on the --plate watchlist entry, then A stops and B starts, and so on
to D, so the plate's journey draws A -> B -> C -> D. One worker at a time
because four of the fine-tuned yolo11x workers on one Apple M5 managed ~5 FPS
each and confirmed no plates; one alone confirmed the plate within a loop.
Each drive first clears A-D's earlier sightings and alerts.

Usage (from backend/, backend running, government mode off):
    .venv/bin/python scripts/seed_ldce_demo.py --plate <plate read in cam7>
    .venv/bin/python scripts/seed_ldce_demo.py --drive
    .venv/bin/python scripts/seed_ldce_demo.py --teardown
"""

import argparse
import json
import os
import re
import subprocess
import sys
import time
from contextlib import closing
from datetime import datetime, timezone

import httpx
import psycopg2

_SCRIPTS = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(_SCRIPTS))
sys.path.insert(0, _SCRIPTS)
from app.config import get_settings  # noqa: E402
from government_feed_relay import _RECORDING_DIR, hls_url, rtsp_url  # noqa: E402
from seed_live_test import _pg_dsn  # noqa: E402

_DEMO_DIR = os.path.join(_RECORDING_DIR, "ldce-demo")
_STATE_PATH = os.path.join(_DEMO_DIR, "seed_state.txt")  # not .json: the relay reads every .json here
DEPARTMENT = "Police"

# (relay id, clip in recorded-streams/, rotation s or None to serve the clip
# as it is, name, place, lat, lng). A-D run east to west along University
# Road; each is rotated 9s further than the next, so the vehicle reaches A
# first.
CAMERAS = [
    ("ldce-a", "cam7.mp4", 27, "Commerce Six Roads – CAM A", "Commerce Six Roads, Navrangpura", 23.0369, 72.5571),
    ("ldce-b", "cam7.mp4", 18, "Panjrapole Cross Roads – CAM B", "Panjrapole Char Rasta, University Rd", 23.0331, 72.5512),
    ("ldce-c", "cam7.mp4", 9, "L.D. College Gate – CAM C", "L.D. College of Engineering, University Rd", 23.0347, 72.5466),
    ("ldce-d", "cam7.mp4", 0, "i-Hub, KCG Campus – CAM D", "i-Hub, KCG Campus, opp. PRL, Navrangpura", 23.0359, 72.5428),
    ("ldce-e", "cam8.mp4", None, "Gujarat University Metro – CAM E", "Gujarat University Metro, Navrangpura", 23.0442, 72.5497),
    ("ldce-f", "cam9.mp4", None, "Vijay Cross Roads – CAM F", "Vijay Char Rasta, Navrangpura", 23.0436, 72.5560),
]


def _login(base_url: str) -> httpx.Client:
    settings = get_settings()
    client = httpx.Client(base_url=base_url, timeout=30.0)
    client.post("/api/auth/login", json={"email": settings.super_admin_email, "password": settings.super_admin_password}).raise_for_status()
    return client


# Passes of the clip in each A-D file. Where the relay loops a file its
# timestamps go back, and the WebRTC relay a worker reads stops so readers
# resync (webrtc_relay._watch_relay_log); the worker loses its plate votes.
# Once per 37s clip that was too often to confirm a plate; once per 8 passes
# (~5 min) is not.
_PASSES = 8


def _rotated_light_copy(src: str, rotate: float, out: str) -> None:
    """src from `rotate` seconds to its end, then its start up to there, at
    1920 wide / 15 fps, no B-frames, a keyframe every 2s, no audio, repeated
    _PASSES times with continuous timestamps."""
    light = "[0:v]scale=1920:-2,fps=15"
    graph = (f"{light},split[a][b];[a]trim=start={rotate},setpts=PTS-STARTPTS[x];"
             f"[b]trim=end={rotate},setpts=PTS-STARTPTS[y];[x][y]concat=n=2:v=1:a=0[v]") if rotate else f"{light}[v]"
    # Never served half-written: no sidecar matches a .partial.mp4.
    one_pass, partial = (out[: -len(".mp4")] + suffix for suffix in (".pass.partial.mp4", ".partial.mp4"))
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", src, "-filter_complex", graph, "-map", "[v]",
                    "-c:v", "libx264", "-preset", "medium", "-crf", "23", "-bf", "0", "-g", "30", "-keyint_min", "30",
                    "-x264-params", "scenecut=0", one_pass], check=True)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-stream_loop", str(_PASSES - 1), "-i", one_pass, "-c", "copy",
                    "-movflags", "+faststart", partial], check=True)
    os.remove(one_pass)
    os.replace(partial, out)


def seed(base_url: str, plate: str | None) -> None:
    if os.path.exists(_STATE_PATH):
        raise SystemExit("already seeded -- run with --teardown first")
    for _, clip, *_ in CAMERAS:
        if not os.path.isfile(os.path.join(_RECORDING_DIR, clip)):
            raise SystemExit(f"recorded-streams/{clip} not found")

    os.makedirs(_DEMO_DIR, exist_ok=True)
    now = datetime.now(timezone.utc).isoformat()
    for relay_id, clip, rotate, *_ in CAMERAS:
        meta = {"camera_id": relay_id, "recorded_at_utc": now}
        if rotate is None:
            meta["clip_path"] = os.path.join("..", clip)
        elif not os.path.isfile(os.path.join(_DEMO_DIR, f"{relay_id}.mp4")):
            _rotated_light_copy(os.path.join(_RECORDING_DIR, clip), rotate, os.path.join(_DEMO_DIR, f"{relay_id}.mp4"))
        with open(os.path.join(_DEMO_DIR, f"{relay_id}.json"), "w") as f:
            json.dump(meta, f, indent=2)
    subprocess.run([sys.executable, os.path.join(_SCRIPTS, "government_feed_relay.py"), "start"], check=True,
                   env={**os.environ, "MEDIAMTX_BIN": get_settings().mediamtx_bin})

    state = {"camera_ids": [], "watchlist_id": None, "plate": plate}
    client = _login(base_url)
    try:
        for relay_id, _clip, _rotate, name, place, lat, lng in CAMERAS:
            resp = client.post("/api/cameras", json={
                "name": name, "location_text": place, "department": DEPARTMENT,
                "hls_url": hls_url(relay_id), "rtsp_url": rtsp_url(relay_id),
                "latitude": lat, "longitude": lng, "geocode_confidence": "approximate",
            })
            resp.raise_for_status()
            state["camera_ids"].append(resp.json()["camera_id"])
            print(f"{name}: {resp.json()['camera_id']} -> {hls_url(relay_id)}")
        if plate:
            resp = client.post("/api/watchlist", json={
                "raw_value": plate, "reason_code": "ldce-demo", "severity": "high",
                "notes": "L.D. College path demo watchlist entry", "source": "seed_ldce_demo.py",
            })
            resp.raise_for_status()
            state["watchlist_id"] = resp.json()["id"]
            print(f"watchlist entry {state['watchlist_id']} for {plate}")
    finally:
        client.close()
        with open(_STATE_PATH, "w") as f:
            json.dump(state, f)


def _load_state() -> dict:
    if not os.path.exists(_STATE_PATH):
        raise SystemExit("not seeded -- run without --drive/--teardown first")
    with open(_STATE_PATH) as f:
        return json.load(f)


def _clear(ids: list[str], cameras: bool) -> None:
    """Same scoped delete as seed_live_test.py: cameras have no DELETE endpoint."""
    conn = psycopg2.connect(_pg_dsn(get_settings().sync_database_url))
    conn.autocommit = True
    with conn.cursor() as cur:
        cur.execute("DELETE FROM alerts WHERE sighting_id IN (SELECT id FROM sightings WHERE camera_id = ANY(%s)) OR camera_id = ANY(%s)", (ids, ids))
        cur.execute("DELETE FROM sightings WHERE camera_id = ANY(%s)", (ids,))
        if cameras:
            cur.execute("DELETE FROM analytics_counts WHERE camera_id = ANY(%s)", (ids,))
            cur.execute("UPDATE recordings SET camera_id = NULL WHERE camera_id = ANY(%s)", (ids,))
            cur.execute("DELETE FROM cameras WHERE camera_id = ANY(%s)", (ids,))
    conn.close()


def _anpr(client: httpx.Client, camera_id: str, on: bool) -> None:
    # The console's ANPR panel opens on "vehicle_finetuned" (DEFAULT_ANPR_MODE),
    # so this mode is the one whose overlay a viewer sees. The flag is what
    # the supervisor keeps running; start/stop just act now.
    client.put(f"/api/cameras/{camera_id}", json={"analytics_finetuned_enabled": on}).raise_for_status()
    client.post(f"/api/analytics/{'start' if on else 'stop'}", params={"camera_id": camera_id, "mode": "vehicle_finetuned"})


def drive(base_url: str, per_camera_timeout: float) -> None:
    state = _load_state()
    plate = re.sub(r"[^A-Z0-9]", "", (state.get("plate") or "").upper())  # as alerts carry it
    if not plate:
        raise SystemExit("no watchlist plate -- tear down and seed again with --plate")
    route = state["camera_ids"][:4]  # A-D, in CAMERAS order
    _clear(route, cameras=False)
    with closing(_login(base_url)) as client:
        for camera_id in state["camera_ids"]:
            _anpr(client, camera_id, False)
        for camera_id, (*_, name, _place, _lat, _lng) in zip(route, CAMERAS):
            print(f"{name} ({camera_id}): ANPR on, waiting for {plate}...", flush=True)
            _anpr(client, camera_id, True)
            deadline = time.monotonic() + per_camera_timeout
            try:
                while time.monotonic() < deadline:
                    alerts = client.get("/api/alerts", params={"camera_id": camera_id}).json()
                    if any(a.get("plate") == plate for a in alerts):
                        print(f"  alert at {name}", flush=True)
                        break
                    time.sleep(2)
                else:
                    raise SystemExit(f"  no alert at {name} in {per_camera_timeout:.0f}s -- stopping the drive")
            finally:
                _anpr(client, camera_id, False)
    print(f"done: open the journey for {plate}")


def teardown(base_url: str) -> None:
    if not os.path.exists(_STATE_PATH):
        print("nothing to tear down")
        return
    state = _load_state()
    ids = state["camera_ids"]
    if ids:
        _clear(ids, cameras=True)
        print(f"deleted cameras {ids}")
    if state["watchlist_id"]:
        with closing(_login(base_url)) as client:
            client.delete(f"/api/watchlist/{state['watchlist_id']}")
        print(f"deleted watchlist entry {state['watchlist_id']}")
    for relay_id, *_ in CAMERAS:
        path = os.path.join(_DEMO_DIR, f"{relay_id}.json")
        if os.path.exists(path):
            os.remove(path)
    os.remove(_STATE_PATH)
    print("sidecars removed; the relay keeps serving them until government_feed_relay.py stop")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--base-url", default="http://127.0.0.1:8000")
    parser.add_argument("--plate", help="Put this plate on the watchlist so A-D raise alerts")
    parser.add_argument("--drive", action="store_true", help="Hand ANPR A -> B -> C -> D, one camera at a time")
    parser.add_argument("--timeout", type=float, default=300.0, help="Seconds to wait for each camera's alert")
    parser.add_argument("--teardown", action="store_true")
    args = parser.parse_args()
    if args.teardown:
        teardown(args.base_url)
    elif args.drive:
        drive(args.base_url, args.timeout)
    else:
        seed(args.base_url, args.plate)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
