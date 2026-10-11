"""
Headless ANPR observation worker
=================================
Runs vehicle detection+tracking and plate reading (plates.py)
against one live camera, with no display, and POSTs a sighting to the registry
backend the first time a track's plate becomes CONFIRMED (plates.PlateReader's
multi-frame, per-character vote over reads that are valid as read -- see
plates.py's docstring).

Deliberately reports only on first confirmation, not every accepted read or
every frame: PlateVote already does the consensus/voting work, so reporting
every intermediate read would let unvalidated OCR output masquerade as a
settled fact in the registry -- exactly what plates.py's confirmed/tentative
split exists to prevent.

seen_at/frame_pts_ms/epoch_id/time_source come from
camera_feeds.LiveFrameReader's ProgramDateTimeAnchor (see camera_feeds.py for
why this is anchored PTS, not datetime.now() per frame). time_source says
whether the anchor is the playlist's date tag or one machine-clock reading
for the epoch. A frame with no time at all is never reported: the loop logs
"skipping report" once for the track and tries again on every later frame.

A sighting the backend did not take (unreachable, 5xx, 401) waits in
PendingSightings and is sent again, unchanged, on later frames. It carries a
client_ref, so one the backend did store before the response was lost is
answered with the stored row, not stored twice.

On a new stream epoch (a reconnect, or the feed's loop restarting) the
tracker, the plate votes and the reported-track set are reset: the scene
after the cut is not the scene before it.

Usage:
    python observation_worker.py --camera-id 21 --url <stream> --report-to http://127.0.0.1:8000
    python observation_worker.py --camera-id 21 --url <stream> --report-to http://127.0.0.1:8000 --duration 300
"""

import argparse
import json
import os
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

import cv2
from ultralytics import YOLO

import camera_feeds as feeds
import plates as plates_mod
import tracking_common as tc
from worker_telemetry import TelemetryWriter

# Canonical vehicle class names this worker knows about, and their display
# color (BGR). Kept self-contained here rather than imported from
# car_tracking.py: that module's use_model_classes() refills module-level
# dicts in place, and this worker passes its own maps around explicitly
# instead. Either way the ids must come from the loaded weights, never from a
# hardcoded COCO table -- see multi-object-tracking/test_finetuned.py's
# docstring for what that produces on a fine-tuned checkpoint: near-zero
# detections and mislabeled classes.
VEHICLE_COLORS_BY_NAME = {
    "car": (0, 200, 255),           # orange
    "motorcycle": (255, 100, 0),    # blue
    "bus": (0, 255, 100),           # green
    "truck": (100, 0, 255),         # purple
    "auto_rickshaw": (180, 0, 255), # magenta
}


def build_vehicle_maps(model):
    """Derive {class_id: name} and {class_id: color} from a loaded model's own
    `model.names`, filtered to the vehicle classes this worker knows about.

    Always call this after `YOLO(args.model)`, never hardcode ids: this
    worker is launched with either the baseline yolo11x.pt (COCO ids
    2/3/5/7 = car/motorcycle/bus/truck) or the fine-tuned veh5 checkpoint
    (its own 0..4 numbering, adds auto_rickshaw) depending on --model, and a
    hardcoded mapping is only ever correct for one of the two.
    """
    classes = {cid: name for cid, name in model.names.items() if name in VEHICLE_COLORS_BY_NAME}
    colors = {cid: VEHICLE_COLORS_BY_NAME[name] for cid, name in classes.items()}
    return classes, colors


