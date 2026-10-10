#!/usr/bin/env python3
"""Offline checks for what the workers send, what they log, when they cut a
count window, and what they forget when the stream restarts.

Run from the repository root:
    multi-object-tracking/.venv/bin/python multi-object-tracking/worker_payload_test.py

No stream, model or backend is used. Plate votes are synthetic; each live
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
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

import numpy as np
import torch

import observation_worker
import person_observation_worker
import plates
import recording_ingest_worker
import suspicious_observation_worker
import tracking_common as tc

TRACK_ID = 41
PLATE = "GJ00AA0000"  # valid grammar, not a real vehicle: no RTO is numbered 00
OTHER = "GJ00AA0001"
BOX = (320.0, 240.0, 200.0, 120.0)
T0 = datetime(2026, 1, 1, tzinfo=timezone.utc)
WALL = "epoch_wall_clock"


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
    """Stands in for camera_feeds.LiveFrameReader: blank frames `frame_ms` of
    PTS apart, numbered from 1. A frame has a source timestamp only from frame
    `anchored_from` on (None = never), and the stream restarts at frame
    `epoch_from` (None = never): a new epoch, with PTS back at zero."""

    transport, width, height, fps = "fake", 640, 480, 25.0
    dropped = reconnects = resyncs = 0
    stall_timeout = 1.0
    frames, anchored_from, epoch_from, frame_ms = 8, None, None, 40

    def __init__(self, _url, **_kwargs):
        self.queue = queue.Queue()
        self.polled = 0
        self.last_pts_ms = self.last_epoch_id = self.last_seen_at = self.last_time_source = None

    def open(self, timeout=None):
        return self

    def poll(self):
        if self.polled == self.frames:
            return "eos", None
        self.polled += 1
        if self.anchored_from is not None and self.polled >= self.anchored_from:
            restarted = self.epoch_from is not None and self.polled >= self.epoch_from
            self.last_epoch_id = int(restarted)
            self.last_pts_ms = (self.polled - (self.epoch_from if restarted else 0)) * self.frame_ms
            self.last_seen_at = seen_at(self.polled, self.frame_ms)
            self.last_time_source = WALL
        return "frame", np.zeros((self.height, self.width, 3), np.uint8)

    def stop(self):
        pass


def seen_at(frame, frame_ms=40):
    """The source timestamp FakeReader gives frame number `frame`."""
    return T0 + timedelta(milliseconds=frame * frame_ms)


class FakeTracker:
    def __init__(self):
        self.resets = 0

    def reset(self):
        self.resets += 1


class FakeModel:
    """One object, the same track id and class, in every frame."""

    names = {2: "car"}

    def __init__(self, cls=2):
        self.cls = cls
        self.model = types.SimpleNamespace()
        self.predictor = types.SimpleNamespace(trackers=[FakeTracker()])

    def track(self, _frame, **_kwargs):
        boxes = types.SimpleNamespace(
            xywh=torch.tensor([BOX]), id=torch.tensor([TRACK_ID]),
            cls=torch.tensor([self.cls]), conf=torch.tensor([0.9]),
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


def run_main(w, args=(), respond=accepted, cls=2, plate_reader=None, **stream):
    """Run a live worker's real main() over a FakeReader stream described by
    `stream` (frames, anchored_from, epoch_from, frame_ms). Returns (stdout,
    [(path, payload)] POSTed, the fake model)."""
    posted = []

    def fake_urlopen(req, timeout=None):
        posted.append((req.selector, json.loads(req.data)))
        return respond(req)

    model = FakeModel(cls)
    out = io.StringIO()
    with tempfile.TemporaryDirectory() as tmp, contextlib.ExitStack() as patches:
        argv = [w.__name__, "--camera-id", "test-cam", "--url", "fake://stream",
                "--report-to", "http://backend.invalid", "--telemetry-dir", tmp,
                "--device", "cpu", *args]
        patches.enter_context(mock.patch.object(sys, "argv", argv))
        patches.enter_context(mock.patch.object(w, "YOLO", lambda _weights: model))
        patches.enter_context(mock.patch.object(
            w.feeds, "LiveFrameReader", type("Reader", (FakeReader,), stream)))
        patches.enter_context(mock.patch.object(w.feeds, "quiet_ffmpeg", lambda: None))
        patches.enter_context(mock.patch.object(w.urllib.request, "urlopen", fake_urlopen))
        if plate_reader is not None:
            patches.enter_context(mock.patch.object(
                w.plates_mod, "build_reader", lambda _args, _device, _tag: plate_reader))
        with contextlib.redirect_stdout(out):
            w.main()
    return out.getvalue(), posted, model


def run_worker(anchored_from, respond):
    """Run observation_worker's real main() over eight frames of a track whose
    plate is already confirmed. Returns (stdout, POSTed payloads)."""
    reader = reader_with([(PLATE, 0.97)] * 5)
    assert reader.confirmed(TRACK_ID)[0] == PLATE
    out, posted, _model = run_main(observation_worker, respond=respond, plate_reader=reader,
                                   anchored_from=anchored_from)
    return out, [payload for _path, payload in posted]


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


def check_reset_trackers_forgets_tracks_but_never_reuses_an_id():
    """tc.reset_trackers on a real Ultralytics tracker, with no model."""
    from ultralytics.engine.results import Boxes
    from ultralytics.trackers.byte_tracker import BYTETracker
    from ultralytics.utils import YAML, IterableSimpleNamespace
    from ultralytics.utils.checks import check_yaml

    tracker = BYTETracker(args=IterableSimpleNamespace(**YAML.load(check_yaml("bytetrack.yaml"))))
    x, y, w, h = BOX
    car = Boxes(torch.tensor([[x - w / 2, y - h / 2, x + w / 2, y + h / 2, 0.9, 2.0]]), (480, 640)).numpy()

    def track_ids():
        return [int(row[4]) for row in tracker.update(car)]

    before = track_ids()
    assert len(before) == 1 and track_ids() == before, "the same box keeps its track from frame to frame"
    tc.reset_trackers(types.SimpleNamespace(predictor=types.SimpleNamespace(trackers=[tracker])))
    assert not tracker.tracked_stracks and not tracker.lost_stracks
    after = track_ids()
    # The same box after the cut is a new track, and its id was never used before.
    assert len(after) == 1 and after[0] > before[0], (before, after)
    tc.reset_trackers(types.SimpleNamespace())  # a model that has not tracked yet: nothing to do


def check_vehicle_worker_forgets_tracks_on_a_new_epoch():
    # Frames 1-4 are one stream epoch, 5-8 the next; the plate is confirmed
    # before the first. It is reported once, and the votes do not cross the cut.
    reader = reader_with([(PLATE, 0.97)] * 5)
    # Once the votes are gone the worker would run the plate models on the
    # blank frames; reader_with() loads none, and there is no plate to find.
    reader.read_vehicles = lambda *args, **kwargs: None
    out, posted, model = run_main(observation_worker, plate_reader=reader, anchored_from=1, epoch_from=5)
    assert [(p["epoch_id"], p["seen_at"], p["time_source"]) for _path, p in posted] == [
        (0, seen_at(1).isoformat(), WALL)], posted
    assert model.predictor.trackers[0].resets == 1
    assert not reader.votes and not reader.seen
    assert out.count("Stream epoch 1: tracker and plate votes reset") == 1, out
    assert "Plates reported: 1" in out, out

    # The vehicle is read to confirmation again after the cut, and the tracker
    # happens to give it the same id: that is a new track, so it is reported.
    reader = reader_with([(PLATE, 0.97)] * 5)
    reader.read_vehicles = lambda *args, **kwargs: None
    forget = reader.reset_tracks

    def forget_then_read_again():
        forget()
        for frame in range(5):
            reader.votes[TRACK_ID].add(PLATE, 0.97, 160, frame=frame)

    reader.reset_tracks = forget_then_read_again
    out, posted, _model = run_main(observation_worker, plate_reader=reader, anchored_from=1, epoch_from=5)
    assert [(p["epoch_id"], p["seen_at"]) for _path, p in posted] == [
        (0, seen_at(1).isoformat()), (1, seen_at(5).isoformat())], posted
    assert "Plates reported: 2" in out, out
    assert PLATE not in out, out


def check_count_windows_are_cut_on_stream_time():
    # 100 frames one second of PTS apart, all decoded within a moment of real
    # time, with the stream restarting at frame 50. Windows are 30 seconds of
    # PTS; the one open at the restart closes on the last frame before it.
    out, posted, model = run_main(person_observation_worker, ["--window-seconds", "30"], cls=0,
                                  frames=100, frame_ms=1000, anchored_from=1, epoch_from=50)
    assert {path for path, _payload in posted} == {"/api/analytics/counts"}
    windows = [(p["window_start"], p["window_end"], p["unique_tracks"], p["time_source"])
               for _path, p in posted]
    assert windows == [(seen_at(first, 1000).isoformat(), seen_at(last, 1000).isoformat(), 1, WALL)
                       for first, last in [(1, 31), (32, 49), (50, 80), (81, 100)]], windows
    assert model.predictor.trackers[0].resets == 1
    assert out.count("Stream epoch 1: tracker reset") == 1, out


def check_suspicious_alert_carries_its_time_and_restarts_with_the_stream():
    # One person, classified dangerous in every frame. The first four frames
    # have no time; the stream restarts at frame 9.
    out, posted, model = run_main(
        suspicious_observation_worker, cls=suspicious_observation_worker.DANGEROUS_CLASS_ID,
        frames=12, anchored_from=5, epoch_from=9)
    alerts = [p for path, p in posted if path == "/api/alerts/suspicious"]
    # Confirmed at frame 3, held until frame 5 has a time to send. After the
    # cut the streak starts over, so the same track id alerts again at 11.
    assert [(a["event_time"], a["time_source"]) for a in alerts] == [
        (seen_at(5).isoformat(), WALL), (seen_at(11).isoformat(), WALL)], alerts
    assert model.predictor.trackers[0].resets == 1
    assert out.count("Stream epoch 1: tracker and alert state reset") == 1, out


def main():
    check_plate_confidence()
    check_live_worker_log()
    check_ingest_rejection_log()
    check_reset_trackers_forgets_tracks_but_never_reuses_an_id()
    check_vehicle_worker_forgets_tracks_on_a_new_epoch()
    check_count_windows_are_cut_on_stream_time()
    check_suspicious_alert_carries_its_time_and_restarts_with_the_stream()
    print("PASS: ingest plate_confidence is a 0..1 mean; worker logs carry no plate text; "
          "tracks, votes and alert state reset on a new epoch; count windows follow stream time")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
