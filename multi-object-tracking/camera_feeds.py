"""
Live camera streaming
=====================
A frame reader built for live sources rather than files, and the mapping from
a frame's PTS to an absolute UTC time.

The important difference from reading a file: a live stream
cannot be slowed down. If inference is slower than the stream, buffering frames
just accumulates latency until the display is minutes behind reality. This
reader drops stale frames instead, so what you see is always current.

There is no camera discovery here. The backend owns the catalogue and hands
each worker its source with --url.
"""

import collections
import contextlib
import http.cookiejar
import os
import queue
import re
import ssl
import threading
import time
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

# These feeds are LL-HLS with 10-SECOND segments. FFmpeg ignores the sub-second
# EXT-X-PART entries and only consumes whole segments, so it decodes a 10s chunk
# in a burst and then legitimately waits ~10s for the next one to be published.
#
# A short read timeout mistakes that normal wait for a dead connection, tears the
# stream down and reconnects - which costs far more than waiting would have.
# Measured on camera 29: a 15s timeout gave 7.6 FPS with 30s gaps, while a 60s
# timeout gave 33.9 FPS with gaps capped at one segment (10s). Counter-intuitive
# but consistent: for segmented live HLS the timeout must exceed the segment
# duration by a wide margin.
# live_start_index: where in the live playlist a fresh connection begins.
# FFmpeg's HLS default is -3 -- three segments back from the live edge, which
# at this sandbox's ~10s segments starts the worker up to half a minute
# behind live and keeps it there, since nothing ever catches up afterwards.
# -1 starts on the newest complete segment instead, which is what closes most
# of the gap between the detector view and the browser player (hls.js makes
# the same trade with liveSyncDurationCount). If a camera ever fails to open
# because its newest segment is still being written, the reader's existing
# reconnect path retries; raise this toward -3 to trade latency for margin.
# rtsp_transport;tcp: the sandbox's own integrator's guide requires this
# ("force RTSP over TCP"). FFmpeg's RTSP default is UDP, which on the real
# WAN path to the sandbox drops/reorders packets -- confirmed live: the
# detector view showed heavy macroblock smearing (missing reference-frame
# data corrupting everything until the next keyframe) while the tracker
# itself kept running fine underneath. Harmless for the HLS candidate: an
# option a demuxer doesn't recognise is just ignored.
os.environ.setdefault(
    "OPENCV_FFMPEG_CAPTURE_OPTIONS",
    "rtsp_transport;tcp|timeout;60000000|rw_timeout;60000000|live_start_index;-1",
)

import cv2  # noqa: E402  (must follow the env var above)


_CV_LOG_WARNING = 3  # cv2's LOG_LEVEL_WARNING; 4 and 5 are INFO and DEBUG


def quiet_ffmpeg():
    """Keep OpenCV's own log at warnings: no INFO or DEBUG chatter.

    libav's decoder errors (a join in the middle of a GOP, a damaged packet)
    go to stderr at error level whatever this is set to, and stderr is the
    worker log. This adds OpenCV's own warnings, such as a read timeout.
    Checked on OpenCV 4.11 against a local stream: neither names the stream
    while frames are read. What a failed open prints is handled separately by
    _native_stderr_redacted().

    cv2.setLogLevel moved under cv2.utils.logging in OpenCV 5.
    """
    try:
        import cv2.utils.logging as cvlog
        cvlog.setLogLevel(_CV_LOG_WARNING)
    except Exception:
        try:
            cv2.setLogLevel(_CV_LOG_WARNING)
        except Exception:
            pass


# The same pattern as backend/app/log_stream.py's redact_urls().
_URL_RE = re.compile(r"([a-z][a-z0-9+.-]{1,30})://\S+", re.IGNORECASE)


