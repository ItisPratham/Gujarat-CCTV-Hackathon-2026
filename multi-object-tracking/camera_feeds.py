"""
Live camera feed discovery and streaming
========================================
Talks to the corp8 ingest API, resolves HLS URLs, and provides a frame reader
built for live sources rather than files.

The important difference from the file reader in tracking_common: a live stream
cannot be slowed down. If inference is slower than the stream, buffering frames
just accumulates latency until the display is minutes behind reality. This
reader drops stale frames instead, so what you see is always current.

CLI:
    python camera_feeds.py --list           # list cameras from the API
    python camera_feeds.py --probe          # test which ones actually decode
    python camera_feeds.py --probe --id 13  # test one
"""

import argparse
import json
import os
import queue
import threading
import time
import urllib.request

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
os.environ.setdefault(
    "OPENCV_FFMPEG_CAPTURE_OPTIONS",
    "timeout;60000000|rw_timeout;60000000",
)

import cv2  # noqa: E402  (must follow the env var above)


def quiet_ffmpeg():
    """Silence FFmpeg's per-frame chatter on flaky streams.

    cv2.setLogLevel moved under cv2.utils.logging in OpenCV 5.
    """
    try:
        import cv2.utils.logging as cvlog
        cvlog.setLogLevel(0)
    except Exception:
        try:
            cv2.setLogLevel(0)
        except Exception:
            pass


API_URL = "https://live.corp8.cloud/api/ingest"
BASE_URL = "https://live.corp8.cloud"

# Distinct end-of-stream marker. A plain None cannot be used because an empty
# queue and a finished stream must not look the same to the consumer.
_EOS = object()

# The API rejects urllib's default User-Agent with 403.
UA = "Mozilla/5.0"


# --------------------------------------------------------------------------
# Discovery
# --------------------------------------------------------------------------

