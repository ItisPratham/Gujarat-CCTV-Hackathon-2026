import { useState } from "react";

import { api } from "../../api.js";
import StatusDot from "../../components/StatusDot.jsx";
import { useToast } from "../../components/Toast.jsx";
import { canAccessDepartment, useAuth } from "../../context/AuthContext.jsx";
import { usePolling } from "../../hooks/usePolling.js";

/**
 * Two rows, ANPR and Person. ANPR toggles `cameras.analytics_enabled` -- a
 * persistent intent the auto-start supervisor acts on (see
 * backend/app/routers/analytics.py), not a direct start/stop. Several
 * cameras may hold it at once, up to `max_concurrent_vehicle_workers`
 * (demo default 3; production-safe default 1) -- the backend's own
 * priority-ordered supervisor tick decides running-vs-queued, so this
 * control just expresses intent and shows whatever state comes back,
 * rather than pre-emptively freeing a slot by disabling some other camera.
 * Person mode has no such persistent column (it's the bonus, manual path
 * per the build spec's §2.3), so its row is a direct start/stop against
 * the worker instead. Both rows' running-state comes from the same 5s poll
 * of GET /analytics/status/:camera_id.
 */
export default function AnalyticsToggle({ camera, onCameraUpdated }) {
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

  const vehicleStatus = statuses.find((s) => s.mode === "vehicle");
  const personStatus = statuses.find((s) => s.mode === "person");

  async function toggleAnpr(enabled) {
    setBusy("vehicle");
    try {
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
      // A 429 (concurrency cap full) is also expected here -- the camera
      // is still enabled and will start the moment a slot frees, so it is
      // not treated as a failure.
      const path = enabled
        ? `/analytics/start?camera_id=${camera.camera_id}&mode=vehicle`
        : `/analytics/stop?camera_id=${camera.camera_id}&mode=vehicle`;
      await api(path, { method: "POST" }).catch(() => {});

      onCameraUpdated(updated);
      setStatuses(await api(`/analytics/status/${camera.camera_id}`));
      showToast(enabled ? "ANPR enabled for this camera" : "ANPR stopped");
    } catch (err) {
      showToast("Failed: " + err.message);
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
            checked={camera.analytics_enabled}
            disabled={!canOperate || busy === "vehicle"}
            onChange={(e) => toggleAnpr(e.target.checked)}
          />
        </label>
      </div>
      <div className="analytics-row">
        <StatusDot state={personStatus?.state} />
        <span>Person</span>
        {canOperate ? (
          <button className="link-btn" disabled={busy === "person"} onClick={() => togglePerson(!personStatus?.running)}>
            {personStatus?.running ? "Stop" : "Start"}
          </button>
        ) : <span className="analytics-note">view only</span>}
      </div>
    </div>
  );
}