@contextlib.contextmanager
def _native_stderr_redacted():
    """Hold what native code writes to stderr while a stream is being opened,
    then print it with every URL redacted.

    A failed open is where libav names the endpoint: a refused connect prints
    `Connection to tcp://host:port... failed` (seen on OpenCV 4.11; the
    sign-in pair in the URL was never printed). The reason next to it, or
    `401 Unauthorized` or `404 Not Found` from the server, is what an operator
    needs, so the lines are kept and only the URLs are dropped.

    Not covered: an HLS source that loses its connection between segments
    prints the same tcp:// line while frames are being read, outside this
    guard. The Logs panel redacts it; the log file does not.
    """
    try:
        saved = os.dup(2)
    except OSError:  # no stderr at all, so nothing can be written to it
        yield
        return
    read_fd, write_fd = os.pipe()
    # ponytail: fd 2 is process-wide, so anything else written to stderr while
    # an open is in flight is held too and comes out after it, and is lost if
    # the process dies first. Non-blocking, so output past the pipe's capacity
    # (64 KB) is dropped instead of hanging the open. Give libav its own log
    # callback if either ever costs a diagnosis.
    os.set_blocking(read_fd, False)
    os.set_blocking(write_fd, False)
    os.dup2(write_fd, 2)
    os.close(write_fd)
    try:
        yield
    finally:
        os.dup2(saved, 2)
        os.close(saved)
        try:
            held = os.read(read_fd, 1 << 16).decode("utf-8", errors="replace")
        except BlockingIOError:
            held = ""
        os.close(read_fd)
        for line in held.splitlines():
            print("[feed] " + _URL_RE.sub(r"\1://<redacted>", line), flush=True)


# Distinct end-of-stream marker. A plain None cannot be used because an empty
# queue and a finished stream must not look the same to the consumer.
_EOS = object()

# The API rejects urllib's default User-Agent with 403.
UA = "Mozilla/5.0"


def _ssl_context():
    """Verifying TLS context for this module's urllib fetches.

    A python.org macOS interpreter has an empty default trust store until its
    "Install Certificates" step has been run, and every HTTPS fetch here then
    fails with CERTIFICATE_VERIFY_FAILED. When the default store is empty,
    load the certifi bundle instead (present in the worker venv as a
    dependency of requests). Certificate and hostname verification stay on
    either way; there is deliberately no unverified fallback, so without
    certifi the fetch still fails closed.
    """
    context = ssl.create_default_context()
    # ponytail: "no CAs loaded yet" stands in for "empty store". An OpenSSL
    # that keeps its roots only in a hashed directory loads them lazily and
    # also counts zero here; certifi's roots are then added alongside, which
    # still verifies. Probe the default paths if that ever needs telling apart.
    if not context.cert_store_stats()["x509_ca"]:
        try:
            import certifi
            context.load_verify_locations(cafile=certifi.where())
        except (ImportError, OSError):
            pass
    return context


# --------------------------------------------------------------------------
# Absolute time anchoring
# --------------------------------------------------------------------------

def _utc_now():
    """The machine clock, read once per stream epoch (see ProgramDateTimeAnchor)."""
    return datetime.now(timezone.utc)


