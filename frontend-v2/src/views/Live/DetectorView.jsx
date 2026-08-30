import { useEffect, useState } from "react";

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
  // Cache-busting token: the snapshot file is replaced in place, so the URL
  // alone never changes and the browser would hold the first frame forever.
  const [tick, setTick] = useState(0);

  useEffect(() => {
    setTelemetry(null);
    setMissing(false);
  }, [cameraId, mode]);

  usePolling(async () => {
    try {
      setTelemetry(await api(`/analytics/telemetry/${cameraId}?mode=${mode}`));
      setMissing(false);
      setTick((t) => t + 1);
    } catch (_) {
      // 404 simply means no worker has published for this camera yet
      setMissing(true);
    }
  }, 2000);

  if (missing || !telemetry) {
    return <p className="hint">No detector output yet — start {mode} analytics to see detections.</p>;
  }

  const lastSeen = telemetry.last_detection_at
    ? `${Math.round(Date.now() / 1000 - telemetry.last_detection_at)}s ago`
    : "nothing yet";

  return (
    <div className="detector-view">
      <img
        className="detector-frame"
        src={`${API}/analytics/snapshot/${cameraId}?mode=${mode}&t=${tick}`}
        alt={`Latest ${mode} detections on camera ${cameraId}`}
      />
      {telemetry.stale && (
        <p className="hint detector-stale">
          Detector output is {telemetry.age_seconds}s old — the worker may have stopped.
        </p>
      )}
      <dl className="detector-stats">
        <div><dt>tracked now</dt><dd>{telemetry.tracked_now}</dd></div>
        <div><dt>unique tracks</dt><dd>{telemetry.unique_tracks}</dd></div>
        <div><dt>peak</dt><dd>{telemetry.peak_tracked}</dd></div>
        <div><dt>fps</dt><dd>{telemetry.fps ?? "—"}</dd></div>
        <div><dt>last detection</dt><dd>{lastSeen}</dd></div>
        {mode === "vehicle" && (
          <div><dt>plates reported</dt><dd>{telemetry.plates_reported ?? 0}</dd></div>
        )}
        {mode === "person" && (
          <div><dt>windows posted</dt><dd>{telemetry.windows_posted ?? 0}</dd></div>
        )}
      </dl>
      {mode === "vehicle" && telemetry.plates_reported === 0 && telemetry.unique_tracks > 0 && (
        <p className="hint">
          Vehicles are being detected and tracked, but no plate has met the confirmation
          bar on this camera. That is the expected result where the survey marked the
          camera as not ANPR-viable.
        </p>
      )}
      {telemetry.time_anchored === false && (
        <p className="hint detector-warn">
          Stream not yet time-anchored — a confirmed plate would be held back rather
          than recorded with an invented timestamp.
        </p>
      )}
    </div>
  );
}
