#!/usr/bin/env python3
"""Local checks of the feed reader against real streams, with no camera.

ffmpeg publishes test patterns into a scratch MediaMTX on 127.0.0.1 and
LiveFrameReader reads them back over RTSP/TCP, signed in the way the sandbox
asks (user and password in the URL):

  1. mixed codecs and sizes: H.264 and HEVC at three resolutions and rates
  2. time follows PTS: a stream whose frames are unevenly spaced
  3. joining in the middle of a GOP: the decoder's errors are logged, not
     fatal, and neither they nor a failed open put an endpoint in the log
  4. feed restart: the publisher is killed and started again
  5. recording times follow PTS (recording_ingest_worker.tracked_frames)
  6. with --worker: a short observation_worker run on one of the streams

Needs `mediamtx` and `ffmpeg` on PATH and takes about a minute, so it is not
a CI check. Run from the repository root:

    multi-object-tracking/.venv/bin/python multi-object-tracking/local_feed_test.py

Everything stays on this machine. MediaMTX gets a free port of its own (never
the backend relay's), its config and the one synthetic clip live in a
temporary directory that is removed, and every process started here is killed
on the way out.
"""

import base64
import contextlib
import io
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

# Short timeouts: everything is local, so a hang should fail the run quickly.
os.environ["OPENCV_FFMPEG_CAPTURE_OPTIONS"] = "rtsp_transport;tcp|timeout;5000000"

import camera_feeds  # noqa: E402

READER, PASSWORD = "reader", "local-test-secret"
WALL = "epoch_wall_clock"
processes = []


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def start(args, **kwargs):
    proc = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL, **kwargs)
    processes.append(proc)
    return proc


def stop(proc):
    proc.kill()
    proc.wait()


def start_mediamtx(tmp, port):
    """RTSP over TCP only, on 127.0.0.1; reading needs the sign-in pair."""
    config = Path(tmp) / "mediamtx.yml"
    config.write_text(f"""\
logLevel: warn
rtspAddress: 127.0.0.1:{port}
rtspTransports: [tcp]
rtmp: no
hls: no
webrtc: no
srt: no
moq: no
api: no
authInternalUsers:
  - user: any
    pass:
    ips: ['127.0.0.1']
    permissions:
      - action: publish
  - user: {READER}
    pass: {PASSWORD}
    ips: ['127.0.0.1']
    permissions:
      - action: read
paths:
  all_others:
""")
    start(["mediamtx", str(config)], cwd=tmp)
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        with contextlib.suppress(OSError), socket.create_connection(("127.0.0.1", port), timeout=0.5):
            return
        time.sleep(0.1)
    raise RuntimeError("mediamtx did not start listening")


def encoder(codec, gop):
    if codec == "h264":
        return ["-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency", "-g", str(gop)]
    return ["-c:v", "libx265", "-preset", "ultrafast", "-tune", "zerolatency",
            "-x265-params", f"keyint={gop}:min-keyint={gop}:log-level=error"]


def publish(port, path, codec, size, rate, gop=None, select=None):
    """Publish a live test pattern. `select` keeps only some frames, with
    their original timestamps, for a stream that is not evenly spaced."""
    spacing = ["-vf", f"select='{select}'", "-fps_mode", "passthrough"] if select else []
    proc = start(["ffmpeg", "-hide_banner", "-loglevel", "error", "-re",
                  "-f", "lavfi", "-i", f"testsrc2=size={size}:rate={rate}",
                  *spacing, *encoder(codec, gop or rate), "-pix_fmt", "yuv420p",
                  "-f", "rtsp", "-rtsp_transport", "tcp", f"rtsp://127.0.0.1:{port}/{path}"])
    # Wait until MediaMTX serves it, so a reader's first open is not a retry.
    sign_in = base64.b64encode(f"{READER}:{PASSWORD}".encode()).decode()
    describe = (f"DESCRIBE rtsp://127.0.0.1:{port}/{path} RTSP/1.0\r\nCSeq: 1\r\n"
                f"Authorization: Basic {sign_in}\r\n\r\n").encode()
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        with socket.create_connection(("127.0.0.1", port), timeout=2) as sock:
            sock.sendall(describe)
            if sock.recv(32).startswith(b"RTSP/1.0 200"):
                return proc
        time.sleep(0.2)
    raise RuntimeError(f"ffmpeg did not start publishing {path}")


def url(port, path, password=PASSWORD):
    return f"rtsp://{READER}:{password}@127.0.0.1:{port}/{path}"