class ProgramDateTimeAnchor:
    """Maps a connection-relative frame PTS to an absolute UTC timestamp.

    OpenCV's CAP_PROP_POS_MSEC is the frame's own PTS counted from the start
    of the connection: it restarts on every connection and has no relation to
    real-world time. (On the sandbox's constant-rate HLS feeds it advanced
    exactly 40ms a frame; local_feed_test.py checks it against a stream whose
    frame spacing does not match its declared rate.)

    An HLS media playlist can carry #EXT-X-PROGRAM-DATE-TIME, an absolute UTC
    timestamp refreshed roughly every segment (~10s here). That is real
    signal: anchor the connection-relative PTS to it once per connection
    and periodically thereafter, then interpolate between anchors with PTS
    deltas. This does not require correlating individual frames to specific
    segments/parts - the achievable accuracy is bounded to roughly one segment
    duration plus however stale the anchor has drifted, which is an accepted,
    documented limitation (see docs/model2-build-spec.md): it preserves
    ordering and per-camera internal consistency, which is what route
    reconstruction needs, without claiming frame-perfect absolute time.

    When the feed gives no such tag (an RTSP source, a playlist the worker
    cannot fetch, a playlist without the tag), the first frame of each stream
    epoch is anchored to this machine's UTC clock instead, once, and every
    later time in that epoch is that reading plus the PTS delta. That is one
    clock reading per epoch, never a per-frame arrival time, and it is only
    replaced by reset() on the next epoch. `time_source` says which of the two
    an anchor is, and travels with every time derived from it. See
    docs/decisions/0005-epoch-wall-clock-time-anchor.md.
    """

    REFRESH_INTERVAL_S = 30.0
    _PDT_RE = re.compile(r"#EXT-X-PROGRAM-DATE-TIME:(\S+)")
    # ISO 8601 as HLS playlists carry it: whole seconds, an optional fraction
    # of any length, then Z, +hh:mm, +hhmm, +hh, or no offset at all.
    _PDT_VALUE_RE = re.compile(
        r"(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:[.,](\d+))?(?:Z|([+-])(\d\d)(?::?([0-5]\d))?)?",
        re.IGNORECASE,
    )

    def __init__(self, master_url):
        self.master_url = master_url
        # Program-date-time is HLS playlist metadata. An RTSP-only source is
        # still a valid detector input, but urllib cannot fetch it as a
        # playlist, so every attempt would be a wasted call on the reader thread.
        self.supports_program_date_time = urllib.parse.urlparse(master_url).scheme in {"http", "https"}
        self._opener = urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()),
            urllib.request.HTTPSHandler(context=_ssl_context()),
        )
        self._variant_url = None
        self.anchor_wall = None      # datetime (UTC) or None if never anchored
        self.anchor_pts_ms = None
        # "program_date_time", "epoch_wall_clock", or None before the first
        # frame of an epoch.
        self.time_source = None
        # time.monotonic() when the last fetch attempt ended, successful or not.
        self._last_attempt_at = None
        # Seconds this connection has fallen behind the live edge, summed
        # across refreshes. See refresh() for how it is derived and why it
        # is immune to our own system clock being wrong.
        self.drift_since_connect = 0.0

    def _fetch(self, url):
        req = urllib.request.Request(url, headers={"User-Agent": UA})
        with self._opener.open(req, timeout=15) as resp:
            return resp.geturl(), resp.read().decode("utf-8", errors="replace")

    def _resolve_variant_url(self):
        """The catalogue's hls_live_url is a master playlist one indirection
        away from the media playlist that actually carries PROGRAM-DATE-TIME."""
        final_url, text = self._fetch(self.master_url)
        for line in text.splitlines():
            line = line.strip()
            if line and not line.startswith("#"):
                return urllib.parse.urljoin(final_url, line)
        return final_url  # already a media playlist; handled defensively

    @classmethod
    def _parse_program_date_time(cls, text):
        matches = cls._PDT_RE.findall(text)
        if not matches:
            return None
        # Parsed by hand rather than with datetime.fromisoformat: before
        # Python 3.11 that rejects a trailing 'Z', an offset without a colon
        # (+0530, the form ffmpeg writes) and any fraction that is not exactly
        # 3 or 6 digits, and the worker venv runs 3.10. A rejected value is
        # swallowed by refresh(), so the stream would silently never anchor.
        parts = cls._PDT_VALUE_RE.fullmatch(matches[-1])
        if parts is None:
            raise ValueError(f"unparseable EXT-X-PROGRAM-DATE-TIME: {matches[-1]!r}")
        stamp, fraction, sign, hours, minutes = parts.groups()
        # No offset means UTC, which is what this class documents the tag as;
        # it is never read as this machine's local time.
        offset = timedelta(hours=int(hours or 0), minutes=int(minutes or 0))
        wall = datetime.fromisoformat(stamp).replace(
            microsecond=int((fraction or "")[:6].ljust(6, "0")),
            tzinfo=timezone(-offset if sign == "-" else offset),
        )
        return wall.astimezone(timezone.utc)

    def refresh(self, current_pts_ms):
        """Anchor this epoch, or re-anchor it from the live playlist. Cheap
        enough to call on every frame. The first call after construction or
        reset() always anchors: from the playlist's date tag if it can be
        fetched, otherwise from the machine clock. After that a
        program-date-time anchor is refreshed every REFRESH_INTERVAL_S, and a
        wall-clock anchor is left alone until reset().

        Returns True if a program-date-time anchor was set, False otherwise -
        a failed refresh just means the previous anchor keeps being
        extrapolated until the next attempt, never a crash.
        """
        if self.time_source == "epoch_wall_clock":
            return False
        if self.anchor_wall is None:
            # Read before the fetch below, which can block for its whole
            # timeout: if this becomes the anchor it has to be the moment
            # this frame was decoded, not the moment the fetch gave up.
            now = _utc_now()
        elif time.monotonic() - self._last_attempt_at < self.REFRESH_INTERVAL_S:
            return False
        wall = None
        if self.supports_program_date_time:
            try:
                if self._variant_url is None:
                    self._variant_url = self._resolve_variant_url()
                _, text = self._fetch(self._variant_url)
                wall = self._parse_program_date_time(text)
            except Exception:
                pass
            finally:
                # Stamped when the attempt ends, and on failure too: the
                # interval is then time spent decoding between fetches, even
                # when each fetch hangs for its full timeout. Stamping only on
                # success is what let a failing playlist be refetched on
                # every frame.
                self._last_attempt_at = time.monotonic()
        if wall is None:
            if self.anchor_wall is None:
                self.anchor_wall = now
                self.anchor_pts_ms = current_pts_ms
                self.time_source = "epoch_wall_clock"
            return False

        # How far we slipped behind live since the previous anchor. `wall` is
        # the playlist's newest PROGRAM-DATE-TIME (the live edge); the old
        # anchor extrapolated to the current PTS says where our decode
        # position believes it is. Decoding slower than real time advances
        # PTS slower than the live edge advances, so the difference is the
        # slippage. Both sides come from the stream's own clock, so a skewed
        # local clock cancels out -- which matters here, where the sandbox's
        # PDT runs several seconds ahead of this machine.
        predicted = self.seen_at(current_pts_ms)
        if predicted is not None:
            self.drift_since_connect += (wall - predicted).total_seconds()

        self.anchor_wall = wall
        self.anchor_pts_ms = current_pts_ms
        self.time_source = "program_date_time"
        return True

    def reset(self):
        """Drop the anchor (used on reconnect/epoch bump so a stale anchor is
        never extrapolated across a discontinuity). The next refresh() anchors
        at once, so the new epoch is anchored on its first frame."""
        self.anchor_wall = None
        self.anchor_pts_ms = None
        self.time_source = None
        self._last_attempt_at = None
        # A reconnect re-enters at the live edge, so accumulated slippage
        # from the previous connection no longer describes where we are.
        self.drift_since_connect = 0.0

    def seen_at(self, pts_ms):
        """Best-known absolute UTC datetime for a frame at this pts_ms, or
        None before the epoch's first refresh()."""
        if self.anchor_wall is None:
            return None
        delta_s = (pts_ms - self.anchor_pts_ms) / 1000.0
        return self.anchor_wall + timedelta(seconds=delta_s)


