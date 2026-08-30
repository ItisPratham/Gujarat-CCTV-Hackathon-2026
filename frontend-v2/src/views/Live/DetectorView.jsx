import { useEffect, useState } from "react";
import { Info, ScanEye, TriangleAlert } from "lucide-react";

import { API, api } from "../../api.js";
import { usePolling } from "../../hooks/usePolling.js";

/**
 * What the detector is actually seeing on this camera: the latest annotated
 * frame (boxes, track ids, plate belief) plus rolling counts.
 *
 * This exists because a running worker was previously invisible unless it
 * confirmed a plate -- and most sandbox cameras were surveyed as unable to
 * resolve one at all, so a perfectly healthy detector could run for an hour
 * and show nothing. Vehicle/person detection was happening the whole time
 * and simply had nowhere to appear.
 *
 * Deliberately labelled a detector view, not an overlay: the worker holds
 * its own connection to the stream, independent of the browser's player, so
 * the two are seconds apart by construction and drawing these boxes on top
 * of the live video would misrepresent them as frame-accurate.
 */
export default function DetectorView({ cameraId, mode }) {
  const [telemetry, setTelemetry] = useState(null);
  const [missing, setMissing] = useState(false);
  // One long-lived MJPEG connection, rendered natively by the <img>. The
  // `k` token exists only to force a brand-new connection when the camera
  // or mode changes (or after a reconnect), never to fetch a frame.
  //
  // This replaced per-frame polling of /analytics/snapshot. Polling could
  // not be made to work here at any interval: nine HLS players on this
  // origin exhaust the browser's ~6-connection HTTP/1.1 budget, so snapshot
  // requests queued for seconds behind video segments and the <img> often
  // never completed a load at all -- a blank panel, or one several seconds
  // behind the live player, while the worker itself was reporting 24 fps.
  // See the backend's analytics_stream docstring for the measurements.
  const [k, setK] = useState(0);

  useEffect(() => {
    setTelemetry(null);
    setMissing(false);
    setK((n) => n + 1);
  }, [cameraId, mode]);

  usePolling(async () => {
    try {
      setTelemetry(await api(`/analytics/telemetry/${cameraId}?mode=${mode}`));
      setMissing(false);
    } catch (_) {
      // 404 simply means no worker has published for this camera yet
      setMissing(true);
    }
  }, 500);

  if (missing || !telemetry) {
    return (
      <div className="detector">
        <div className="detector-frame-wrap">
          <span className="tile-placeholder">
            <ScanEye size={22} strokeWidth={1.5} className="tile-placeholder-icon" aria-hidden="true" />
            <span className="tile-placeholder-label">
              No detector output yet — start {mode} analytics above to see detections.
            </span>
          </span>
        </div>
      </div>
    );
  }

  const lastSeen = telemetry.last_detection_at
    ? `${Math.round(Date.now() / 1000 - telemetry.last_detection_at)}s ago`
    : "nothing yet";

  const backlogPressured =
    telemetry.queue_capacity != null && telemetry.queue_depth / telemetry.queue_capacity > 0.7;

  return (
    <div className="detector">
      <div className="detector-frame-wrap">
        <img
          className="detector-frame"
          src={`${API}/analytics/stream/${cameraId}?mode=${mode}&k=${k}`}
          alt={`Live ${mode} detections on camera ${cameraId}`}
          // The stream ends itself when the worker stops publishing; retry so
          // the view comes back on its own once a worker is running again.
          onError={() => setTimeout(() => setK((n) => n + 1), 2000)}
        />
        <span className="detector-frame-badge">
          <span className="live-dot live-dot-animated" /> {mode} detector
        </span>
      </div>

      {telemetry.stale && (
        <p className="detector-note detector-note-warn">
          <TriangleAlert size={14} strokeWidth={2} aria-hidden="true" />
          <span>
            Detector output is {telemetry.age_seconds}s old — the worker may have stopped.
          </span>
        </p>
      )}

      <dl className="detector-stats">
        <div className="detector-stat">
          <dt>tracked now</dt>
          <dd>{telemetry.tracked_now}</dd>
        </div>
        <div className="detector-stat">
          <dt>unique tracks</dt>
          <dd>{telemetry.unique_tracks}</dd>
        </div>
        <div className="detector-stat">
          <dt>peak</dt>
          <dd>{telemetry.peak_tracked}</dd>
        </div>
        <div className="detector-stat">
          <dt>fps</dt>
          <dd>{telemetry.fps ?? "—"}</dd>
        </div>
        <div className="detector-stat">
          <dt>last detection</dt>
          <dd>{lastSeen}</dd>
        </div>
        {mode === "vehicle" && (
          <div className="detector-stat">
            <dt>plates reported</dt>
            <dd>{telemetry.plates_reported ?? 0}</dd>
          </div>
        )}
        {telemetry.queue_capacity != null && (
          <div className="detector-stat">
            <dt title="Decoded frames waiting for inference. Rising means this worker is falling behind the live feed -- normal briefly after a stream stall, a problem if it stays near capacity.">
              backlog
            </dt>
            {/* Turns amber only once the queue is genuinely under pressure,
                so the colour means something when it appears. */}
            <dd className={backlogPressured ? "is-warn" : undefined}>
              {telemetry.queue_depth}/{telemetry.queue_capacity}
            </dd>
          </div>
        )}
        {telemetry.resyncs > 0 && (
          <div className="detector-stat">
            <dt title="Times the worker reconnected specifically to get back to the live edge, after decoding had fallen behind the stream. Distinct from reconnects forced by the stream dropping.">
              live re-syncs
            </dt>
            <dd>{telemetry.resyncs}</dd>
          </div>
        )}
        {telemetry.dropped_frames > 0 && (
          <div className="detector-stat">
            <dt title="Frames evicted because the backlog above was already full when a new one arrived -- these were never seen by the detector.">
              dropped
            </dt>
            <dd className="is-warn">{telemetry.dropped_frames}</dd>
          </div>
        )}
        {mode === "person" && (
          <div className="detector-stat">
            <dt>windows posted</dt>
            <dd>{telemetry.windows_posted ?? 0}</dd>
          </div>
        )}
      </dl>

      {mode === "vehicle" && telemetry.plates_reported === 0 && telemetry.unique_tracks > 0 && (
        <p className="detector-note detector-note-info">
          <Info size={14} strokeWidth={2} aria-hidden="true" />
          <span>
            Vehicles are being detected and tracked, but no plate has met the confirmation bar
            on this camera. That is the expected result where the survey marked the camera as
            not ANPR-viable.
          </span>
        </p>
      )}

      {telemetry.time_anchored === false && (
        <p className="detector-note detector-note-warn">
          <TriangleAlert size={14} strokeWidth={2} aria-hidden="true" />
          <span>
            Stream not yet time-anchored — a confirmed plate would be held back rather than
            recorded with an invented timestamp.
          </span>
        </p>
      )}
    </div>
  );
}
