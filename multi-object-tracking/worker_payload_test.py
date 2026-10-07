#!/usr/bin/env python3
"""Offline checks for what the vehicle workers send and what they log.

Run from the repository root:
    multi-object-tracking/.venv/bin/python multi-object-tracking/worker_payload_test.py

No stream, model or backend is used. Plate votes are synthetic; the live
worker's real main() runs on blank frames from a fake reader and a fake
detector; every POST is captured instead of sent.
"""

import contextlib
import io
import json
import math
import queue
import sys
import tempfile
import types
import urllib.error
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import torch

import observation_worker
import plates
import recording_ingest_worker

TRACK_ID = 41
PLATE = "GJ00AA0000"  # valid grammar, not a real vehicle: no RTO is numbered 00
OTHER = "GJ00AA0001"
BOX = (320.0, 240.0, 200.0, 120.0)


def reader_with(reads):
    """A real PlateReader holding synthetic votes for TRACK_ID. __init__ is
    skipped: all it adds is the ONNX models, and nothing here runs them."""
    reader = plates.PlateReader.__new__(plates.PlateReader)
    reader.votes = defaultdict(plates.PlateVote)
    reader.seen = {}
    reader.min_votes = plates.DEFAULT_MIN_VOTES
    for frame, (text, confidence) in enumerate(reads):
        assert reader.votes[TRACK_ID].add(text, confidence, 160, frame=frame)
    return reader


def ingest_payload(reader):
    track = recording_ingest_worker.TrackAccum(TRACK_ID, "vehicle", 0, 0, BOX, 0.9)
    return track.to_payload(640, 480, reader)


def check_plate_confidence():
    confs = [0.95, 0.96, 0.97, 0.98, 0.99, 0.97] * 2  # twelve reads
    mean = sum(confs) / len(confs)

    reader = reader_with([(PLATE, c) for c in confs])
    assert reader.consensus(TRACK_ID)[1] > 10  # the vote sum that must not be sent
    payload = ingest_payload(reader)
    assert payload["plate_confirmed"] == PLATE
    assert 0.0 <= payload["plate_confidence"] <= 1.0, payload["plate_confidence"]
    assert math.isclose(payload["plate_confidence"], mean), payload["plate_confidence"]

    # Tentative: a 12-to-8 split on the last character never confirms, and
    # the confidence is that of the twelve reads behind the plate reported.
    reader = reader_with([(PLATE, c) for c in confs] + [(OTHER, 0.90)] * 8)
    assert reader.confirmed(TRACK_ID)[0] is None
    assert reader.consensus(TRACK_ID)[1] > 10
    payload = ingest_payload(reader)
    assert (payload["plate_confirmed"], payload["plate_tentative"]) == (None, PLATE)
    assert 0.0 <= payload["plate_confidence"] <= 1.0, payload["plate_confidence"]
    assert math.isclose(payload["plate_confidence"], mean), payload["plate_confidence"]

    payload = ingest_payload(reader_with([]))
    assert (payload["plate_confirmed"], payload["plate_tentative"]) == (None, None)
    assert payload["plate_confidence"] is None


class FakeReader:
    """Stands in for camera_feeds.LiveFrameReader: blank frames, with a source
    timestamp only from frame `anchored_from` on (None = never anchored)."""

    transport, width, height, fps = "fake", 640, 480, 25.0
    dropped = reconnects = resyncs = 0
    stall_timeout = 1.0
    frames, anchored_from = 8, None

    def __init__(self, _url, **_kwargs):
        self.queue = queue.Queue()
        self.polled = 0
        self.last_pts_ms = self.last_epoch_id = self.last_seen_at = None

    def open(self, timeout=None):
        return self

    def poll(self):
        if self.polled == self.frames:
            return "eos", None
        self.polled += 1
        if self.anchored_from is not None and self.polled >= self.anchored_from:
            self.last_pts_ms, self.last_epoch_id = self.polled * 40, 0
            self.last_seen_at = datetime(2026, 1, 1, tzinfo=timezone.utc)
        return "frame", np.zeros((self.height, self.width, 3), np.uint8)

    def stop(self):
        pass


class FakeModel:
    """One car, the same track id, in every frame."""

    names = {2: "car"}

    def track(self, _frame, **_kwargs):
        boxes = types.SimpleNamespace(
            xywh=torch.tensor([BOX]), id=torch.tensor([TRACK_ID]),
            cls=torch.tensor([2]), conf=torch.tensor([0.9]),
        )
        return [types.SimpleNamespace(boxes=boxes)]


