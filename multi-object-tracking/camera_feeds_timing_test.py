#!/usr/bin/env python3
"""Offline timing checks for camera_feeds: playlist date parsing, the TLS
context, per-frame seen_at across a discontinuity, the wall-clock anchor used
when a feed carries no date tag, playlist fetch pacing, and reconnect backoff.

Run from the repository root:
    multi-object-tracking/.venv/bin/python multi-object-tracking/camera_feeds_timing_test.py

Nothing here touches the network: the playlists, the capture, the machine
clock and the monotonic clock are fakes. `--parse-only` runs just the date-parsing checks and tolerates
a missing OpenCV, so the parser can be checked on an interpreter that lacks the
worker's packages (for example a bare python3.13).
"""

import contextlib
import importlib.util
import io
import ssl
import sys
import time
import types
import urllib.request
from datetime import datetime, timedelta, timezone

PARSE_ONLY = "--parse-only" in sys.argv
if PARSE_ONLY and importlib.util.find_spec("cv2") is None:
    # camera_feeds only needs the name to exist at import time.
    sys.modules["cv2"] = types.ModuleType("cv2")

import camera_feeds  # noqa: E402
from camera_feeds_transport_test import FakeCapture  # noqa: E402

UTC = timezone.utc
MASTER = "https://example.invalid/live/master.m3u8"
MEDIA_HEAD = "#EXTM3U\n#EXT-X-TARGETDURATION:10\n"
MEDIA_TAIL = "#EXTINF:10.0,\nsegment.ts\n"


def at(*fields):
    return datetime(*fields, tzinfo=UTC)


def playlist(value):
    return f"{MEDIA_HEAD}#EXT-X-PROGRAM-DATE-TIME:{value}\n{MEDIA_TAIL}"


def parse(text):
    return camera_feeds.ProgramDateTimeAnchor._parse_program_date_time(text)


# --------------------------------------------------------------------------
# EXT-X-PROGRAM-DATE-TIME parsing
# --------------------------------------------------------------------------

DATE_FORMS = [
    # value in the playlist                    the exact UTC instant it names
    ("2026-10-06T10:00:00Z",                   at(2026, 10, 6, 10, 0, 0)),
    ("2026-10-06T10:00:00.367Z",               at(2026, 10, 6, 10, 0, 0, 367000)),
    ("2026-10-06T10:00:00+00:00",              at(2026, 10, 6, 10, 0, 0)),
    ("2026-10-06T10:00:00+05:30",              at(2026, 10, 6, 4, 30, 0)),
    ("2026-10-06T10:00:00.367+05:30",          at(2026, 10, 6, 4, 30, 0, 367000)),
    ("2026-10-06T10:00:00+0530",               at(2026, 10, 6, 4, 30, 0)),
    # The form the installed ffmpeg writes.
    ("2026-10-06T10:00:00.367+0530",           at(2026, 10, 6, 4, 30, 0, 367000)),
    ("2026-10-06T10:00:00+05",                 at(2026, 10, 6, 5, 0, 0)),
    ("2026-10-06T10:00:00.367+05",             at(2026, 10, 6, 5, 0, 0, 367000)),
    ("2026-10-06T10:00:00-08:00",              at(2026, 10, 6, 18, 0, 0)),
    ("2026-10-06T10:00:00-0800",               at(2026, 10, 6, 18, 0, 0)),
    ("2026-10-06T10:00:00-08",                 at(2026, 10, 6, 18, 0, 0)),
    ("2026-10-06T10:00:00.367-0800",           at(2026, 10, 6, 18, 0, 0, 367000)),
    # A negative offset that carries the instant into the next UTC day.
    ("2026-10-06T22:15:00.5-03:30",            at(2026, 10, 7, 1, 45, 0, 500000)),
    # Any number of fractional digits; past microseconds they are dropped.
    ("2026-10-06T10:00:00.3Z",                 at(2026, 10, 6, 10, 0, 0, 300000)),
    ("2026-10-06T10:00:00.36Z",                at(2026, 10, 6, 10, 0, 0, 360000)),
    ("2026-10-06T10:00:00.3671Z",              at(2026, 10, 6, 10, 0, 0, 367100)),
    ("2026-10-06T10:00:00.367123Z",            at(2026, 10, 6, 10, 0, 0, 367123)),
    ("2026-10-06T10:00:00.3671239Z",           at(2026, 10, 6, 10, 0, 0, 367123)),
    ("2026-10-06T10:00:00.367123999+0530",     at(2026, 10, 6, 4, 30, 0, 367123)),
    ("2026-10-06T10:00:00.36-08:00",           at(2026, 10, 6, 18, 0, 0, 360000)),
    # ISO 8601 also allows a comma before the fraction; RFC 3339 allows t and z.
    ("2026-10-06T10:00:00,367+05:30",          at(2026, 10, 6, 4, 30, 0, 367000)),
    ("2026-10-06t10:00:00.367z",               at(2026, 10, 6, 10, 0, 0, 367000)),
]


