import { useState } from "react";

import { api } from "../../api.js";
import { useToast } from "../../components/Toast.jsx";
import { usePolling } from "../../hooks/usePolling.js";

function StatusDot({ state }) {
  const cls =
    state === "running" ? "status-dot-running"
      : state === "queued" ? "status-dot-queued"
        : "status-dot-stopped";
  return <span className={`status-dot ${cls}`} />;
}

/**
 * Two rows, ANPR and Person. ANPR toggles `cameras.analytics_enabled` -- a
 * persistent intent the auto-start supervisor acts on (see
 * backend/app/routers/analytics.py), not a direct start/stop. Person mode
 * has no such persistent column (it's the bonus, manual path per the build
 * spec's §2.3), so its row is a direct start/stop against the worker
 * instead. Both rows' running-state comes from the same 5s poll of
 * GET /analytics/status/:camera_id.
 */
export default function AnalyticsToggle({ camera, onCameraUpdated }) {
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

  async function toggleAnpr(enabled) {
    setBusy("vehicle");
    try {
      const updated = await api(`/cameras/${camera.camera_id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ analytics_enabled: enabled }),
      });
      onCameraUpdated(updated);
      showToast(enabled ? "Continuous ANPR monitoring enabled" : "Continuous ANPR monitoring disabled");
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
              broken. The supervisor reports queue position for exactly this. */}
          {vehicleStatus?.state === "queued" && (
            <em className="analytics-note" title="Enabled, waiting for a worker slot to free up">
              {" "}queued #{vehicleStatus.queue_position}
            </em>
          )}
        </span>
        <label className="switch">
          <input
            type="checkbox"
            checked={camera.analytics_enabled}
            disabled={busy === "vehicle"}
            onChange={(e) => toggleAnpr(e.target.checked)}
          />
        </label>
      </div>
      <div className="analytics-row">
        <StatusDot state={personStatus?.state} />
        <span>Person</span>
        <button className="link-btn" disabled={busy === "person"} onClick={() => togglePerson(!personStatus?.running)}>
          {personStatus?.running ? "Stop" : "Start"}
        </button>
      </div>
    </div>
  );
}
