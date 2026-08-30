import { useState } from "react";

import { api } from "../../api.js";
import Button from "../../components/Button.jsx";
import { useToast } from "../../components/Toast.jsx";
import { usePolling } from "../../hooks/usePolling.js";

function StatusDot({ state }) {
  const cls =
    state === "running" ? "status-dot-running"
      : state === "queued" ? "status-dot-queued"
        : "status-dot-stopped";
  return <span className={`status-dot ${cls}`} aria-hidden="true" />;
}

/**
 * Two rows, ANPR and Person. ANPR toggles `cameras.analytics_enabled` -- a
 * persistent intent the auto-start supervisor acts on (see
 * backend/app/routers/analytics.py), not a direct start/stop. Only one
 * camera may hold it at a time system-wide (GPU-bound, see
 * max_concurrent_vehicle_workers); LiveView ties it to focus, and this
 * component hands the slot over from whichever camera currently has it
 * (`otherEnabledCameraId`) rather than erroring. Person mode has no such
 * persistent column (it's the bonus, manual path per the build spec's
 * §2.3), so its row is a direct start/stop against the worker instead.
 * Both rows' running-state comes from the same 5s poll of
 * GET /analytics/status/:camera_id.
 */
export default function AnalyticsToggle({ camera, onCameraUpdated, otherEnabledCameraId }) {
  const [statuses, setStatuses] = useState([]);
  const [busy, setBusy] = useState(null);
  const showToast = useToast();

  usePolling(async () => {
    try {
      setStatuses(await api(`/analytics/status/${camera.camera_id}`));
    } catch (_) {
      // a failed poll just tries again next tick
    }
  }, 5000);

  const vehicleStatus = statuses.find((s) => s.mode === "vehicle");
  const personStatus = statuses.find((s) => s.mode === "person");

  // ANPR is one worker system-wide (max_concurrent_vehicle_workers=1 --
  // this GPU only holds the accurate detector's real-time framerate solo,
  // not under contention). Turning it on here must hand off the slot from
  // whichever other camera holds it, rather than erroring with "already at
  // capacity" -- the operator's intent in clicking this switch is "run it
  // HERE now", not "queue behind whoever had it first".
  async function toggleAnpr(enabled) {
    setBusy("vehicle");
    try {
      if (enabled && otherEnabledCameraId) {
        await api(`/cameras/${otherEnabledCameraId}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ analytics_enabled: false }),
        });
        // Free the single vehicle slot now rather than waiting for the
        // supervisor to notice -- otherwise the start below races the
        // outgoing worker and loses on the concurrency cap.
        await api(`/analytics/stop?camera_id=${otherEnabledCameraId}&mode=vehicle`, {
          method: "POST",
        }).catch(() => {}); // 404 = it wasn't running; nothing to free
      }
      const updated = await api(`/cameras/${camera.camera_id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ analytics_enabled: enabled }),
      });

      // Act on the click immediately instead of leaving it to the next
      // supervisor tick. The column is the persistent intent and the
      // supervisor still reconciles it, but a tick is up to 10s away --
      // long enough that pressing the switch looked like it had done
      // nothing, which is exactly how "it only works sometimes" starts.
      // Conflicts are expected and benign: 409 = already running, 404 =
      // already stopped. Both mean the desired state is the actual state.
      const path = enabled
        ? `/analytics/start?camera_id=${camera.camera_id}&mode=vehicle`
        : `/analytics/stop?camera_id=${camera.camera_id}&mode=vehicle`;
      await api(path, { method: "POST" }).catch(() => {});

      onCameraUpdated(updated);
      setStatuses(await api(`/analytics/status/${camera.camera_id}`));
      showToast(enabled ? "ANPR running on this camera" : "ANPR stopped");
    } catch (err) {
      showToast("Failed: " + err.message, "error");
    } finally {
      setBusy(null);
    }
  }

  async function togglePerson(start) {
    setBusy("person");
    try {
      if (start) {
        await api(`/analytics/start?camera_id=${camera.camera_id}&mode=person`, { method: "POST" });
        showToast("Person counting started");
      } else {
        await api(`/analytics/stop?camera_id=${camera.camera_id}&mode=person`, { method: "POST" });
        showToast("Person counting stopped");
      }
      setStatuses(await api(`/analytics/status/${camera.camera_id}`));
    } catch (err) {
      // A blocked toggle (e.g. the concurrency cap's 429) surfaces here
      // directly rather than failing silently.
      showToast("Failed: " + err.message, "error");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div>
      <p className="section-title">Analytics</p>
      <div className="analytics-block">
        <div className="analytics-row">
          <StatusDot state={vehicleStatus?.state} />
          <span className="analytics-row-text">
            <span className="analytics-row-name">
              ANPR
              {/* "Enabled but waiting for a free worker slot" and "not
                  running" used to render identically, which made a queued
                  camera look broken. The supervisor reports queue position
                  for exactly this. */}
              {vehicleStatus?.state === "queued" && (
                <em className="analytics-note" title="Enabled, waiting for a worker slot to free up">
                  {" "}queued #{vehicleStatus.queue_position}
                </em>
              )}
            </span>
            <span className="analytics-sub">One camera at a time, system-wide</span>
          </span>
          <label className="switch" title={camera.analytics_enabled ? "Turn ANPR off" : "Run ANPR on this camera"}>
            <input
              type="checkbox"
              checked={camera.analytics_enabled}
              disabled={busy === "vehicle"}
              onChange={(e) => toggleAnpr(e.target.checked)}
              aria-label="Run ANPR on this camera"
            />
          </label>
        </div>

        <div className="analytics-row">
          <StatusDot state={personStatus?.state} />
          <span className="analytics-row-text">
            <span className="analytics-row-name">Person counting</span>
            <span className="analytics-sub">Manual start/stop</span>
          </span>
          <Button
            size="sm"
            busy={busy === "person"}
            onClick={() => togglePerson(!personStatus?.running)}
          >
            {personStatus?.running ? "Stop" : "Start"}
          </Button>
        </div>
      </div>
    </div>
  );
}