def check_date_time_forms():
    wrong = []
    for value, expected in DATE_FORMS:
        try:
            got = parse(playlist(value))
        except Exception as exc:
            got = type(exc).__name__
        # Timezone-aware, normalised to UTC, and the exact instant.
        if not (isinstance(got, datetime) and got.utcoffset() == timedelta(0)
                and got == expected):
            wrong.append(f"{value} -> {got}")
    assert not wrong, (f"{len(wrong)} of {len(DATE_FORMS)} forms wrong:\n        "
                       + "\n        ".join(wrong))


def check_date_time_without_offset_is_utc():
    # The module documents PROGRAM-DATE-TIME as "an absolute UTC timestamp",
    # so a value that names no offset is read as UTC, never as local time.
    for value, expected in [
        ("2026-10-06T10:00:00", at(2026, 10, 6, 10, 0, 0)),
        ("2026-10-06T10:00:00.367", at(2026, 10, 6, 10, 0, 0, 367000)),
    ]:
        got = parse(playlist(value))
        assert got.tzinfo is not None, f"{value} -> naive datetime {got}"
        assert got.utcoffset() == timedelta(0) and got == expected, f"{value} -> {got}"


def check_playlist_tag_selection():
    assert parse(MEDIA_HEAD + MEDIA_TAIL) is None
    two_tags = (playlist("2026-10-06T10:00:00.000Z")
                + "#EXT-X-PROGRAM-DATE-TIME:2026-10-06T10:00:10.000Z\n" + MEDIA_TAIL)
    newest = at(2026, 10, 6, 10, 0, 10)
    assert parse(two_tags) == newest, parse(two_tags)
    assert parse(two_tags.replace("\n", "\r\n")) == newest
    # A value that is not a date-time must not crash the reader thread or
    # anchor the stream to something read out of it: the epoch falls back to
    # the machine clock, and says so.
    for junk in ("yesterday", "2026-10-06", "2026-10-06T10:00:00+5", "2026-10-06T10:00:00Zzz",
                 "2026-10-06T10:00:00+05:75", "2026-10-06T10:00:00+24:00", "2026-10-06T25:00:00Z"):
        anchor = camera_feeds.ProgramDateTimeAnchor(MASTER)
        anchor._fetch = lambda url, junk=junk: (url, playlist(junk))
        assert anchor.refresh(0) is False and anchor.time_source == "epoch_wall_clock", junk


# --------------------------------------------------------------------------
# TLS context
# --------------------------------------------------------------------------

def tls_contexts():
    """The context camera_feeds hands urllib for its HTTPS fetch, on an
    interpreter whose default trust store is empty (as the worker venv's is)."""
    real_default = ssl.create_default_context
    ssl.create_default_context = lambda *a, **kw: ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    try:
        assert ssl.create_default_context().cert_store_stats()["x509_ca"] == 0
        anchor = camera_feeds.ProgramDateTimeAnchor(MASTER)
    finally:
        ssl.create_default_context = real_default
    https = [h for h in anchor._opener.handlers
             if isinstance(h, urllib.request.HTTPSHandler)]
    return {"playlist fetch": https[0]._context}


def check_tls_context_falls_back_to_certifi():
    import certifi  # noqa: F401  (the fallback only exists where this imports)
    for name, context in tls_contexts().items():
        assert context is not None, (
            f"{name}: no TLS context supplied, so the empty default store is used")
        cas = context.cert_store_stats()["x509_ca"]
        assert cas > 0, f"{name}: context has {cas} CA certificates"
        assert context.verify_mode == ssl.CERT_REQUIRED, f"{name}: {context.verify_mode}"
        assert context.check_hostname is True, f"{name}: hostname checking is off"


def check_tls_context_still_verifies_without_certifi():
    real_certifi = sys.modules.get("certifi")
    sys.modules["certifi"] = None  # makes `import certifi` raise ImportError
    try:
        contexts = tls_contexts()
    finally:
        if real_certifi is None:
            del sys.modules["certifi"]
        else:
            sys.modules["certifi"] = real_certifi
    # Nothing to fall back to: the fetch must fail closed, never unverified.
    for name, context in contexts.items():
        assert context is not None, f"{name}: no TLS context supplied"
        assert context.verify_mode == ssl.CERT_REQUIRED, f"{name}: {context.verify_mode}"
        assert context.check_hostname is True, f"{name}: hostname checking is off"


