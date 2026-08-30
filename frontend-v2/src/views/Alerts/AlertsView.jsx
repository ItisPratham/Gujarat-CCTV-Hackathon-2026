import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { BellOff, Search } from "lucide-react";

import { api } from "../../api.js";
import EmptyState from "../../components/EmptyState.jsx";
import PageHead from "../../components/PageHead.jsx";
import { useAlerts } from "../../context/AlertsContext.jsx";
import { useReveal } from "../../motion/useReveal.js";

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

  // Rebuilt whenever the row count changes so newly-polled rows are picked
  // up by the reveal rather than left at their hidden start state.
  const scope = useReveal([rows.length, status]);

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
    <section ref={scope}>
      <PageHead
        title="Alerts"
        subtitle="Watchlist matches raised by the detectors, newest first. Open alerts are polled every four seconds regardless of which view is on screen."
      />

      <div className="toolbar">
        <select
          className="select"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          aria-label="Filter by alert status"
        >
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <span className="input-icon-wrap">
          <Search size={14} strokeWidth={2} aria-hidden="true" />
          <input
            className="input"
            placeholder="Filter by camera id"
            value={cameraId}
            onChange={(e) => setCameraId(e.target.value)}
            aria-label="Filter by camera id"
          />
        </span>
      </div>

      {rows.length === 0 ? (
        <EmptyState icon={BellOff} title={status === "open" ? "No open alerts" : `No ${status} alerts`}>
          {status === "open"
            ? "Nothing is currently awaiting action. Start ANPR on a camera from the Live view to begin matching against the watchlist."
            : `No alerts have reached the ${status} state yet.`}
        </EmptyState>
      ) : (
        <div className="table-wrap">
          <div className="table-scroll">
            <table className="data">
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
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((a) => (
                  <tr
                    key={a.id}
                    className={justArrivedIds.has(a.id) ? "row-flash" : ""}
                    data-reveal
                    data-reveal-group="alerts"
                  >
                    <td className="num">{fmtTime(a.event_time)}</td>
                    <td className="num">
                      <Link to={`/journey/${a.plate}`}>{a.plate}</Link>
                    </td>
                    <td>{a.camera_name}</td>
                    <td>{a.location_text}</td>
                    <td>{a.reason_code ?? "—"}</td>
                    <td>{severityBadge(a.severity)}</td>
                    <td className="num">
                      {a.match_confidence != null ? a.match_confidence.toFixed(2) : "—"}
                    </td>
                    <td>{statusBadge(a.status)}</td>
                    <td className="actions">
                      {a.status === "open" && (
                        <>
                          <button
                            className="link-btn"
                            disabled={busyId === a.id}
                            onClick={() => act(a.id, "acknowledge")}
                          >
                            Acknowledge
                          </button>{" "}
                          <button
                            className="link-btn"
                            disabled={busyId === a.id}
                            onClick={() => act(a.id, "resolve")}
                          >
                            Resolve
                          </button>
                        </>
                      )}
                      {a.status === "acknowledged" && (
                        <button
                          className="link-btn"
                          disabled={busyId === a.id}
                          onClick={() => act(a.id, "resolve")}
                        >
                          Resolve
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}
