import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";

import { api } from "../../api.js";
import { useAlerts } from "../../context/AlertsContext.jsx";
import { canAccessDepartment, useAuth } from "../../context/AuthContext.jsx";
import { usePageTitle } from "../../hooks/usePageTitle.js";

const STATUSES = ["open", "acknowledged", "resolved"];

function fmtTime(iso) {
  return new Date(iso).toLocaleString();
}

function severityBadge(sev) {
  const cls = sev === "high" ? "badge-bad" : sev === "medium" ? "badge-warn" : "badge-muted";
  return <span className={`badge ${cls}`}>{sev}</span>;
}

function statusBadge(status) {
  const cls = status === "open" ? "badge-bad" : status === "acknowledged" ? "badge-warn" : "badge-ok";
  return <span className={`badge ${cls}`}>{status}</span>;
}

export default function AlertsView() {
  usePageTitle("Alerts");
  const { user } = useAuth();
  const { openAlerts, justArrivedIds, refresh } = useAlerts();
  const [status, setStatus] = useState("open");
  const [cameraId, setCameraId] = useState("");
  const [otherAlerts, setOtherAlerts] = useState([]);
  const [busyId, setBusyId] = useState(null);

  // "open" is already polled by AlertsContext every 4s -- reuse it instead
  // of running a second poller for the same data. Any other status filter
  // gets its own one-off fetch.
  useEffect(() => {
    if (status === "open") return undefined;
    let cancelled = false;
    (async () => {
      const params = new URLSearchParams({ status });
      if (cameraId) params.set("camera_id", cameraId);
      const data = await api(`/alerts?${params.toString()}`);
      if (!cancelled) setOtherAlerts(data);
    })();
    return () => {
      cancelled = true;
    };
  }, [status, cameraId]);

  const rows = useMemo(() => {
    if (status === "open") {
      return cameraId ? openAlerts.filter((a) => a.camera_id === cameraId) : openAlerts;
    }
    return otherAlerts;
  }, [status, cameraId, openAlerts, otherAlerts]);

  async function act(alertId, action) {
    setBusyId(alertId);
    try {
      await api(`/alerts/${alertId}/${action}`, { method: "POST" });
      await refresh();
      if (status !== "open") {
        const params = new URLSearchParams({ status });
        if (cameraId) params.set("camera_id", cameraId);
        setOtherAlerts(await api(`/alerts?${params.toString()}`));
      }
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="view active">
      <div className="toolbar">
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <input
          placeholder="Filter by camera id"
          value={cameraId}
          onChange={(e) => setCameraId(e.target.value)}
          style={{ maxWidth: 180 }}
        />
      </div>

      {rows.length === 0 ? (
        <p className="hint">
          {status === "open"
            ? "No open alerts. Start analytics on a camera to begin monitoring."
            : `No ${status} alerts.`}
        </p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Time</th>
              <th>Plate</th>
              <th>Camera</th>
              <th>Location</th>
              <th>Reason</th>
              <th>Severity</th>
              <th>Confidence</th>
              <th>Status</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((a) => (
              <tr key={a.id} className={justArrivedIds.has(a.id) ? "row-flash" : ""}>
                <td>{fmtTime(a.event_time)}</td>
                <td>
                  <Link to={`/journey/${a.plate}`}>{a.plate}</Link>
                </td>
                <td>{a.camera_name}</td>
                <td>{a.location_text}</td>
                <td>{a.reason_code ?? "—"}</td>
                <td>{severityBadge(a.severity)}</td>
                <td>{a.match_confidence != null ? a.match_confidence.toFixed(2) : "—"}</td>
                <td>{statusBadge(a.status)}</td>
                <td>
                  {canAccessDepartment(user, a.department, "operator") && a.status === "open" && (
                    <>
                      <button className="link-btn" disabled={busyId === a.id} onClick={() => act(a.id, "acknowledge")}>
                        Acknowledge
                      </button>{" "}
                      <button className="link-btn" disabled={busyId === a.id} onClick={() => act(a.id, "resolve")}>
                        Resolve
                      </button>
                    </>
                  )}
                  {canAccessDepartment(user, a.department, "operator") && a.status === "acknowledged" && (
                    <button className="link-btn" disabled={busyId === a.id} onClick={() => act(a.id, "resolve")}>
                      Resolve
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