# --------------------------------------------------------------------------
# Reader timing
# --------------------------------------------------------------------------

LIVE_ZERO = at(2026, 10, 6, 10, 0, 0)
# This machine's clock runs seven seconds behind the stream's, so a time taken
# from one can never be mistaken for a time taken from the other.
WALL_ZERO = LIVE_ZERO - timedelta(seconds=7)
PDT, WALL = "program_date_time", "epoch_wall_clock"
RTSP = "rtsp://example.invalid/stream/cam01"


def live(clock_ms):
    """The stream's live edge when the fake clock reads clock_ms."""
    return LIVE_ZERO + timedelta(milliseconds=clock_ms)


def wall(clock_ms, plus_ms=0):
    """This machine's UTC clock when the fake clock reads clock_ms."""
    return WALL_ZERO + timedelta(milliseconds=clock_ms + plus_ms)


class Clock:
    """Stands in for time.monotonic(). Whole milliseconds, so sums stay exact;
    it starts at zero, which a real monotonic clock is allowed to do."""

    def __init__(self):
        self.ms = 0

    def __call__(self):
        return self.ms / 1000.0


class Playlists:
    """Stands in for ProgramDateTimeAnchor._fetch: a master playlist one hop
    from a media playlist whose date tag is the live edge. `state(clock_ms)`
    says whether that playlist is "dated", "undated" or "down" at that time."""

    def __init__(self, clock, state):
        self.clock = clock
        self.state = state
        self.fetches = 0
        self.media_fetches = 0

    def __call__(self, url):
        self.fetches += 1
        if url == MASTER:
            return url, "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nmedia.m3u8\n"
        self.media_fetches += 1
        state = self.state(self.clock.ms)
        if state == "down":
            raise OSError("simulated gateway failure")
        if state == "undated":
            return url, MEDIA_HEAD + MEDIA_TAIL
        # Written as +00:00 with milliseconds: the one spelling the parser
        # read on Python 3.10 before it was fixed, so the checks below measure
        # timing and do not depend on the parsing checks above.
        return url, playlist(live(self.clock.ms).isoformat(timespec="milliseconds"))


class ScriptedCapture(FakeCapture):
    """Yields scripted (pts_ms, clock_ms) frames, moving the fake clock to each
    frame's decode time, then reports the stream as dropped."""

    def __init__(self, url, backend, frames, clock):
        super().__init__(url, backend)
        self.frames = iter(frames)
        self.clock = clock
        self.pts_ms = 0

    def read(self):
        frame = next(self.frames, None)
        if frame is None:
            return False, None
        self.pts_ms, self.clock.ms = frame
        return True, object()

    def get(self, prop):
        if prop == camera_feeds.cv2.CAP_PROP_POS_MSEC:
            return float(self.pts_ms)
        return super().get(prop)


def drain(reader):
    """Poll back every frame a finished reader queued, as
    [(pts_ms, epoch_id, seen_at, time_source)]."""
    polled = []
    while True:
        status, _frame = reader.poll(timeout=0)
        if status != "frame":
            break
        polled.append((reader.last_pts_ms, reader.last_epoch_id, reader.last_seen_at,
                       reader.last_time_source))
    assert status == "eos", status
    return polled


def run_reader(frames, state=lambda clock_ms: "dated", url=MASTER):
    """Decode scripted frames through LiveFrameReader._reader on this thread,
    then poll every one of them back, so each frame is polled after everything
    that followed it was decoded. Returns ([(pts_ms, epoch_id, seen_at,
    time_source)], playlists); playlists.wall_reads counts how often the
    machine clock was read."""
    clock = Clock()
    playlists = Playlists(clock, state)
    playlists.wall_reads = 0

    def utc_now():
        playlists.wall_reads += 1
        return wall(clock.ms)

    real = camera_feeds.cv2.VideoCapture, time.monotonic, camera_feeds._utc_now
    camera_feeds.cv2.VideoCapture = (
        lambda url, backend: ScriptedCapture(url, backend, frames, clock))
    time.monotonic, camera_feeds._utc_now = clock, utc_now
    try:
        # A buffer that holds every frame: nothing is dropped, and the
        # end-of-stream marker has room without a consumer thread.
        reader = camera_feeds.LiveFrameReader(url, buffer=len(frames) + 1, reconnect=False)
        reader._anchor._fetch = playlists
        with contextlib.redirect_stdout(io.StringIO()):
            reader._reader()
    finally:
        camera_feeds.cv2.VideoCapture, time.monotonic, camera_feeds._utc_now = real
    polled = drain(reader)
    assert len(polled) == len(frames), len(polled)
    return polled, playlists


