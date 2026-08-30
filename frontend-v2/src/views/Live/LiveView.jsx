import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";

import { api } from "../../api.js";
import { MetadataBadge } from "../../components/Badge.jsx";
import { canAccessDepartment, useAuth } from "../../context/AuthContext.jsx";
import { useCameras } from "../../context/CamerasContext.jsx";
import { useDepartments } from "../../context/DepartmentsContext.jsx";
import { usePageTitle } from "../../hooks/usePageTitle.js";
import AnalyticsToggle from "./AnalyticsToggle.jsx";
import CameraTile from "./CameraTile.jsx";
import DetectorView from "./DetectorView.jsx";
import FocusedPlayer from "./FocusedPlayer.jsx";

// GOV-ING-012: every connected player is a separate stream copy on the
// gateway. Keep the operator choice bounded; this is a preview budget, not
// the separate, GPU-bound analytics-worker limit.
const STREAM_LIMITS = [1, 3, 6, 9];
const DEFAULT_STREAM_LIMIT = 9;
const STREAM_LIMIT_STORAGE_KEY = "sentinel-live-stream-limit";

function initialStreamLimit() {
  const stored = Number(window.localStorage.getItem(STREAM_LIMIT_STORAGE_KEY));
  return STREAM_LIMITS.includes(stored) ? stored : DEFAULT_STREAM_LIMIT;
}