def parse_args():
    parser = argparse.ArgumentParser(description="Headless ANPR observation worker")
    parser.add_argument("--camera-id", type=str, required=True,
                        help="Camera id from the ingest API")
    parser.add_argument("--url", type=str, required=True,
                        help="Stream URL; the backend passes the camera's registered source")
    parser.add_argument("--fallback-url", type=str, default=None,
                        help="Fallback stream endpoint if the primary cannot open")
    parser.add_argument("--timestamp-url", type=str, default=None,
                        help="HLS endpoint used only for program-date-time anchoring")
    parser.add_argument("--report-to", type=str, required=True,
                        help="Backend base URL, e.g. http://127.0.0.1:8000")
    parser.add_argument("--duration", type=float, default=0.0,
                        help="Stop after this many seconds (0 = run until killed)")
    parser.add_argument("--open-timeout", type=float, default=60.0,
                        help="Seconds to wait for the stream to open (default: 60)")
    parser.add_argument("--no-reconnect", action="store_true",
                        help="Exit on stream drop instead of reconnecting")
    parser.add_argument("--buffer", type=int, default=30,
                        help="Frames to hold before dropping (default: 30)")
    parser.add_argument("--telemetry-dir", type=str, default="worker_logs",
                        help="Where to publish detector status/snapshot files "
                             "(default: worker_logs)")
    parser.add_argument("--telemetry-mode", type=str, default="vehicle",
                        help="Mode tag in published telemetry filenames, "
                             "camera-<id>-<mode>.status.json/.jpg (default: vehicle). "
                             "The backend's analytics.py passes 'vehicle_finetuned' "
                             "here when this worker is running the fine-tuned "
                             "checkpoint, so its telemetry doesn't collide with or "
                             "get looked up under a baseline worker's files.")
    parser.add_argument("--evidence-dir", type=str, default=None,
                        help="Absolute path to write per-sighting evidence crops "
                             "under (Section 5 Phase 3). Omit to skip evidence "
                             "capture entirely -- a sighting still reports fine "
                             "with no evidence_path.")
    plates_mod.add_plate_args(parser)
    tc.add_common_args(parser)
    args = parser.parse_args()
    args.plates = True  # this worker exists to read plates; always on
    return args


RETRY = object()  # post_sighting: not delivered, and worth sending again