def assert_frames(polled, expected):
    wrong = [f"pts {got[0]:.0f} epoch {got[1]}: seen_at {got[2]}, want epoch {want[1]} at {want[2]}"
             for got, want in zip(polled, expected) if got != want]
    assert not wrong, (f"{len(wrong)} of {len(expected)} frames wrong:\n        "
                       + "\n        ".join(wrong[:6]))


def check_frame_keeps_its_own_seen_at_across_loop_restart():
    # Two frames at the end of the sandbox's ten-minute loop, then the loop
    # restarts (pts back to 0) before either of them has been polled.
    polled, _ = run_reader([(600000, 600000), (600040, 600040), (0, 600080), (40, 600120)])
    assert_frames(polled, [
        (600000, 0, live(600000), PDT),
        (600040, 0, live(600040), PDT),
        (0, 1, live(600080), PDT),
        (40, 1, live(600120), PDT),
    ])


def check_feed_without_date_tag_is_anchored_to_one_clock_reading_per_epoch():
    # The playlist has no date tag when the stream starts and gains one a
    # second later. Frames arrive late and in bursts (the clock column), and
    # 50 seconds in the feed's loop restarts (pts back to 0).
    frames = [(0, 500), (40, 500), (10000, 13000), (40000, 47000),  # epoch 0
              (0, 50000), (40, 50900)]                               # epoch 1
    polled, playlists = run_reader(
        frames, state=lambda clock_ms: "dated" if clock_ms >= 1000 else "undated")
    assert_frames(polled, [
        # The first frame takes the machine clock; every later time in the
        # epoch is that one reading plus the PTS delta, not when the frame
        # arrived, and the date tag that appears later does not re-anchor it.
        (0, 0, wall(500), WALL),
        (40, 0, wall(500, 40), WALL),
        (10000, 0, wall(500, 10000), WALL),
        (40000, 0, wall(500, 40000), WALL),
        # A new epoch anchors afresh, and this time the tag is there.
        (0, 1, live(50000), PDT),
        (40, 1, live(50040), PDT),
    ])
    assert playlists.wall_reads == 2, f"{playlists.wall_reads} clock readings for 2 epochs"
    assert playlists.media_fetches == 2, f"{playlists.media_fetches} playlist fetches for 2 epochs"

    # An RTSP source has no playlist to ask: no fetch at all, one clock
    # reading per epoch.
    polled, playlists = run_reader([(0, 0), (40, 900), (0, 5000), (80, 5010)], url=RTSP)
    assert_frames(polled, [
        (0, 0, wall(0), WALL),
        (40, 0, wall(0, 40), WALL),
        (0, 1, wall(5000), WALL),
        (80, 1, wall(5000, 80), WALL),
    ])
    assert (playlists.fetches, playlists.wall_reads) == (0, 2), (playlists.fetches, playlists.wall_reads)


def check_playlist_that_never_dates_is_asked_once_per_epoch():
    # Ten simulated seconds at 25 fps of a playlist that never has a date tag,
    # then of a gateway that refuses every fetch.
    frames = [(ms, ms) for ms in range(0, 10000, 40)]
    for state in ("undated", "down"):
        polled, playlists = run_reader(frames, state=lambda clock_ms, state=state: state)
        assert_frames(polled, [(pts, 0, wall(0, pts), WALL) for pts, _clock in frames])
        # The master playlist and the media playlist, once each.
        assert playlists.fetches == 2, f"{state}: {playlists.fetches} fetches in 10s"
        assert playlists.wall_reads == 1, f"{state}: {playlists.wall_reads} clock readings"


def check_anchored_stream_refreshes_every_30s():
    frames = [(ms, ms) for ms in range(0, 95000, 40)]
    polled, playlists = run_reader(frames)
    # Anchored on the first frame, then at 30s, 60s and 90s.
    assert playlists.media_fetches == 4, f"{playlists.media_fetches} fetches in 95s"
    assert_frames(polled, [(pts, 0, live(pts), PDT) for pts, _clock in frames])
    assert playlists.wall_reads == 1  # read once in case the tag was missing, then unused