export default function LiveView() {
  usePageTitle("Live");
  const { cameras, refresh } = useCameras();
  const { user } = useAuth();
  const { names: departments } = useDepartments();
  const [dept, setDept] = useState("");
  const [anpr, setAnpr] = useState("");
  const [analyticsFilter, setAnalyticsFilter] = useState("");
  const [focusedId, setFocusedId] = useState(null);
  const [visibleIds, setVisibleIds] = useState(() => new Set());
  const [recentSightings, setRecentSightings] = useState([]);
  const [detectorMode, setDetectorMode] = useState("vehicle");
  const [streamLimit, setStreamLimit] = useState(initialStreamLimit);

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
  const focusedHasStream = Boolean(focusedCamera?.stream_available);
  // "Selecting a tile promotes it and demotes the rest to a strip" -- the
  // focused camera is shown once, large, not duplicated in the strip.
  const stripCameras = filtered.filter((c) => c.camera_id !== focusedId);

  // ANPR runs on exactly one camera system-wide (this demo's GPU can only
  // hold real-time accuracy for one worker at a time -- see
  // backend/app/config.py's max_concurrent_vehicle_workers). Tying it to
  // focus means "watching a camera closely" and "running ANPR on it" are
  // the same operator gesture: leaving focus turns ANPR off so it never
  // keeps running unattended, and focusing elsewhere is a clean handoff
  // rather than requiring a manual off-then-on.
  const changeFocus = useCallback(
    (nextId) => {
      const leaving = cameras.find((c) => c.camera_id === focusedId);
      if (
        leaving && leaving.analytics_enabled && leaving.camera_id !== nextId
        && canAccessDepartment(user, leaving.department, "operator")
      ) {
        api(`/cameras/${leaving.camera_id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ analytics_enabled: false }),
        })
          .then(refresh)
          .catch(() => {});
      }
      setFocusedId(nextId);
    },
    [cameras, focusedId, refresh, user]
  );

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

  const [activeIds, setActiveIds] = useState(() => new Set());
  const stripIdsKey = stripCameras.map((c) => c.camera_id).join(",");

  useEffect(() => {
    window.localStorage.setItem(STREAM_LIMIT_STORAGE_KEY, String(streamLimit));
  }, [streamLimit]);

  // Which tiles hold a player is sticky, not recomputed from scratch each
  // time: a tile that is already playing keeps its slot for as long as it
  // stays visible, and only loses it when the cap forces an eviction. An
  // earlier version rebuilt the set purely from current visibility, so
  // scrolling away and back tore the player down and re-attached hls.js --
  // several seconds of black re-buffering on a feed that had been fine.
  useEffect(() => {
    setActiveIds((prev) => {
      const next = new Set();
      // A focused HLS player consumes one preview slot; a camera with no
      // stream must not consume the budget just because it is focused.
      let budget = streamLimit;
      if (focusedId && focusedHasStream) {
        next.add(focusedId);
        budget -= 1;
      }

      const streamableVisible = (id) => {
        const cam = stripCameras.find((c) => c.camera_id === id);
        return cam && cam.stream_available && visibleIds.has(id);
      };

      // 1. Incumbents that are still visible keep their slots.
      for (const id of prev) {
        if (budget <= 0) break;
        if (id === focusedId || next.has(id)) continue;
        if (!streamableVisible(id)) continue;
        next.add(id);
        budget -= 1;
      }

      // 2. Fill anything left over with newly-visible tiles, in list order.
      for (const c of stripCameras) {
        if (budget <= 0) break;
        if (next.has(c.camera_id)) continue;
        if (!c.stream_available || !visibleIds.has(c.camera_id)) continue;
        next.add(c.camera_id);
        budget -= 1;
      }

      if (prev.size === next.size && [...next].every((id) => prev.has(id))) return prev;
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleIds, focusedId, focusedHasStream, streamLimit, stripIdsKey]);

  const streamable = filtered.filter((c) => c.stream_available);
  const streamingCount = streamable.filter((c) => activeIds.has(c.camera_id)).length;
  const atCap = streamingCount >= streamLimit;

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
          {departments.map((d) => (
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
        <label className="stream-limit-control" title="Maximum browser live-preview connections. Lower this if the sandbox gateway becomes unstable.">
          Preview limit
          <select value={streamLimit} onChange={(e) => setStreamLimit(Number(e.target.value))}>
            {STREAM_LIMITS.map((limit) => (
              <option key={limit} value={limit}>{limit}</option>
            ))}
          </select>
        </label>
        <div className="spacer" />
        {/* Says what this number actually is. As "N of M streaming" it read
            like a health metric -- as though only N cameras worked -- when
            it is really this console's own concurrency cap. All M are
            available; we just refuse to hold more than the selected limit
            gateway connections open at once (GOV-ING-012). */}
        <span
          className="hint"
          title={
            `${streamable.length} camera(s) here have a stream. This console plays at most ` +
            `${streamLimit} at once, because each open player is a separate stream copy ` +
            `on the gateway. Lower the Preview limit if the gateway becomes unstable.`
          }
        >
          playing {streamingCount} of {streamable.length} available
          {atCap && <strong> · at {streamLimit}-stream limit</strong>}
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
                paused={!!focusedId && focusedHasStream && streamLimit === 1}
                onFocus={changeFocus}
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
            <AnalyticsToggle
              camera={focusedCamera}
              onCameraUpdated={refresh}
              otherEnabledCameraId={
                cameras.find((c) => c.analytics_enabled && c.camera_id !== focusedCamera.camera_id)
                  ?.camera_id ?? null
              }
            />

            <h4>
              Detector view
              <span
                className="hint detector-mode-note"
                title="The worker holds its own connection to this stream, so these frames are seconds apart from the live player above. Shown as a separate detector view rather than an overlay for that reason."
              >
                {" "}(worker's own frames)
              </span>
            </h4>
            <div className="detector-mode-switch">
              {["vehicle", "person"].map((m) => (
                <button
                  key={m}
                  className={detectorMode === m ? "link-btn active" : "link-btn"}
                  onClick={() => setDetectorMode(m)}
                >
                  {m}
                </button>
              ))}
            </div>
            <DetectorView cameraId={focusedCamera.camera_id} mode={detectorMode} />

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
            <button className="secondary live-back" onClick={() => changeFocus(null)}>
              Back to grid
            </button>
          </div>
        )}
      </div>
    </>
  );
}
