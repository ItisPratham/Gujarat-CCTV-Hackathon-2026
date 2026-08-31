import { useEffect, useState } from "react";

import { api } from "../../api.js";
import { LiveBadge } from "../../components/Badge.jsx";
import { useCameras } from "../../context/CamerasContext.jsx";
import { usePageTitle } from "../../hooks/usePageTitle.js";

function fmtTime(iso) {
  return new Date(iso).toLocaleString();
}

export default function HealthHistoryView() {
  usePageTitle("Registry · Health history");
  const { cameras } = useCameras();
  const [cameraId, setCameraId] = useState("");
  const [history, setHistory] = useState([]);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!cameraId) {
      setHistory([]);
      return undefined;
    }
    let cancelled = false;
    setError("");
    api(`/cameras/${encodeURIComponent(cameraId)}/health-history`)
      .then((rows) => { if (!cancelled) setHistory(rows); })
      .catch((err) => { if (!cancelled) setError(err.message); });
    return () => { cancelled = true; };
  }, [cameraId]);

  const selected = cameras.find((camera) => camera.camera_id === cameraId);

  return (
    <>
      <div className="toolbar">
        <select value={cameraId} onChange={(e) => setCameraId(e.target.value)} aria-label="Camera health history">
          <option value="">Select an authorised camera</option>
          {cameras.map((camera) => (
            <option key={camera.camera_id} value={camera.camera_id}>{camera.name} — {camera.location_text}</option>
          ))}
        </select>
      </div>
      {selected && (
        <p className="hint">
          Current catalogue state: <LiveBadge value={selected.is_live} /> · last successful transport: {selected.last_successful_connect ? fmtTime(selected.last_successful_connect) : "never"}
          {selected.health_reason ? ` · latest probe: ${selected.health_reason}` : ""}
        </p>
      )}
      {error && <p className="hint hint-warn">Health history unavailable: {error}</p>}
      {cameraId && !error && history.length === 0 && <p className="hint">No probe observations yet. Run a single-camera probe to record one.</p>}
      {history.length > 0 && (
        <table>
          <thead><tr><th>Observed UTC</th><th>Status</th><th>Transport</th><th>Catalogue live</th><th>Reason</th></tr></thead>
          <tbody>
            {history.map((row) => (
              <tr key={row.id}>
                <td>{fmtTime(row.observed_at)}</td>
                <td>{row.status}</td>
                <td>{row.transport_ok}</td>
                <td><LiveBadge value={row.is_live} /></td>
                <td>{row.reason ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