def accepted(_req):
    return io.BytesIO(json.dumps({"sighting_id": 7, "alert_id": None}).encode())


def rejected(req):
    """What FastAPI answers for a body it cannot validate: the input, echoed."""
    body = json.dumps({"detail": [{"type": "missing", "loc": ["body", "x"],
                                   "input": json.loads(req.data)}]})
    raise urllib.error.HTTPError(req.full_url, 422, "Unprocessable Entity", {},
                                 io.BytesIO(body.encode()))


def run_worker(anchored_from, respond):
    """Run observation_worker's real main() over FakeReader.frames frames of a
    track whose plate is already confirmed. Returns (stdout, POSTed payloads)."""
    posted = []

    def fake_urlopen(req, timeout=None):
        posted.append(json.loads(req.data))
        return respond(req)

    reader = reader_with([(PLATE, 0.97)] * 5)
    assert reader.confirmed(TRACK_ID)[0] == PLATE
    FakeReader.anchored_from = anchored_from
    w = observation_worker
    saved = (sys.argv, w.YOLO, w.feeds.LiveFrameReader, w.feeds.quiet_ffmpeg,
             w.plates_mod.build_reader, w.urllib.request.urlopen)
    out = io.StringIO()
    with tempfile.TemporaryDirectory() as tmp:
        sys.argv = ["observation_worker.py", "--camera-id", "test-cam", "--url", "fake://stream",
                    "--report-to", "http://backend.invalid", "--telemetry-dir", tmp,
                    "--device", "cpu"]
        w.YOLO = lambda _weights: FakeModel()
        w.feeds.LiveFrameReader = FakeReader
        w.feeds.quiet_ffmpeg = lambda: None
        w.plates_mod.build_reader = lambda _args, _device, _tag: reader
        w.urllib.request.urlopen = fake_urlopen
        try:
            with contextlib.redirect_stdout(out):
                w.main()
        finally:
            (sys.argv, w.YOLO, w.feeds.LiveFrameReader, w.feeds.quiet_ffmpeg,
             w.plates_mod.build_reader, w.urllib.request.urlopen) = saved
    return out.getvalue(), posted


def check_live_worker_log():
    # Never anchored: said once in eight frames, nothing reported.
    out, posted = run_worker(anchored_from=None, respond=accepted)
    assert PLATE not in out, out
    assert out.count("skipping report") == 1, out
    assert posted == []

    # Anchored from the fifth frame: said once, then retried and reported once.
    out, posted = run_worker(anchored_from=5, respond=accepted)
    assert PLATE not in out, out
    assert out.count("skipping report") == 1, out
    assert [p["plate"] for p in posted] == [PLATE]
    assert math.isclose(posted[0]["confidence"], 0.97)
    assert f"[track {TRACK_ID}] plate confirmed (votes=5) -> sighting 7 [ok]" in out, out

    # Anchored from the start, and the backend rejects the sighting, echoing it.
    out, posted = run_worker(anchored_from=1, respond=rejected)
    assert PLATE not in out, out
    assert "skipping report" not in out, out
    assert "POST rejected: 422" in out, out
    assert len(posted) == 1


def check_ingest_rejection_log():
    """A chunk the backend rejects is spooled, and the log line names no plate."""
    w = recording_ingest_worker
    chunk = [ingest_payload(reader_with([(PLATE, 0.97)] * 5))]
    assert chunk[0]["plate_confirmed"] == PLATE
    saved = (w._LOG_DIR, w.urllib.request.urlopen)
    out = io.StringIO()
    with tempfile.TemporaryDirectory() as tmp:
        w._LOG_DIR = Path(tmp)
        w.urllib.request.urlopen = lambda req, timeout=None: rejected(req)
        try:
            with contextlib.redirect_stdout(out):
                sender = w.ChunkSender("http://backend.invalid", run_id=1)
                sender.send(chunk)
            assert len(list(sender.spool_dir.glob("*.json"))) == 1
        finally:
            w._LOG_DIR, w.urllib.request.urlopen = saved
    assert "POST failed" in out.getvalue(), out.getvalue()
    assert PLATE not in out.getvalue(), out.getvalue()


def main():
    check_plate_confidence()
    check_live_worker_log()
    check_ingest_rejection_log()
    print("PASS: ingest plate_confidence is a 0..1 mean; worker logs carry no plate text")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