def read(reader, seconds=None, until=None, limit=60):
    """Poll frames for `seconds`, or until `until(reader)` is true. Returns
    [(shape, pts_ms, epoch_id, seen_at, time_source)]."""
    frames = []
    started = time.monotonic()
    while time.monotonic() - started < (seconds or limit):
        status, frame = reader.poll(timeout=0.2)
        assert status != "eos", "the reader gave up"
        if status == "frame":
            frames.append((frame.shape, reader.last_pts_ms, reader.last_epoch_id,
                           reader.last_seen_at, reader.last_time_source))
        if until is not None and until(reader):
            return frames
    assert until is None, f"timed out after {limit}s"
    return frames


@contextlib.contextmanager
def log_captured(tmp):
    """Everything a worker would log: stdout, and stderr down at the file
    descriptor, which is where libav writes. Yields a list that receives the
    text on exit."""
    captured = []
    out = io.StringIO()
    saved = os.dup(2)
    with open(Path(tmp) / "stderr.log", "w+") as err:
        os.dup2(err.fileno(), 2)
        try:
            with contextlib.redirect_stdout(out):
                yield captured
        finally:
            os.dup2(saved, 2)
            os.close(saved)
            err.seek(0)
            captured.append(out.getvalue() + err.read())


def assert_no_endpoint(log, port):
    for secret in (PASSWORD, f"{READER}:", f"127.0.0.1:{port}", "rtsp://"):
        assert secret not in log, f"{secret!r} reached the log:\n{log}"


def opened(port, path, **kwargs):
    reader = camera_feeds.LiveFrameReader(url(port, path), buffer=64, **kwargs)
    return reader.open(timeout=30)


# --------------------------------------------------------------------------

