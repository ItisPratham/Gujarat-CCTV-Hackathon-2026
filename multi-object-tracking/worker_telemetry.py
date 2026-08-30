"""
Worker telemetry: what is this detector actually seeing, right now?
===================================================================
Both observation workers run a full YOLO track() on every frame, but until
this module existed they only ever reported their *end product* -- a
confirmed plate, or a 30s person-count window. On a camera surveyed as
unable to resolve plates (most of the sandbox at night), that meant a
worker could run perfectly for an hour and emit nothing at all, which is
indistinguishable from a worker that is broken or not running.

This closes that gap by publishing two things per worker:

  camera-<id>-<mode>.status.json   rolling detection counts + stream health
  camera-<id>-<mode>.jpg           latest annotated frame, boxes drawn

Both are written to the same worker_logs/ directory the backend already
owns, and the backend serves them (see backend/app/routers/analytics.py).
Disk rather than HTTP POST on purpose: the worker is always a subprocess
of the backend on the same machine (subprocess.Popen in analytics.py), so
a file is cheaper than a network round trip several times a second, and
it disappears with the worker instead of accumulating rows.

Nothing here is a claim about a vehicle's identity -- the annotated frame
is a *detector view*, showing what the model found, and the counts are
detections and tracks, not plates. A plate only ever becomes a fact via
the confirmed/voted path in plates.py.
"""

import json
import os
import tempfile
import time

import cv2

import tracking_common as tc


class TelemetryWriter:
    """Accumulates per-frame detection stats and periodically publishes a
    status file plus an annotated snapshot.

    `snapshot_every` is deliberately coarse (seconds, not frames): the point
    is an operator-visible "is it seeing anything" view, not a second video
    stream. Encoding a JPEG every frame would cost more than the detection.
    """

    def __init__(self, camera_id, mode, out_dir, class_names, class_colors,
                 snapshot_every=2.0, status_every=1.0, jpeg_quality=70,
                 max_width=960):
        self.camera_id = str(camera_id)
        self.mode = mode
        self.out_dir = out_dir
        self.class_names = class_names
        self.class_colors = class_colors
        self.snapshot_every = snapshot_every
        self.status_every = status_every
        self.jpeg_quality = jpeg_quality
        self.max_width = max_width

        os.makedirs(out_dir, exist_ok=True)
        stem = f"camera-{self.camera_id}-{mode}"
        self.status_path = os.path.join(out_dir, f"{stem}.status.json")
        self.snapshot_path = os.path.join(out_dir, f"{stem}.jpg")

        self.started_at = time.time()
        self.seen_track_ids = set()
        self.current_count = 0
        self.peak_count = 0
        self.frames = 0
        self.last_detection_at = None

        self._last_snapshot = 0.0
        self._last_status = 0.0

    # -- per-frame ---------------------------------------------------------

    def update(self, frame, boxes, track_ids, class_ids, confs=None,
               sublabels=None, extra=None):
        """Call once per processed frame, after track(). Cheap on most
        frames; only writes to disk when its timers are due.

        `sublabels` optionally maps track_id -> str (the ANPR worker uses it
        to show a tentative plate read under the box, clearly marked as
        tentative rather than confirmed).
        """
        self.frames += 1
        self.current_count = len(track_ids)
        self.peak_count = max(self.peak_count, self.current_count)
        if track_ids:
            self.seen_track_ids.update(track_ids)
            self.last_detection_at = time.time()

        now = time.time()
        if now - self._last_snapshot >= self.snapshot_every:
            self._write_snapshot(frame, boxes, track_ids, class_ids, confs, sublabels)
            self._last_snapshot = now
        if now - self._last_status >= self.status_every:
            self.write_status(extra)
            self._last_status = now

    # -- outputs -----------------------------------------------------------

    def _write_snapshot(self, frame, boxes, track_ids, class_ids, confs, sublabels):
        annotated = frame.copy()
        confs = confs if confs is not None else [None] * len(track_ids)

        for box, track_id, cls_id, conf in zip(boxes, track_ids, class_ids, confs):
            x1, y1, x2, y2 = tc.xywh_to_corners(box)
            color = self.class_colors.get(cls_id, (0, 200, 255))
            name = self.class_names.get(cls_id, "object")
            label = f"{name} #{track_id}" + (f" {conf:.2f}" if conf is not None else "")
            cv2.rectangle(annotated, (x1, y1), (x2, y2), color, 2)
            sub = sublabels.get(track_id) if sublabels else None
            tc.draw_label(annotated, x1, y1, color, label, sub)

        # Scale down before encoding: this is a status thumbnail shown beside
        # a live player, not evidence, and a 2560x1440 JPEG several times a
        # second is pure waste.
        h, w = annotated.shape[:2]
        if w > self.max_width:
            scale = self.max_width / w
            annotated = cv2.resize(annotated, (int(w * scale), int(h * scale)))

        tc.draw_hud(annotated, [
            f"cam {self.camera_id} | {self.mode}",
            f"tracked now: {self.current_count}",
            f"unique tracks: {len(self.seen_track_ids)}",
        ], translucent=True)

        ok, buf = cv2.imencode(".jpg", annotated,
                               [int(cv2.IMWRITE_JPEG_QUALITY), self.jpeg_quality])
        if ok:
            self._atomic_write(self.snapshot_path, buf.tobytes(), "wb")

    def write_status(self, extra=None):
        payload = {
            "camera_id": self.camera_id,
            "mode": self.mode,
            "updated_at": time.time(),
            "uptime_seconds": round(time.time() - self.started_at, 1),
            "frames_processed": self.frames,
            "tracked_now": self.current_count,
            "peak_tracked": self.peak_count,
            "unique_tracks": len(self.seen_track_ids),
            "last_detection_at": self.last_detection_at,
            "has_snapshot": os.path.exists(self.snapshot_path),
        }
        if extra:
            payload.update(extra)
        self._atomic_write(self.status_path, json.dumps(payload), "w")

    @staticmethod
    def _atomic_write(path, data, mode):
        """Write via a temp file + rename so the backend never serves a
        half-written JPEG or a truncated JSON document."""
        directory = os.path.dirname(path)
        fd, tmp = tempfile.mkstemp(dir=directory, suffix=".tmp")
        try:
            with os.fdopen(fd, mode) as fh:
                fh.write(data)
            os.replace(tmp, path)
        except Exception:
            if os.path.exists(tmp):
                os.unlink(tmp)
            raise

    def cleanup(self):
        """Remove published artefacts on a clean exit -- a stale snapshot
        from a worker that is no longer running would misrepresent a dead
        detector as a live one."""
        for path in (self.status_path, self.snapshot_path):
            try:
                os.unlink(path)
            except OSError:
                pass
