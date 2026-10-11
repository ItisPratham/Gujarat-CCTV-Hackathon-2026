import { useState } from "react";

import { api } from "../../api.js";
import StatusDot from "../../components/StatusDot.jsx";
import { useToast } from "../../components/Toast.jsx";
import { canAccessDepartment, useAuth } from "../../context/AuthContext.jsx";
import { usePolling } from "../../hooks/usePolling.js";

/**
 * Three rows -- ANPR, Person and Suspicious activity -- each a switch.
 *
 * ANPR toggles `cameras.analytics_finetuned_enabled`, a persistent intent the
 * auto-start supervisor acts on (see backend/app/routers/analytics.py), not
 * a direct start/stop: several cameras may hold it at once, up to
 * `max_concurrent_vehicle_finetuned_workers`, and the supervisor decides
 * running-vs-queued. That is mode `vehicle_finetuned`: the fine-tuned weights
 * when the backend has the file, stock yolo11x when it does not. The switch
 * offers no model choice. `vehicle` (`analytics_enabled`) is always stock and
 * is what client/'s "Baseline" option sets; a camera on it shows as on here
 * and switching it off stops it. Person and Suspicious have no such column
 * (both are the manual bonus path), so their switches are a direct
 * start/stop against the worker. All three used to look different (ANPR a
 * switch, Person a text button); they are now one consistent switch control
 * so an operator reads the wall the same way for every mode. Every row's
 * running-state comes from the same 5s poll of GET /analytics/status/:id.
 */
const MANUAL_MODES = [
  {
    mode: "person",
    title: "Person",
    labels: { started: "Person counting started", stopped: "Person counting stopped" },
  },
  {
    mode: "suspicious",
    title: "Suspicious activity",
    labels: { started: "Suspicious-activity detection started", stopped: "Suspicious-activity detection stopped" },
  },
];