def check_mixed_codecs_and_sizes(port, tmp):
    streams = [("h264", "960x576", 15), ("hevc", "1920x1080", 25), ("h264", "2560x1440", 10),
               ("hevc", "2560x1440", 10)]
    for index, (codec, size, rate) in enumerate(streams):
        publish(port, f"mixed{index}", codec, size, rate)
    summary = []
    for index, (codec, size, rate) in enumerate(streams):
        width, height = map(int, size.split("x"))
        reader = opened(port, f"mixed{index}")
        try:
            frames = read(reader, seconds=4)
        finally:
            reader.stop()
        assert (reader.width, reader.height) == (width, height), (reader.width, reader.height)
        assert len(frames) >= rate * 2, f"{codec} {size}: only {len(frames)} frames in 4s"
        assert {shape for shape, *_ in frames} == {(height, width, 3)}
        pts = [pts_ms for _shape, pts_ms, *_ in frames]
        steps = sorted(later - earlier for earlier, later in zip(pts, pts[1:]))
        # PTS never goes back, and advances at the stream's own rate, which
        # differs from one stream to the next.
        assert steps[0] >= 0, f"{codec} {size}: PTS went backwards"
        assert abs(steps[len(steps) // 2] - 1000 / rate) < 2, f"{codec} {size}@{rate}: median PTS step {steps[len(steps) // 2]}ms"
        assert {(epoch, source) for *_, epoch, _seen_at, source in frames} == {(0, WALL)}
        summary.append(f"{codec} {size}@{rate} {len(frames)} frames")
    return "; ".join(summary)


def check_time_follows_pts(port, tmp):
    # 30 frames a second with seven of every ten removed: three frames 33ms
    # apart, then a 267ms gap. No constant frame rate reproduces that, so
    # times that show it came from PTS and not from CAP_PROP_FPS.
    publish(port, "uneven", "h264", "640x360", 30, gop=30, select=r"lt(mod(n\,10)\,3)")
    reader = opened(port, "uneven")
    try:
        frames = read(reader, seconds=5)
    finally:
        reader.stop()
    assert reader.dropped == 0
    pts = [pts_ms for _shape, pts_ms, *_ in frames]
    steps = [later - earlier for earlier, later in zip(pts, pts[1:])]
    short, long = [s for s in steps if s < 50], [s for s in steps if s > 200]
    assert len(short) >= 10 and len(long) >= 5, f"PTS steps do not show the stream's spacing: {steps[:12]}"
    assert len(short) + len(long) == len(steps), sorted(set(round(s) for s in steps))
    # seen_at is the epoch's one clock reading plus the PTS delta, exactly,
    # and that reading was taken when the stream was joined.
    first_pts, first_seen_at = pts[0], frames[0][3]
    for _shape, pts_ms, _epoch, seen_at, source in frames:
        assert source == WALL and seen_at == first_seen_at + timedelta(milliseconds=pts_ms - first_pts)
    age = (datetime.now(timezone.utc) - first_seen_at).total_seconds()
    assert 0 <= age < 15, f"first frame anchored {age:.1f}s from now"
    return (f"declared {reader.fps:.0f} fps; PTS steps of ~{sum(short) / len(short):.0f}ms and "
            f"~{sum(long) / len(long):.0f}ms; seen_at = anchor + PTS delta on {len(frames)} frames")


def check_join_mid_gop_and_failed_open_logs(port, tmp):
    # Ten-second GOPs, joined three seconds in: the decoder starts on frames
    # whose references it never received.
    summary = []
    for codec in ("hevc", "h264"):
        publish(port, f"join-{codec}", codec, "1280x720", 25, gop=250)
    time.sleep(3)
    for codec in ("hevc", "h264"):
        with log_captured(tmp) as captured:
            camera_feeds.quiet_ffmpeg()
            reader = opened(port, f"join-{codec}")
            try:
                frames = read(reader, seconds=4)
            finally:
                reader.stop()
        log = captured[0]
        assert len(frames) >= 50, f"{codec}: only {len(frames)} frames after the join"
        assert reader.reconnects == 0, f"{codec}: {reader.reconnects} reconnects after the join"
        assert_no_endpoint(log, port)
        complaints = [line for line in log.splitlines() if line.startswith(f"[{codec} @")]
        if codec == "hevc":
            # libav's HEVC decoder reports each missing reference; H.264's
            # waits for a keyframe without a word.
            assert complaints, f"no decoder error reached the log:\n{log}"
        summary.append(f"{codec} {len(frames)} frames, {len(complaints)} decoder lines logged")

    # A failed open: wrong password, then a port nothing listens on.
    with log_captured(tmp) as captured:
        camera_feeds.quiet_ffmpeg()
        assert camera_feeds.LiveFrameReader(url(port, "join-h264", "wrong-" + PASSWORD))._connect() is None
        closed = free_port()
        assert camera_feeds.LiveFrameReader(url(closed, "join-h264"))._connect() is None
    log = captured[0]
    assert "[feed] " in log and "401 Unauthorized" in log, log
    assert "Connection to tcp://<redacted> failed" in log, log
    assert_no_endpoint(log, port)
    assert f"127.0.0.1:{closed}" not in log, log
    return "; ".join(summary) + "; failed opens logged with the reason and no endpoint"


def check_feed_restart(port, tmp):
    def publisher():
        return publish(port, "restart", "h264", "640x360", 15, gop=15)

    feed = publisher()
    with log_captured(tmp) as captured:
        reader = opened(port, "restart")
        try:
            before = read(reader, seconds=3)
            stop(feed)
            # It notices the drop, waits 2s, fails to reopen, and waits 4s,
            # during which the feed comes back.
            read(reader, until=lambda r: len(r.backoff_waits) >= 2)
            publisher()
            after = read(reader, until=lambda r: r.last_epoch_id == 1 and r.queue.qsize() == 0)
            after += read(reader, seconds=2)
        finally:
            reader.stop()
    log = captured[0]
    waits = list(reader.backoff_waits)
    assert waits == [2, 4], waits
    assert reader.reconnects == 2, reader.reconnects
    resumed = [frame for frame in after if frame[2] == 1]
    assert len(resumed) >= 20, f"only {len(resumed)} frames after the restart"
    # A new epoch: PTS starts over, and the epoch is anchored to the clock
    # again, so its times carry on after the old epoch's instead of repeating.
    assert resumed[0][1] < before[-1][1], (resumed[0][1], before[-1][1])
    gap = (resumed[0][3] - before[-1][3]).total_seconds()
    assert resumed[0][4] == WALL and 5 <= gap <= 20, f"{gap:.1f}s between epochs"
    assert log.count("[feed] stream dropped; reconnecting in 2s (attempt 1)") == 1, log
    assert log.count("[feed] stream did not open; reconnecting in 4s (attempt 2)") == 1, log
    assert "[feed] epoch 1: time anchored from epoch_wall_clock" in log, log
    assert_no_endpoint(log, port)
    return (f"reconnects 0 -> {reader.reconnects}, waits {waits}s, {len(resumed)} frames in epoch 1, "
            f"{gap:.1f}s between the epochs' times")


def check_recording_times_follow_pts(port, tmp):
    import recording_ingest_worker as ingest

    # The same uneven spacing as above, as a file with B-frames.
    clip = str(Path(tmp) / "uneven.mp4")
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-f", "lavfi",
                    "-i", "testsrc2=size=320x240:rate=30", "-vf", r"select='lt(mod(n\,10)\,3)'",
                    "-fps_mode", "passthrough", "-frames:v", "45", "-c:v", "libx264", "-bf", "2",
                    "-pix_fmt", "yuv420p", clip], check=True)
    packets = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                              "packet=pts_time", "-of", "csv=p=0", clip],
                             check=True, capture_output=True, text=True).stdout.split()
    container = sorted(float(line.split(",")[0]) for line in packets)
    container = [round((pts - container[0]) * 1000) for pts in container]
    assert len(container) == 45 and max(b - a for a, b in zip(container, container[1:])) > 200

    class NoTracker:
        def track(self, frame, **_kwargs):
            return [frame.shape]

    fps, _frames = ingest.get_video_fps(clip)
    for stride in (1, 3):
        got = [(idx, pts_ms) for idx, pts_ms, _result in ingest.tracked_frames(NoTracker(), clip, stride)]
        want = [(idx, container[idx]) for idx in range(stride - 1, 45, stride)]
        assert all(i == j and abs(a - b) <= 1 for (i, a), (j, b) in zip(got, want)) and len(got) == len(want), (
            f"stride {stride}: {got[:6]} != {want[:6]}")
    by_rate = [round(idx / fps * 1000) for idx in range(45)]
    wrong = sum(abs(a - b) > 1 for a, b in zip(by_rate, container))
    assert wrong > 30, "the clip does not tell PTS from frame index over CAP_PROP_FPS"
    return f"45 frames match the container's PTS at stride 1 and 3; index/CAP_PROP_FPS would misplace {wrong}"