def post_sighting(report_to, payload):
    """POST one sighting to the backend. Returns the parsed response dict;
    RETRY when the backend could not be reached or answered 5xx or 401 (the
    same payload may be taken later); None when it refused the payload for
    good (any other 4xx). Failures are logged, never raised -- a dropped
    report should not kill a worker that is otherwise tracking fine."""
    data = json.dumps(payload).encode("utf-8")
    worker_token = os.environ.get("SENTINEL_WORKER_API_TOKEN")
    headers = {"Content-Type": "application/json"}
    if worker_token:
        headers["X-Sentinel-Worker-Token"] = worker_token
    req = urllib.request.Request(
        report_to.rstrip("/") + "/api/sightings",
        data=data,
        headers=headers,
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        # ponytail: status only. A 422 body echoes the submitted input back,
        # which would put the plate in the worker log. Print the errors'
        # loc/type from it if a rejection ever needs diagnosing from here.
        print(f"  [sightings] POST rejected: {e.code} {e.reason}")
        return RETRY if e.code == 401 or e.code >= 500 else None
    except Exception as e:
        print(f"  [sightings] POST failed: {e}")
        return RETRY


class PendingSightings:
    """Sightings built but not yet settled with the backend, oldest first.

    add() queues one; flush(), called once per frame, sends what is due and
    returns the settled ones. Bounded three ways so a dead backend costs
    neither memory nor the frame loop: at most MAX_PENDING wait (callers
    check full() before building another), each is sent at most MAX_ATTEMPTS
    times, and after a failed send nothing is sent until a backoff that
    doubles from BACKOFF_START to BACKOFF_CAP seconds has passed.
    """

    MAX_PENDING = 200
    MAX_ATTEMPTS = 20
    BACKOFF_START = 2.0
    BACKOFF_CAP = 60.0

    def __init__(self, post, clock=time.monotonic):
        self.post = post  # payload -> response dict, RETRY or None
        self.clock = clock
        self.items = {}  # key -> [payload, note, attempts]
        self.retry_at = 0.0
        self.backoff = self.BACKOFF_START

    def __contains__(self, key):
        return key in self.items

    def full(self):
        return len(self.items) >= self.MAX_PENDING

    def add(self, key, payload, note=None):
        self.items[key] = [payload, note, 0]

    def flush(self):
        """Send every waiting sighting, stopping at the first that has to be
        retried. Returns [(key, note, response)] for those now settled:
        response is the backend's dict, or None if it refused the sighting.
        One given up on after MAX_ATTEMPTS is dropped and not returned."""
        settled = []
        if not self.items or self.clock() < self.retry_at:
            return settled
        for key in list(self.items):
            item = self.items[key]
            response = self.post(item[0])
            if response is not RETRY:
                del self.items[key]
                self.backoff = self.BACKOFF_START
                settled.append((key, item[1], response))
                continue
            item[2] += 1
            del self.items[key]
            if item[2] < self.MAX_ATTEMPTS:
                # To the back, so one sighting the backend keeps failing on
                # cannot hold up the ones behind it.
                self.items[key] = item
            else:
                print(f"  [sightings] {key}: gave up after {item[2]} attempts")
            self.retry_at = self.clock() + self.backoff
            self.backoff = min(self.backoff * 2, self.BACKOFF_CAP)
            break
        return settled


def confirmed_confidence(plate_reader, track_id, text):
    """Average OCR confidence across the reads that produced `text` -- the
    raw per-read OCR confidence, which is what the sightings.confidence
    column means elsewhere in this registry (not a vote weight)."""
    vote = plate_reader.votes.get(track_id)
    return vote.mean_confidence(text) if vote is not None else None


def box_to_bbox_and_crop(frame, box):
    """xywh box -> (bbox dict in pixel coords, cropped ndarray or None).

    Same xywh->xyxy clamp as PlateReader.read_vehicles -- kept separate
    since that method only returns the crop, not the coordinates the
    evidence record also needs.
    """
    h, w = frame.shape[:2]
    x, y, bw, bh = box
    x1, y1 = max(0, int(x - bw / 2)), max(0, int(y - bh / 2))
    x2, y2 = min(w, int(x + bw / 2)), min(h, int(y + bh / 2))
    bbox = {"x1": x1, "y1": y1, "x2": x2, "y2": y2, "frame_width": w, "frame_height": h}
    if x2 - x1 < 2 or y2 - y1 < 2:
        return bbox, None
    return bbox, frame[y1:y2, x1:x2]


def write_evidence_crop(evidence_dir, camera_id, track_id, seen_at, crop):
    """Write one evidence crop to <evidence_dir>/<camera_id>/....jpg.

    Returns the path relative to evidence_dir (what the backend stores as
    sightings.evidence_path), or None if there's nowhere to write it or
    nothing worth writing.
    """
    if evidence_dir is None or crop is None:
        return None
    rel_name = f"{camera_id}/track-{track_id}-{int(seen_at.timestamp() * 1000)}.jpg"
    out_path = Path(evidence_dir) / rel_name
    out_path.parent.mkdir(parents=True, exist_ok=True)
    if not cv2.imwrite(str(out_path), crop):
        return None
    return rel_name


def main():
    args = parse_args()
    feeds.quiet_ffmpeg()

    url = args.url
    print("[Worker] Stream: explicitly supplied endpoint (redacted)")

    device = tc.resolve_device(args.device)
    quantize, half = tc.resolve_quantize(args.no_half, device)
    print(f"[Worker] Camera:  {args.camera_id}")
    print(f"[Worker] Model:   {args.model}")
    print(f"[Worker] Tracker: {args.tracker}")
    print(f"[Worker] Device:  {device} (fp16={half}, imgsz={args.imgsz})")
    print(f"[Worker] Report:  {args.report_to}/api/sightings")

    model = YOLO(args.model)
    vehicle_classes, vehicle_colors = build_vehicle_maps(model)
    print(f"[Worker] Classes: {vehicle_classes}")
    if not vehicle_classes:
        print("[Worker] WARNING: none of this model's class names match car/motorcycle/bus/truck/"
              "auto_rickshaw -- check --model's own model.names.")

    print(f"[Worker] Connecting (up to {args.open_timeout:.0f}s)...")
    reader = feeds.LiveFrameReader(
        url,
        buffer=args.buffer,
        reconnect=not args.no_reconnect,
        fallback_url=args.fallback_url,
        timestamp_url=args.timestamp_url,
    )
    try:
        reader.open(timeout=args.open_timeout)
    except TimeoutError as e:
        print(f"Error: {e}")
        print("       This camera may be offline.")
        return

    print(f"[Worker] Connected over {reader.transport}: {reader.width}x{reader.height} @ {reader.fps:.1f} fps")

    plate_reader = plates_mod.build_reader(args, device, "Worker")
    # track_ids whose sighting the backend has answered (stored, or refused
    # for good), so a track reports once.
    reported_tracks = set()
    # ponytail: in memory only, so sightings still waiting die with the
    # worker; spool to disk as recording_ingest_worker does if that matters.
    pending = PendingSightings(lambda payload: post_sighting(args.report_to, payload))
    # track_ids whose "skipping report" line was printed.
    # ponytail: one int per track for the worker's life, as reported_tracks is;
    # prune both when a track is lost if a days-long worker ever needs it.
    unanchored_logged = set()
    plates_reported = 0
    tracked_epoch = None  # stream epoch the tracker and plate votes belong to

    telemetry = TelemetryWriter(
        args.camera_id, args.telemetry_mode, args.telemetry_dir,
        class_names=vehicle_classes, class_colors=vehicle_colors,
    )

    timing = tc.Timing()
    stall_since = None
    deadline = time.time() + args.duration if args.duration > 0 else None
    accepted_alerts = 0

    print("-" * 50)
    try:
        while True:
            if deadline is not None and time.time() >= deadline:
                print("[Worker] Duration reached, stopping.")
                break

            status, frame = reader.poll()

            if status == "eos":
                print("[Worker] Stream ended.")
                break

            if status == "waiting":
                if stall_since is None:
                    stall_since = time.time()
                elif time.time() - stall_since > reader.stall_timeout:
                    print("[Worker] Stream stalled; giving up.")
                    break
                continue

            if stall_since is not None:
                waited = time.time() - stall_since
                if waited > 2.0:
                    print(f"  ...stream stalled {waited:.0f}s, resumed")
                stall_since = None

            timing.tick()
            pts_ms, epoch_id, seen_at = reader.last_pts_ms, reader.last_epoch_id, reader.last_seen_at

            if epoch_id != tracked_epoch:
                if tracked_epoch is not None:
                    # A reconnect, or the feed's loop restarting: nothing
                    # tracked or read before the cut carries across it.
                    tc.reset_trackers(model)
                    plate_reader.reset_tracks()
                    reported_tracks.clear()
                    unanchored_logged.clear()
                    print(f"[Worker] Stream epoch {epoch_id}: tracker and plate votes reset")
                tracked_epoch = epoch_id

            with timing:
                results = model.track(
                    frame, persist=True, tracker=args.tracker, conf=args.conf,
                    classes=list(vehicle_classes.keys()), device=device,
                    quantize=quantize, imgsz=args.imgsz, verbose=False,
                )
            result = results[0]
            boxes, track_ids, class_ids, confs = tc.unpack_tracks(result)

            plate_reader.read_vehicles(frame, boxes, track_ids, timing.frames, args.plate_every,
                                       class_names=[vehicle_classes.get(c) for c in class_ids])

            # Show whatever the plate reader currently believes, at the plate
            # itself: a confirmed read is a settled fact; a tentative or
            # partial one is explicitly suffixed "?" so the detector view can
            # never make an uncorroborated OCR guess look like an identification.
            plate_views = {}
            for box, track_id in zip(boxes, track_ids):
                view = plate_reader.display(track_id, tc.xywh_to_corners(box))
                if view is not None:
                    plate_views[track_id] = view

            telemetry.update(
                frame, boxes, track_ids, class_ids, confs,
                plates=plate_views,
                extra={
                    "fps": round(timing.infer_fps, 1),
                    "dropped_frames": reader.dropped,
                    "reconnects": reader.reconnects,
                    # Reconnects specifically to get back to the live edge,
                    # rather than because the stream dropped -- distinguishes
                    # "this camera is flaky" from "this camera outruns us".
                    "resyncs": reader.resyncs,
                    "plates_reported": plates_reported,
                    # Vehicles whose plate is being read right now but has not
                    # been confirmed: on a camera that never confirms, this is
                    # the difference between "working on it" and "idle".
                    "plates_reading": sum(1 for v in plate_views.values()
                                          if v["text"] and not v["confirmed"]),
                    # Per-vehicle read progress for the console's model view:
                    # which vehicles are being read right now and how far each
                    # vote has got. Bounded to the vehicles in this frame (see
                    # PlateReader.progress) so the status file stays small at
                    # its several-times-a-second cadence. Tentative rows are
                    # labelled as such and are never sightings.
                    "plate_min_votes": plate_reader.min_votes,
                    "plates_live": plate_reader.progress(
                        track_ids, class_names=[vehicle_classes.get(c) for c in class_ids],
                    ),
                    "alerts_raised": accepted_alerts,
                    "time_anchored": seen_at is not None,
                    # "program_date_time" or "epoch_wall_clock": what the
                    # absolute time of this frame rests on.
                    "time_source": reader.last_time_source,
                    "source_transport": reader.transport,
                    # How many already-decoded frames are queued waiting for
                    # inference right now -- the honest "how far behind live
                    # is this worker" number. Rises during a catch-up burst
                    # after a stream stall; a sustained near-full queue means
                    # decode/inference genuinely can't keep up with this
                    # camera's rate, not just absorbing a transient stall.
                    "queue_depth": reader.queue.qsize(),
                    "queue_capacity": args.buffer,
                    # How far behind real time the frame just processed is,
                    # measured the same way the browser player measures
                    # itself (hls.js `.latency`): distance from the live
                    # edge. With a program_date_time anchor seen_at is the
                    # stream's own clock, not a guess; with an
                    # epoch_wall_clock anchor this is only how far processing
                    # has slipped since the epoch began. Comparing this against
                    # the player's "live -Ns" badge is what tells you
                    # whether the detector is behind because inference is
                    # slow or because its *reader* has drifted off the live
                    # edge -- two completely different problems.
                    "stream_lag_seconds": (
                        round(time.time() - seen_at.timestamp(), 1) if seen_at else None
                    ),
                },
            )

            for box, track_id, cls_id in zip(boxes, track_ids, class_ids):
                key = (epoch_id, track_id)  # a track id can recur after an epoch reset
                if track_id in reported_tracks or key in pending:
                    continue
                text, _score, votes = plate_reader.confirmed(track_id)
                if text is None:
                    continue

                # Log lines carry the track id, never the plate: this stdout is
                # the worker log file and the console's Logs panel.
                if seen_at is None:
                    # Said once per track; the retry below still runs every frame.
                    if track_id not in unanchored_logged:
                        unanchored_logged.add(track_id)
                        print(f"  [track {track_id}] plate confirmed (votes={votes}) but stream "
                              f"is not yet time-anchored; skipping report")
                    continue

                # Do not mark the track reported until the source timestamp
                # exists. At HLS startup a plate can be confirmed before the
                # first program-date-time fetch succeeds; marking it first
                # meant the worker silently lost the only report for that
                # vehicle even though later frames were correctly anchored.
                # Nor until the backend has answered: the sighting is built
                # once, here, and waits in `pending` until it has.
                if pending.full():
                    continue  # backlog at its bound; this track waits for room

                raw_text, _raw_conf, _raw_width = plate_reader.best_evidence(track_id)
                bbox, crop = box_to_bbox_and_crop(frame, box)
                evidence_path = write_evidence_crop(args.evidence_dir, args.camera_id, track_id, seen_at, crop)

                payload = {
                    "camera_id": args.camera_id,
                    "plate": text,
                    "vehicle_type": vehicle_classes.get(cls_id),
                    "confidence": confirmed_confidence(plate_reader, track_id, text),
                    "seen_at": seen_at.isoformat(),
                    "frame_pts_ms": int(pts_ms) if pts_ms is not None else None,
                    "epoch_id": epoch_id,
                    "time_source": reader.last_time_source,
                    "raw_ocr_text": raw_text,
                    "bbox": bbox,
                    "model_version": args.model,
                    "evidence_path": evidence_path,
                    # Same on every resend of this sighting: the backend
                    # stores it once however many times it arrives.
                    "client_ref": uuid.uuid4().hex,
                }
                pending.add(key, payload, votes)

            # Outside the per-box loop: sends the sightings just built and
            # resends any earlier ones the backend has not taken yet.
            for (sent_epoch, track_id), votes, response in pending.flush():
                if sent_epoch == tracked_epoch:
                    reported_tracks.add(track_id)
                if response is not None:
                    plates_reported += 1
                    tag = "ALERT" if response.get("alert_id") else "ok"
                    if response.get("alert_id"):
                        accepted_alerts += 1
                    print(f"  [track {track_id}] plate confirmed (votes={votes}) -> "
                          f"sighting {response.get('sighting_id')} [{tag}]")

            if timing.frames % 100 == 0:
                print(f"  {timing.frames} frames, {timing.infer_fps:.1f} FPS, "
                      f"{reader.dropped} dropped, {reader.reconnects} reconnects, "
                      f"{plates_reported} plates reported, {accepted_alerts} alerts")
    except KeyboardInterrupt:
        print("\n[Worker] Interrupted.")
    finally:
        reader.stop()
        # A snapshot left behind by a dead worker would show a stopped
        # detector as if it were still watching.
        telemetry.cleanup()

    timing.report("Worker")
    print(f"  Plates reported: {plates_reported}")
    print(f"  Alerts raised:   {accepted_alerts}")


if __name__ == "__main__":
    main()