def fetch_cameras(timeout=20):
    """Return the camera list from the ingest API."""
    req = urllib.request.Request(API_URL, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.load(resp)["cameras"]


def hls_url(camera):
    """Absolute HLS URL for a camera record."""
    return BASE_URL + camera["hls_live_url"]


def resolve_source(camera_id, cameras=None):
    """Resolve a camera id to a playable HLS URL.

    Raises LookupError if the id is not in the API listing.
    """
    cameras = cameras if cameras is not None else fetch_cameras()
    for c in cameras:
        if str(c["id"]) == str(camera_id):
            return hls_url(c), c
    known = ", ".join(str(c["id"]) for c in cameras)
    raise LookupError(f"camera id {camera_id!r} not found. Available: {known}")


def describe_camera(c):
    dims = f"{c.get('width')}x{c.get('height')}" if c.get("width") else "unknown"
    return (f"cam {c['id']} | {c.get('location', '')} | "
            f"{c.get('codec') or 'codec?'} {dims} @{c.get('fps') or '?'}")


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

    def __init__(self, url, buffer=2, reconnect=True, max_retries=0, name="live"):
        self.url = url
        self.queue = queue.Queue(maxsize=max(1, buffer))
        self.reconnect = reconnect
        self.max_retries = max_retries  # 0 = unlimited
        self.name = name

        self.stopped = threading.Event()
        self.connected = threading.Event()
        self.finished = threading.Event()
        self.stall_timeout = 180.0  # give up only after a long silence
        self.dropped = 0
        self.reconnects = 0
        self.last_frame_at = None
        self.width = 0
        self.height = 0
        self.fps = 0.0
        self._error = None
        self.thread = threading.Thread(target=self._reader, daemon=True)

    # -- lifecycle ---------------------------------------------------------

    def open(self, timeout=40):
        """Start the reader and block until the first connection succeeds."""
        self.thread.start()
        if not self.connected.wait(timeout=timeout):
            self.stop()
            raise TimeoutError(
                f"could not open stream within {timeout}s: {self.url}"
                + (f" ({self._error})" if self._error else "")
            )
        return self

    def _connect(self):
        cap = cv2.VideoCapture(self.url, cv2.CAP_FFMPEG)
        if not cap.isOpened():
            cap.release()
            return None
        # Keep OpenCV's own buffer shallow; our queue handles staleness.
        cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
        self.width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
        self.height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        self.fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
        return cap

    def _reader(self):
        attempt = 0
        while not self.stopped.is_set():
            cap = self._connect()
            if cap is None:
                attempt += 1
                self._error = "stream did not open"
                if not self.reconnect or (self.max_retries and attempt >= self.max_retries):
                    break
                # Back off, but stay responsive to stop().
                if self.stopped.wait(min(2 * attempt, 15)):
                    break
                self.reconnects += 1
                continue

            attempt = 0
            self.connected.set()

            while not self.stopped.is_set():
                success, frame = cap.read()
                if not success:
                    break  # stream dropped; fall through to reconnect
                self._push(frame)

            cap.release()
            if not self.reconnect or self.stopped.is_set():
                break
            self.reconnects += 1

        self.connected.set()  # unblock open() even on failure
        self.finished.set()
        self.queue.put(_EOS)

    def _push(self, frame):
        """Enqueue a frame, discarding the oldest if we are behind."""
        try:
            self.queue.put_nowait(frame)
        except queue.Full:
            try:
                self.queue.get_nowait()
                self.dropped += 1
            except queue.Empty:
                pass
            try:
                self.queue.put_nowait(frame)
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
        """
        try:
            item = self.queue.get(timeout=timeout)
        except queue.Empty:
            if self.stopped.is_set() or self.finished.is_set():
                return "eos", None
            return "waiting", None
        if item is _EOS:
            return "eos", None
        self.last_frame_at = time.time()
        return "frame", item

    def read(self, timeout=None):
        """Blocking read. Returns the newest frame, or None when finished.

        An empty queue is not the end of the stream: a reconnect can legitimately
        take a minute. Waiting is only abandoned after `stall_timeout` of total
        silence, or once the reader thread has actually given up.
        """
        deadline = time.time() + (timeout if timeout is not None else self.stall_timeout)
        while True:
            status, frame = self.poll(timeout=1.0)
            if status == "frame":
                return frame
            if status == "eos":
                return None
            if time.time() >= deadline:
                self._error = "stream stalled"
                return None

    @property
    def waiting(self):
        """True when the reader is between connections."""
        return not self.finished.is_set() and self.queue.empty()

    def stop(self):
        self.stopped.set()
        try:
            while True:
                self.queue.get_nowait()
        except queue.Empty:
            pass
        self.thread.join(timeout=3.0)


def buffer_advice(width, height, buffer, infer_fps=20.0, segment_s=10.0):
    """Describe what a given buffer depth costs and covers.

    Frames arrive in 10s bursts and then stop. A buffer only smooths that gap if
    it holds enough frames to keep the consumer fed through it, and full-res
    frames are not cheap: 1280x960x3 is 3.7 MB each.
    """
    per_frame = width * height * 3 / 1e6  # MB
    needed = int(infer_fps * segment_s)
    return (f"~{per_frame * buffer:.0f} MB, covers {buffer / infer_fps:.1f}s "
            f"of the ~{segment_s:.0f}s segment gap (~{needed} frames covers it fully)")


# --------------------------------------------------------------------------
# Probing
# --------------------------------------------------------------------------

def probe(camera, seconds=0.0):
    """Check whether a camera's HLS stream opens and decodes.

    With `seconds > 0` the stream is sampled for that long and the delivered
    frame rate is measured. Throughput is what actually decides whether a camera
    is usable: streams on this network range from ~3 to ~22 FPS, and the slow
    ones stall for up to 30s at a time regardless of how fast inference is.
    """
    url = hls_url(camera)
    t0 = time.time()
    cap = cv2.VideoCapture(url, cv2.CAP_FFMPEG)
    open_s = time.time() - t0
    base = {"id": camera["id"], "seconds": open_s, "shape": None,
            "fps": None, "stalls": 0}

    if not cap.isOpened():
        cap.release()
        return {**base, "ok": False, "reason": "open failed"}

    success, frame = cap.read()
    if not success:
        cap.release()
        return {**base, "ok": False, "reason": "opened but no frame"}
    base["shape"] = frame.shape

    if seconds > 0:
        n, stalls = 1, 0
        start = last = time.time()
        while time.time() - start < seconds:
            success, _ = cap.read()
            now = time.time()
            if not success:
                break
            if now - last > 1.0:
                stalls += 1
            last = now
            n += 1
        elapsed = time.time() - start
        base["fps"] = n / elapsed if elapsed else 0.0
        base["stalls"] = stalls

    cap.release()
    return {**base, "ok": True, "reason": ""}


def probe_all(cameras, workers=8, seconds=0.0):
    import concurrent.futures as cf
    # Measuring throughput in parallel makes the streams compete for bandwidth
    # and understates every one of them, so timed probes run serially.
    if seconds > 0:
        return [probe(c, seconds) for c in cameras]
    with cf.ThreadPoolExecutor(max_workers=workers) as ex:
        return list(ex.map(probe, cameras))


# --------------------------------------------------------------------------
# CLI
# --------------------------------------------------------------------------

def main():
    parser = argparse.ArgumentParser(description="Camera feed discovery")
    parser.add_argument("--list", action="store_true", help="List cameras from the API")
    parser.add_argument("--probe", action="store_true",
                        help="Test which cameras actually decode (slow)")
    parser.add_argument("--id", type=str, default=None, help="Restrict to one camera id")
    parser.add_argument("--seconds", type=float, default=0.0,
                        help="With --probe, sample each stream this long to "
                             "measure delivered FPS (e.g. 15). Runs serially.")
    args = parser.parse_args()

    if not (args.list or args.probe):
        args.list = True

    quiet_ffmpeg()
    cameras = fetch_cameras()
    if args.id:
        cameras = [c for c in cameras if str(c["id"]) == str(args.id)]
        if not cameras:
            print(f"No camera with id {args.id}")
            return

    if args.list:
        print(f"{len(cameras)} cameras\n")
        print(f"{'id':>4}  {'codec':6} {'resolution':12} {'fps':>6}  location")
        print("-" * 78)
        for c in cameras:
            dims = f"{c.get('width')}x{c.get('height')}" if c.get("width") else "-"
            print(f"{c['id']:>4}  {c.get('codec') or '-':6} {dims:12} "
                  f"{c.get('fps') or 0:>6.1f}  {c.get('location', '')[:38]}")

    if args.probe:
        mode = f", sampling {args.seconds:.0f}s each" if args.seconds else ""
        print(f"\nProbing {len(cameras)} streams{mode} (this takes a while)...\n")
        results = probe_all(cameras, seconds=args.seconds)
        by_id = {str(c["id"]): c for c in cameras}
        working = [r for r in results if r["ok"]]

        header = f"{'id':>4}  {'status':6} {'codec':6} {'decoded':12} {'open':>5}"
        if args.seconds:
            header += f" {'fps':>6} {'stalls':>7}"
        print(header + "  location")
        print("-" * (92 if args.seconds else 78))

        for r in sorted(results, key=lambda r: int(r["id"])):
            c = by_id[str(r["id"])]
            shape = f"{r['shape'][1]}x{r['shape'][0]}" if r["shape"] else r["reason"]
            line = (f"{r['id']:>4}  {'OK' if r['ok'] else 'FAIL':6} "
                    f"{c.get('codec') or '-':6} {shape:12} {r['seconds']:>5.1f}")
            if args.seconds:
                fps = f"{r['fps']:.1f}" if r["fps"] is not None else "-"
                line += f" {fps:>6} {r['stalls']:>7}"
            print(line + f"  {c.get('location', '')[:30]}")

        print(f"\n{len(working)}/{len(results)} streams decoded.")
        if working:
            ranked = sorted(working, key=lambda r: int(r["id"]))
            print("Working ids: " + " ".join(str(r["id"]) for r in ranked))
            if args.seconds:
                best = sorted((r for r in working if r["fps"]),
                              key=lambda r: -r["fps"])[:5]
                if best:
                    print("Fastest:     " + ", ".join(
                        f"{r['id']} ({r['fps']:.1f} fps)" for r in best))


if __name__ == "__main__":
    main()