def check_failed_refresh_on_anchored_stream_is_not_retried_every_frame():
    # Anchored at 0s, then the gateway is down from 25s to 65s: the refreshes
    # due at 30s and 60s fail, the one at 90s works. In between the last good
    # anchor keeps being extrapolated.
    frames = [(ms, ms) for ms in range(0, 95000, 40)]
    polled, playlists = run_reader(
        frames, state=lambda clock_ms: "down" if 25000 <= clock_ms < 65000 else "dated")
    assert playlists.media_fetches == 4, f"{playlists.media_fetches} fetches in 95s"
    assert_frames(polled, [(pts, 0, live(pts), PDT) for pts, _clock in frames])


# --------------------------------------------------------------------------
# Reconnect backoff
# --------------------------------------------------------------------------

class Stop:
    """Stands in for LiveFrameReader.stopped: each backoff wait is recorded and
    moves the fake clock instead of sleeping, and the wait after the script's
    last connection is the one that stops the reader."""

    def __init__(self, clock, script):
        self.clock = clock
        self.script = script
        self.waits = []

    def is_set(self):
        return False

    def wait(self, seconds):
        self.waits.append(seconds)
        self.clock.ms += int(seconds * 1000)
        return not self.script


def check_reconnect_backoff_doubles_to_a_cap_and_resets_after_a_stable_connection():
    # None: the open fails. A number: the open works, frames flow for that
    # many seconds, then the stream drops.
    script = [None, None, None, 2, None, None, None, 12, None]
    connections = len(script)
    clock = Clock()

    def capture(url, backend):
        lasts = script.pop(0)
        if lasts is None:
            return ScriptedCapture("rtsp://offline/camera", backend, [], clock)
        frames = [(ms, clock.ms + ms) for ms in range(0, lasts * 1000 + 1, 500)]
        return ScriptedCapture(url, backend, frames, clock)

    real = camera_feeds.cv2.VideoCapture, time.monotonic
    camera_feeds.cv2.VideoCapture, time.monotonic = capture, clock
    out = io.StringIO()
    try:
        reader = camera_feeds.LiveFrameReader(RTSP, buffer=100)
        reader.stopped = Stop(clock, script)
        with contextlib.redirect_stdout(out):
            reader._reader()
    finally:
        camera_feeds.cv2.VideoCapture, time.monotonic = real
    # 2, 4, 8 while it will not open; a connection that drops after 2s is not
    # a recovery, so the wait keeps doubling up to the cap; one that held for
    # 12s is, so the next run of failures starts from 2s again.
    assert reader.stopped.waits == [2, 4, 8, 16, 30, 30, 30, 2, 4], reader.stopped.waits
    assert list(reader.backoff_waits) == reader.stopped.waits
    assert reader.reconnects == connections - 1, reader.reconnects
    assert {epoch for _pts, epoch, _seen_at, _source in drain(reader)} == {0, 1}
    log = out.getvalue()
    assert log.count("[feed] stream did not open; reconnecting in") == 7, log
    assert log.count("[feed] stream dropped; reconnecting in") == 2, log
    assert "://" not in log, log


PARSE_CHECKS = [
    check_date_time_forms,
    check_date_time_without_offset_is_utc,
    check_playlist_tag_selection,
]
OTHER_CHECKS = [
    check_tls_context_falls_back_to_certifi,
    check_tls_context_still_verifies_without_certifi,
    check_frame_keeps_its_own_seen_at_across_loop_restart,
    check_feed_without_date_tag_is_anchored_to_one_clock_reading_per_epoch,
    check_playlist_that_never_dates_is_asked_once_per_epoch,
    check_anchored_stream_refreshes_every_30s,
    check_failed_refresh_on_anchored_stream_is_not_retried_every_frame,
    check_reconnect_backoff_doubles_to_a_cap_and_resets_after_a_stable_connection,
]


def main():
    checks = PARSE_CHECKS if PARSE_ONLY else PARSE_CHECKS + OTHER_CHECKS
    failed = 0
    for check in checks:
        try:
            check()
        except Exception as exc:
            failed += 1
            print(f"FAIL: {check.__name__}: {type(exc).__name__}: {exc}")
        else:
            print(f"ok:   {check.__name__}")
    if failed:
        print(f"FAILED: {failed} of {len(checks)} checks (Python {sys.version.split()[0]})")
        return 1
    scope = ("date parsing" if PARSE_ONLY
             else "date parsing, TLS context, frame timing, wall-clock anchor, fetch pacing and reconnect backoff")
    print(f"PASS: camera_feeds {scope} ({len(checks)} checks, Python {sys.version.split()[0]})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
