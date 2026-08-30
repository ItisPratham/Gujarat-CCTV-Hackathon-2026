import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { api } from "../../api.js";
import { MetadataBadge } from "../../components/Badge.jsx";
import { useCameras } from "../../context/CamerasContext.jsx";
import { DEPARTMENTS } from "../Registry/constants.js";
import AnalyticsToggle from "./AnalyticsToggle.jsx";
import CameraTile from "./CameraTile.jsx";
import DetectorView from "./DetectorView.jsx";
import FocusedPlayer from "./FocusedPlayer.jsx";

// GOV-ING-012: every connected client is a separate stream copy on the
// gateway. Raising this to cover all ~30 cameras (confirmed unrelated to
// the separate, GPU-bound ANPR cap) saturated bandwidth badly in practice,
// so it's back to 9 for now. The real fix is the 3-column grid + tighter
// viewport lazy-loading below: with those, few tiles are ever "visible"
// at once regardless of camera count, so this cap should rarely bind.
// Revisit raising it once there's a bandwidth-aware throttle (see
// useHlsPlayer.js) rather than a flat number.
const CONCURRENCY_CAP = 9;

// Strip tiles keep streaming while a camera is focused: the focused player
// takes one slot and the strip shares the rest. An earlier revision dropped
// this to zero to free the browser's ~6-connections-per-origin budget, which
// did make the detector view fast but blanked the whole grid to do it --
// far too blunt, and not something an operator asked for. The connection
// contention is real and is solved properly at the transport layer instead
// (one streamed connection for the detector view, not N polled ones).
const FOCUSED_STRIP_CAP = CONCURRENCY_CAP - 1;

export default function LiveView() {
  const { cameras, refresh } = useCameras();
  const [dept, setDept] = useState("");
  const [anpr, setAnpr] = useState("");
  const [analyticsFilter, setAnalyticsFilter] = useState("");
  const [focusedId, setFocusedId] = useState(null);
  const [visibleIds, setVisibleIds] = useState(() => new Set());
  const [recentSightings, setRecentSightings] = useState([]);
  const [detectorMode, setDetectorMode] = useState("vehicle");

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
      if (leaving && leaving.analytics_enabled && leaving.camera_id !== nextId) {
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
    [cameras, focusedId, refresh]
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

  // Which tiles hold a player is sticky, not recomputed from scratch each
  // time: a tile that is already playing keeps its slot for as long as it
  // stays visible, and only loses it when the cap forces an eviction. An
  // earlier version rebuilt the set purely from current visibility, so
  // scrolling away and back tore the player down and re-attached hls.js --
  // several seconds of black re-buffering on a feed that had been fine.
  useEffect(() => {
    setActiveIds((prev) => {
      const next = new Set();
      // Focused: the focused player is the only stream we keep (see
      // FOCUSED_STRIP_CAP). Unfocused: the grid shares the full budget.
      let budget = CONCURRENCY_CAP;
      if (focusedId) {
        next.add(focusedId);
        budget = FOCUSED_STRIP_CAP;
      }

      const streamableVisible = (id) => {
        const cam = stripCameras.find((c) => c.camera_id === id);
        return cam && cam.hls_url && visibleIds.has(id);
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
        if (!c.hls_url || !visibleIds.has(c.camera_id)) continue;
        next.add(c.camera_id);
        budget -= 1;
      }

      if (prev.size === next.size && [...next].every((id) => prev.has(id))) return prev;
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleIds, focusedId, stripIdsKey]);

  const streamable = filtered.filter((c) => c.hls_url);
  const streamingCount = streamable.filter((c) => activeIds.has(c.camera_id)).length;
  const atCap = streamingCount >= CONCURRENCY_CAP;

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
        {/* Says what this number actually is. As "N of M streaming" it read
            like a health metric -- as though only N cameras worked -- when
            it is really this console's own concurrency cap. All M are
            available; we just refuse to hold more than CONCURRENCY_CAP
            gateway connections open at once (GOV-ING-012). */}
        <span
          className="hint"
          title={
            `${streamable.length} camera(s) here have a stream. This console plays at most ` +
            `${CONCURRENCY_CAP} at once, because each open player is a separate stream copy ` +
            `on the gateway. Scroll or click a camera to choose which ones play.`
          }
        >
          playing {streamingCount} of {streamable.length} available
          {atCap && <strong> · at {CONCURRENCY_CAP}-stream limit</strong>}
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
                paused={!!focusedId && FOCUSED_STRIP_CAP === 0}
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
            <button className="secondary" onClick={() => changeFocus(null)}>
              Back to grid
            </button>
          </div>
        )}
      </div>
    </>
  );
}