def check_worker_runs(port, tmp):
    # The real vehicle worker on a 1080p HEVC stream, reporting to a port
    # nothing listens on: it has nothing to report, it only has to keep going.
    publish(port, "worker", "hevc", "1920x1080", 25)
    here = Path(__file__).resolve().parent
    run = subprocess.run(
        [sys.executable, "-u", str(here / "observation_worker.py"), "--camera-id", "local-test",
         "--url", url(port, "worker"), "--report-to", "http://127.0.0.1:9",
         "--model", "yolo11n.pt", "--imgsz", "640", "--duration", "12",
         "--telemetry-dir", str(Path(tmp) / "telemetry")],
        cwd=here, capture_output=True, text=True, timeout=300,
        env={**os.environ, "SENTINEL_FORCE_CPU_PLATES": "1"})  # as the backend starts it on macOS
    log = run.stdout + run.stderr
    assert run.returncode == 0 and "Duration reached" in log, log[-2000:]
    assert "Connected over rtsp: 1920x1080" in log, log[-2000:]
    assert "[feed] epoch 0: time anchored from epoch_wall_clock" in log, log[-2000:]
    assert_no_endpoint(log, port)
    done = next(line.strip() for line in log.splitlines() if "Done - " in line)
    return f"exit 0 on hevc 1920x1080; {done}"


def main():
    for tool in ("mediamtx", "ffmpeg", "ffprobe"):
        if shutil.which(tool) is None:
            print(f"SKIP: {tool} is not on PATH")
            return 2
    checks = [check_mixed_codecs_and_sizes, check_time_follows_pts,
              check_join_mid_gop_and_failed_open_logs, check_feed_restart,
              check_recording_times_follow_pts]
    if "--worker" in sys.argv:
        checks.append(check_worker_runs)
    failed = 0
    with tempfile.TemporaryDirectory(prefix="sentinel-local-feed-") as tmp:
        try:
            port = free_port()
            start_mediamtx(tmp, port)
            for check in checks:
                publishers = len(processes)
                try:
                    detail = check(port, tmp)
                except Exception as exc:
                    failed += 1
                    print(f"FAIL: {check.__name__}: {type(exc).__name__}: {exc}")
                else:
                    print(f"ok:   {check.__name__}: {detail}")
                for proc in processes[publishers:]:  # this check's ffmpegs
                    if proc.poll() is None:
                        stop(proc)
        finally:
            for proc in processes:
                if proc.poll() is None:
                    stop(proc)
    if failed:
        print(f"FAILED: {failed} of {len(checks)} local feed checks")
        return 1
    print(f"PASS: {len(checks)} local feed checks against synthetic streams on 127.0.0.1")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