export default function AnalyticsToggle({ camera, onCameraUpdated, onAnprEnabled }) {
  const { user } = useAuth();
  const canOperate = canAccessDepartment(user, camera.department, "operator");
  const [statuses, setStatuses] = useState([]);
  const [busy, setBusy] = useState(null);
  const showToast = useToast();

  usePolling(async () => {
    try {
      setStatuses(await api(`/analytics/status/${camera.camera_id}`));
    } catch {
      // a failed poll just tries again next tick
    }
  }, 5000);

  // Either vehicle mode. The reply lists running, then queued, then exited.
  const vehicleStatus = statuses.find((s) => s.mode.startsWith("vehicle"));

  async function toggleAnpr(enabled) {
    setBusy("vehicle");
    try {
      const updated = await api(`/cameras/${camera.camera_id}`, {
        method: "PUT",
        json: enabled
          ? { analytics_finetuned_enabled: true }
          : { analytics_enabled: false, analytics_finetuned_enabled: false },
      });

      // Act on the click immediately instead of leaving it to the next
      // supervisor tick. The column is the persistent intent and the
      // supervisor still reconciles it, but a tick is up to 10s away --
      // long enough that pressing the switch looked like it had done
      // nothing, which is exactly how "it only works sometimes" starts.
      // Conflicts are expected and benign: 409 = already running, 404 =
      // already stopped. Both mean the desired state is the actual state.
      // A 429 (concurrency cap full) is also expected here -- the camera
      // is still enabled and will start the moment a slot frees, so it is
      // not treated as a failure.
      // Off stops the mode this camera was on, which is `vehicle` only for
      // one that held analytics_enabled.
      const mode = !enabled && camera.analytics_enabled ? "vehicle" : "vehicle_finetuned";
      const path = `/analytics/${enabled ? "start" : "stop"}?camera_id=${camera.camera_id}&mode=${mode}`;
      try {
        await api(path, { method: "POST" });
      } catch (startError) {
        // 409 means the worker was already running. 429 is an honest queued
        // state: the persisted intent is retained and the supervisor starts
        // it when capacity frees. Other errors must surface; swallowing them
        // made a broken custom stream look as if ANPR had started.
        // api() puts the HTTP code on err.status; the message is the
        // server's sentence, with no code prefix to parse.
        const expectedConflict = enabled
          ? startError.status === 409 || startError.status === 429
          : startError.status === 404;
        if (!expectedConflict) {
          // The intent update precedes the explicit launch so the supervisor
          // can reconcile it. If this immediate launch fails for a real
          // reason (for example no configured HLS/RTSP source), undo that
          // intent as well; otherwise it would keep retrying invisibly.
          if (enabled) {
            const reverted = await api(`/cameras/${camera.camera_id}`, {
              method: "PUT",
              json: { analytics_finetuned_enabled: false },
            });
            onCameraUpdated(reverted);
          }
          throw startError;
        }
      }

      onCameraUpdated(updated);
      setStatuses(await api(`/analytics/status/${camera.camera_id}`));
      if (enabled) onAnprEnabled?.();
      showToast(enabled ? "ANPR enabled for this camera" : "ANPR stopped");
    } catch (err) {
      showToast("Failed: " + err.message);
    } finally {
      setBusy(null);
    }
  }

  // Person and Suspicious share the same direct start/stop shape -- one
  // helper, parameterised by mode and the labels an operator sees.
  async function toggleManual(mode, start, labels) {
    setBusy(mode);
    try {
      const path = `/analytics/${start ? "start" : "stop"}?camera_id=${camera.camera_id}&mode=${mode}`;
      await api(path, { method: "POST" });
      showToast(start ? labels.started : labels.stopped);
      setStatuses(await api(`/analytics/status/${camera.camera_id}`));
    } catch (err) {
      // A blocked toggle (e.g. the concurrency cap's 429) surfaces here
      // directly rather than failing silently.
      showToast("Failed: " + err.message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="analytics-toggle">
      <div className="analytics-row">
        <StatusDot state={vehicleStatus?.state} />
        <span>
          ANPR
          {/* "Enabled but waiting for a free worker slot" and "not running"
              used to render identically, which made a queued camera look
              broken. The supervisor reports queue position for exactly this
              -- and, if it's actually been failing to start rather than
              just waiting, why (last_error), so a stuck camera is
              distinguishable from one that's merely behind three others. */}
          {vehicleStatus?.state === "queued" && (
            <em
              className="analytics-note"
              title={
                vehicleStatus.last_error
                  ? `Enabled, waiting for a worker slot. Last failure (#${vehicleStatus.failure_count}): ${vehicleStatus.last_error}`
                  : "Enabled, waiting for a worker slot to free up"
              }
            >
              {" "}queued #{vehicleStatus.queue_position}
              {vehicleStatus.last_error ? " ⚠" : ""}
            </em>
          )}
        </span>
        <label className="switch">
          <input
            type="checkbox"
            checked={camera.analytics_enabled || camera.analytics_finetuned_enabled}
            disabled={!canOperate || !camera.analytics_stream_available || busy === "vehicle"}
            onChange={(e) => toggleAnpr(e.target.checked)}
          />
        </label>
      </div>

      {MANUAL_MODES.map(({ mode, title, labels }) => {
        const status = statuses.find((s) => s.mode === mode);
        return (
          <div key={mode} className="analytics-row">
            <StatusDot state={status?.state} />
            <span>{title}</span>
            <label className="switch">
              <input
                type="checkbox"
                checked={!!status?.running}
                disabled={!canOperate || busy === mode}
                onChange={(e) => toggleManual(mode, e.target.checked, labels)}
              />
            </label>
          </div>
        );
      })}

      {!camera.analytics_stream_available && (
        <span className="analytics-note">no HLS or RTSP source for analytics</span>
      )}
      {!canOperate && <span className="analytics-note">view only — operator clearance is required to change analytics</span>}
    </div>
  );
}