# --------------------------------------------------------------------------
# Live frame reader
# --------------------------------------------------------------------------

class LiveFrameReader:
    """Read a live stream on a worker thread, always yielding the newest frame.

    Unlike the file reader, a full queue here means inference is behind the
    stream. The oldest frame is discarded rather than blocking the reader,
    which keeps latency bounded instead of letting it grow without limit.

    Reconnects automatically: live streams drop, and a tracker that dies on the
    first hiccup is useless for a camera that runs for days.
    """

    # Reconnect waits double from 2s up to this cap (GOV-ING-006), after a
    # failed open and after a drop alike.
    RECONNECT_BACKOFF_CAP_S = 30.0
    # A connection that delivered frames for this long was healthy, so the
    # next wait starts from 2s again. One that died sooner counts as another
    # failure: a source that accepts and then drops us is not hammered.
    STABLE_CONNECTION_S = 10.0

    def __init__(self, url, buffer=2, reconnect=True,
                 max_drift_seconds=6.0, fallback_url=None, timestamp_url=None):
        self.url = url
        self.fallback_url = fallback_url if fallback_url and fallback_url != url else None
        self.timestamp_url = timestamp_url or url
        self.queue = queue.Queue(maxsize=max(1, buffer))
        self.reconnect = reconnect
        # Reconnect once this connection has fallen this far behind the live
        # edge, so the detector keeps showing roughly what the operator is
        # watching rather than drifting further behind for the whole run.
        # Dropping the connection is the only way back to live: FFmpeg has
        # no seek on a live HLS playlist, and a fresh open re-enters at
        # live_start_index. 0 disables the check. Bounded by the anchor's
        # refresh interval, so a resync lands within ~30s of the threshold
        # being crossed, and never mid-stall (drift is only sampled on a
        # successful playlist fetch).
        self.max_drift_seconds = max_drift_seconds
        self.resyncs = 0

        self.stopped = threading.Event()
        self.connected = threading.Event()
        self.finished = threading.Event()
        self.stall_timeout = 180.0  # give up only after a long silence
        self.dropped = 0
        self.reconnects = 0
        self.backoff_waits = collections.deque(maxlen=16)  # recent waits, seconds
        self.width = 0
        self.height = 0
        self.fps = 0.0
        self.transport = None
        self._error = None
        self.thread = threading.Thread(target=self._reader, daemon=True)

        # -- absolute time anchoring (see ProgramDateTimeAnchor) --
        # Frames may come from RTSP while absolute time comes from the same
        # camera's HLS program-date-time metadata, or failing that from one
        # machine-clock reading per epoch. The pairing is reset on every
        # reconnect/transport switch; per-frame arrival time is never used.
        self._anchor = ProgramDateTimeAnchor(self.timestamp_url)
        self.epoch_id = 0
        self._last_pts_ms = None  # last raw pts seen, to detect a discontinuity
        # Set by poll() to describe the frame just returned.
        self.last_pts_ms = None
        self.last_epoch_id = None
        self.last_seen_at = None
        self.last_time_source = None

    # -- lifecycle ---------------------------------------------------------

    def open(self, timeout=40):
        """Start the reader and block until the first connection succeeds."""
        self.thread.start()
        if not self.connected.wait(timeout=timeout):
            self.stop()
            raise TimeoutError(
                f"could not open stream within {timeout}s (endpoint redacted)"
                + (f" ({self._error})" if self._error else "")
            )
        return self

    def _connect(self):
        candidates = [self.url]
        if self.fallback_url:
            candidates.append(self.fallback_url)
        for candidate in candidates:
            with _native_stderr_redacted():
                cap = cv2.VideoCapture(candidate, cv2.CAP_FFMPEG)
            if not cap.isOpened():
                cap.release()
                continue
            # Keep OpenCV's own buffer shallow; our queue handles staleness.
            cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
            self.width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
            self.height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
            self.fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
            scheme = urllib.parse.urlparse(candidate).scheme.lower()
            self.transport = "rtsp" if scheme in {"rtsp", "rtsps"} else "hls"
            return cap
        return None

    def _wait_to_reconnect(self, attempt, why):
        """Back off before reconnect number `attempt` of a run of failures:
        2s, 4s, 8s ... capped at RECONNECT_BACKOFF_CAP_S. Stays responsive to
        stop(), and returns True if that is what ended the wait."""
        delay = min(2.0 ** attempt, self.RECONNECT_BACKOFF_CAP_S)
        self.backoff_waits.append(delay)
        print(f"[feed] stream {why}; reconnecting in {delay:.0f}s (attempt {attempt})", flush=True)
        return self.stopped.wait(delay)

    def _reader(self):
        attempt = 0
        first_connection = True
        while not self.stopped.is_set():
            cap = self._connect()
            if cap is None:
                attempt += 1
                self._error = "stream did not open"
                if not self.reconnect or self._wait_to_reconnect(attempt, "did not open"):
                    break
                self.reconnects += 1
                continue

            connected_at = time.monotonic()
            why = "dropped"
            self.connected.set()

            if not first_connection:
                # A reconnect is a new stream epoch: prior PTS values are not
                # comparable to what comes next (GOV-ING-009 discontinuity).
                self.epoch_id += 1
            first_connection = False
            self._anchor.reset()
            self._last_pts_ms = None

            while not self.stopped.is_set():
                success, frame = cap.read()
                if not success:
                    break  # stream dropped; fall through to reconnect

                pts_ms = cap.get(cv2.CAP_PROP_POS_MSEC)
                if self._last_pts_ms is not None and pts_ms < self._last_pts_ms:
                    # PTS went backwards: the sandbox's simulated-live loop
                    # restarting mid-connection. New epoch, fresh anchor.
                    self.epoch_id += 1
                    self._anchor.reset()
                self._last_pts_ms = pts_ms

                # Every frame asks; the anchor decides what is due (it anchors
                # at once after a reset, then refreshes on its own pace).
                unanchored = self._anchor.time_source is None
                refreshed = self._anchor.refresh(pts_ms)
                if unanchored:
                    print(f"[feed] epoch {self.epoch_id}: time anchored from "
                          f"{self._anchor.time_source}", flush=True)
                if refreshed:
                    # Fell too far behind live: drop this connection so the
                    # loop below reopens at the live edge. Deliberately reuses
                    # the ordinary reconnect path (epoch bump, anchor reset,
                    # counters) rather than adding a second way to restart a
                    # stream -- a resync IS a discontinuity, and consumers
                    # already handle epochs correctly.
                    # Guarded on self.reconnect: under --no-reconnect there is
                    # nothing to reopen with, so breaking here would end the
                    # stream outright instead of resyncing it.
                    if (self.reconnect and self.max_drift_seconds
                            and self._anchor.drift_since_connect > self.max_drift_seconds):
                        self.resyncs += 1
                        why = "fell behind live"
                        break

                # seen_at is fixed here, on the reader thread, under the
                # anchor and epoch this frame was decoded in. By the time the
                # frame is polled the anchor may belong to a later epoch, and
                # extrapolating that one back to this pts gives a wrong time.
                self._push((frame, pts_ms, self.epoch_id, self._anchor.seen_at(pts_ms),
                            self._anchor.time_source))

            cap.release()
            if not self.reconnect or self.stopped.is_set():
                break
            if time.monotonic() - connected_at >= self.STABLE_CONNECTION_S:
                attempt = 0
            attempt += 1
            if self._wait_to_reconnect(attempt, why):
                break
            self.reconnects += 1

        self.connected.set()  # unblock open() even on failure
        self.finished.set()
        self.queue.put(_EOS)

    def _push(self, item):
        """Enqueue a (frame, pts_ms, epoch_id, seen_at, time_source) item,
        discarding the oldest if we are behind."""
        try:
            self.queue.put_nowait(item)
        except queue.Full:
            try:
                self.queue.get_nowait()
                self.dropped += 1
            except queue.Empty:
                pass
            try:
                self.queue.put_nowait(item)
            except queue.Full:
                pass

    def poll(self, timeout=0.05):
        """Non-blocking-ish read. Returns (status, frame).

        status is one of:
            "frame"   - a frame is available
            "waiting" - nothing yet; the stream is mid-stall or reconnecting
            "eos"     - the stream is genuinely finished

        Callers must keep pumping their UI on "waiting". A stalled HLS segment
        can take 30s to time out, and a loop that blocks through that leaves the
        window unresponsive - keypresses and the close button included.

        On "frame", last_pts_ms/last_epoch_id/last_seen_at/last_time_source
        describe that same frame (last_seen_at is the best-known absolute UTC
        datetime, worked out when the frame was decoded, and last_time_source
        says whether it rests on "program_date_time" or "epoch_wall_clock").
        """
        try:
            item = self.queue.get(timeout=timeout)
        except queue.Empty:
            if self.stopped.is_set() or self.finished.is_set():
                return "eos", None
            return "waiting", None
        if item is _EOS:
            return "eos", None
        frame, pts_ms, epoch_id, seen_at, time_source = item
        self.last_pts_ms = pts_ms
        self.last_epoch_id = epoch_id
        self.last_seen_at = seen_at
        self.last_time_source = time_source
        return "frame", frame

    def stop(self):
        self.stopped.set()
        try:
            while True:
                self.queue.get_nowait()
        except queue.Empty:
            pass
        self.thread.join(timeout=3.0)
