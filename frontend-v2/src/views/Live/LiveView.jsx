import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";

import { api } from "../../api.js";
import { MetadataBadge } from "../../components/Badge.jsx";
import { useCameras } from "../../context/CamerasContext.jsx";
import { DEPARTMENTS } from "../Registry/constants.js";
import AnalyticsToggle from "./AnalyticsToggle.jsx";
import CameraTile from "./CameraTile.jsx";
import FocusedPlayer from "./FocusedPlayer.jsx";

// GOV-ING-012: every connected client is a separate stream copy on the
// gateway. Thirty players at once would degrade the gateway and the
// browser -- hard cap regardless of how many cameras are in view.
const CONCURRENCY_CAP = 9;

export default function LiveView() {
  const { cameras, refresh } = useCameras();
  const [dept, setDept] = useState("");
  const [anpr, setAnpr] = useState("");
  const [analyticsFilter, setAnalyticsFilter] = useState("");
  const [focusedId, setFocusedId] = useState(null);
  const [visibleIds, setVisibleIds] = useState(() => new Set());
  const [recentSightings, setRecentSightings] = useState([]);

  const filtered = useMemo(
    () =>
      cameras.filter((c) => {
        if (dept && c.department !== dept) return false;
        if (anpr === "true" && c.anpr_viable !== true) return false;
        if (anpr === "false" && c.anpr_viable !== false) return false;
        if (analyticsFilter === "true" && !c.analytics_enabled) return false;
        return true;
      }),
    [cameras, dept, anpr, analyticsFilter]
  );

  const focusedCamera = cameras.find((c) => c.camera_id === focusedId) ?? null;
  // "Selecting a tile promotes it and demotes the rest to a strip" -- the
  // focused camera is shown once, large, not duplicated in the strip.
  const stripCameras = filtered.filter((c) => c.camera_id !== focusedId);

  const handleVisibilityChange = useCallback((cameraId, visible) => {
    setVisibleIds((prev) => {
      const already = prev.has(cameraId);
      if (visible === already) return prev;
      const next = new Set(prev);
      if (visible) next.add(cameraId);
      else next.delete(cameraId);
      return next;
    });
  }, []);

  // Shared cap between the focused player and the strip: the focused camera
  // always gets a slot; remaining slots go to currently-visible strip tiles,
  // in list order -- a reasonable approximation of "nearest to the focused
  // tile" without exact DOM-proximity math, unmounting (not pausing) once a
  // tile scrolls out of view or the cap is otherwise exhausted.
  const activeIds = useMemo(() => {
    const ids = new Set();
    let budget = CONCURRENCY_CAP;
    if (focusedId) {
      ids.add(focusedId);
      budget -= 1;
    }
    for (const c of stripCameras) {
      if (budget <= 0) break;
      if (!c.hls_url || !visibleIds.has(c.camera_id)) continue;
      ids.add(c.camera_id);
      budget -= 1;
    }
    return ids;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stripCameras, focusedId, visibleIds]);

  const streamable = filtered.filter((c) => c.hls_url);
  const streamingCount = streamable.filter((c) => activeIds.has(c.camera_id)).length;

  useEffect(() => {
    if (!focusedCamera) {
      setRecentSightings([]);
      return undefined;
    }
    let cancelled = false;
    api(`/sightings?camera_id=${focusedCamera.camera_id}&limit=10`)
      .then((data) => {
        if (!cancelled) setRecentSightings(data);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [focusedCamera?.camera_id]);

  return (
    <>
      <div className="toolbar">
        <select value={dept} onChange={(e) => setDept(e.target.value)}>
          <option value="">All departments</option>
          {DEPARTMENTS.map((d) => (
            <option key={d}>{d}</option>
          ))}
        </select>
        <select value={anpr} onChange={(e) => setAnpr(e.target.value)}>
          <option value="">Any ANPR status</option>
          <option value="true">ANPR viable</option>
          <option value="false">Not ANPR viable</option>
        </select>
        <select value={analyticsFilter} onChange={(e) => setAnalyticsFilter(e.target.value)}>
          <option value="">Any analytics status</option>
          <option value="true">Continuous monitoring on</option>
        </select>
        <div className="spacer" />
        <span className="hint">
          {streamingCount} of {streamable.length} streaming
        </span>
      </div>

      <div className="live-layout">
        <div className="live-main">
          {focusedCamera && (
            <div className="live-focused">
              <FocusedPlayer camera={focusedCamera} />
            </div>
          )}
          <div className={focusedCamera ? "live-strip" : "live-grid"}>
            {stripCameras.map((c) => (
              <CameraTile
                key={c.camera_id}
                camera={c}
                active={activeIds.has(c.camera_id)}
                onFocus={setFocusedId}
                onVisibilityChange={handleVisibilityChange}
              />
            ))}
          </div>
        </div>

        {focusedCamera && (
          <div className="live-panel">
            <h3>{focusedCamera.name}</h3>
            <p className="hint">{focusedCamera.location_text}</p>
            <p>
              {focusedCamera.department ?? "—"} <MetadataBadge camera={focusedCamera} />
              <br />
              {focusedCamera.camera_type ?? "unknown type"} · {focusedCamera.transport_ok ?? "no transport"}
            </p>
            <AnalyticsToggle camera={focusedCamera} onCameraUpdated={refresh} />
            <h4>Recent sightings</h4>
            {recentSightings.length === 0 ? (
              <p className="hint">None yet.</p>
            ) : (
              <ul className="recent-sightings">
                {recentSightings.map((s) => (
                  <li key={s.id}>
                    <Link to={`/journey/${s.plate}`}>{s.plate}</Link> — {new Date(s.seen_at).toLocaleTimeString()}
                  </li>
                ))}
              </ul>
            )}
            <button className="secondary" onClick={() => setFocusedId(null)}>
              Back to grid
            </button>
          </div>
        )}
      </div>
    </>
  );
}
