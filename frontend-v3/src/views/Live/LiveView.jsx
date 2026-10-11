import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";

import { api } from "../../api.js";
import { MetadataBadge } from "../../components/Badge.jsx";
import ExportButtons from "../../components/ExportButtons.jsx";
import Modal from "../../components/Modal.jsx";
import { useCameras } from "../../context/CamerasContext.jsx";
import { useDepartments } from "../../context/DepartmentsContext.jsx";
import { usePageTitle } from "../../hooks/usePageTitle.js";
import { useGsapReveal } from "../../hooks/useGsapReveal.js";
import { usePolling } from "../../hooks/usePolling.js";
import AnalyticsToggle from "./AnalyticsToggle.jsx";
import CameraTile from "./CameraTile.jsx";
import DetectorView from "./DetectorView.jsx";
import FocusedPlayer from "./FocusedPlayer.jsx";

// GOV-ING-012: every connected player is a separate stream copy on the
// gateway. Keep the operator choice bounded; this is a preview budget, not
// the separate, GPU-bound analytics-worker limit.
const STREAM_LIMITS = [1, 3, 6, 9, 12];
const DEFAULT_STREAM_LIMIT = 3;
// "-v2": the old key was written on every visit, so every browser that had
// opened this page held the old default of 9 as if an operator had chosen it.
const STREAM_LIMIT_STORAGE_KEY = "sentinel-live-stream-limit-v2";

// The cameras an operator chose to show on the wall, as a JSON array of
// camera ids. Absent means "show all".
const WALL_SELECTION_STORAGE_KEY = "sentinel-live-wall-cameras";

function initialStreamLimit() {
  const stored = Number(window.localStorage.getItem(STREAM_LIMIT_STORAGE_KEY));
  return STREAM_LIMITS.includes(stored) ? stored : DEFAULT_STREAM_LIMIT;
}

function storedWallSelection() {
  try {
    const stored = JSON.parse(window.localStorage.getItem(WALL_SELECTION_STORAGE_KEY));
    return Array.isArray(stored) ? stored.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export default function LiveView() {
  usePageTitle("Live");
  const { cameras, loading: camerasLoading, refresh } = useCameras();
  const { names: departments } = useDepartments();
  const [dept, setDept] = useState("");
  const [anpr, setAnpr] = useState("");
  const [analyticsFilter, setAnalyticsFilter] = useState("");
  // Focus is a route, not component state (same as client/): /live/<id> can be
  // shared and reloaded, and the browser's Back button leaves the camera
  // rather than the console.
  const { cameraId: focusedId = null } = useParams();
  const navigate = useNavigate();
  const changeFocus = useCallback(
    (nextId) => navigate(nextId ? `/live/${encodeURIComponent(nextId)}` : "/live"),
    [navigate],
  );
  const [pickedIds, setPickedIds] = useState(storedWallSelection);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [visibleIds, setVisibleIds] = useState(() => new Set());
  const [recentSightings, setRecentSightings] = useState([]);
  const [detectorMode, setDetectorMode] = useState("vehicle");
  const [detectorRestartKey, setDetectorRestartKey] = useState(0);
  const [streamLimit, setStreamLimit] = useState(initialStreamLimit);
  const [demoModeOn, setDemoModeOn] = useState(false);
  const [demoCameraIds, setDemoCameraIds] = useState(() => new Set());
  const [governmentModeOn, setGovernmentModeOn] = useState(false);
  const [governmentCameraIds, setGovernmentCameraIds] = useState(() => new Set());

  usePolling(async () => {
    try {
      const [demoStatus, governmentStatus] = await Promise.all([
        api("/admin/demo-mode"),
        api("/admin/government-mode"),
      ]);
      setDemoCameraIds(new Set(demoStatus?.camera_ids ?? []));
      setDemoModeOn(!!demoStatus.enabled);
      setGovernmentModeOn(!!governmentStatus.enabled);
      setGovernmentCameraIds(new Set(governmentStatus.camera_ids ?? []));
    } catch {
      // mode status is a nice-to-have here; a failed poll just leaves the grid as-is
    }
  }, 15000);

  // Alt+Shift+D/G (useModeShortcuts) announce the toggle: apply it now and
  // reload the camera list so the demo rows appear without waiting for the poll.
  useEffect(() => {
    function onDemoMode(event) {
      setDemoModeOn(!!event.detail?.enabled);
      setDemoCameraIds(new Set(event.detail?.camera_ids ?? []));
      refresh();
    }
    function onGovernmentMode(event) {
      setGovernmentModeOn(!!event.detail?.enabled);
      setGovernmentCameraIds(new Set(event.detail?.camera_ids ?? []));
      refresh();
    }
    window.addEventListener("sentinel:demo-mode", onDemoMode);
    window.addEventListener("sentinel:government-mode", onGovernmentMode);
    return () => {
      window.removeEventListener("sentinel:demo-mode", onDemoMode);
      window.removeEventListener("sentinel:government-mode", onGovernmentMode);
    };
  }, [refresh]);

  // Only the ids demo mode created; an older backend sends none, so fall back
  // to the manual- prefix (which also catches operator-added cameras).
  const isDemoCamera = useCallback(
    (c) => (demoCameraIds.size > 0 ? demoCameraIds.has(c.camera_id) : c.camera_id.startsWith("manual-")),
    [demoCameraIds],
  );

  // The picked ids that still exist for this user. An id that left the
  // registry (or the user's grants) is ignored here and dropped from storage
  // below; if none are left the wall goes back to showing every camera.
  const wallSelection = useMemo(() => {
    const picked = new Set(pickedIds);
    return new Set(cameras.filter((c) => picked.has(c.camera_id)).map((c) => c.camera_id));
  }, [cameras, pickedIds]);

  useEffect(() => {
    // Not before the list has arrived: an empty or failed fetch would
    // otherwise read as "every picked camera is gone" and wipe the choice.
    if (camerasLoading || cameras.length === 0) return;
    if (wallSelection.size > 0) {
      window.localStorage.setItem(WALL_SELECTION_STORAGE_KEY, JSON.stringify([...wallSelection]));
    } else {
      window.localStorage.removeItem(WALL_SELECTION_STORAGE_KEY);
    }
  }, [wallSelection, camerasLoading, cameras.length]);

  // Only filters what the wall lists. Which of those tiles play is still the
  // Preview limit and viewport gating below, and the focused camera is looked
  // up in `cameras`, so a camera opened by URL shows whether picked or not.
  const filtered = useMemo(() => {
    const result = cameras.filter((c) => {
      if (wallSelection.size > 0 && !wallSelection.has(c.camera_id)) return false;
      if (dept && c.department !== dept) return false;
      if (anpr === "true" && c.anpr_viable !== true) return false;
      if (anpr === "false" && c.anpr_viable !== false) return false;
      if (analyticsFilter === "true" && !(c.analytics_enabled || c.analytics_finetuned_enabled)) return false;
      // Government mode: only real catalogue-
      // provided cameras (see government_mode.py), so a manual/demo one
      // is hidden here instead.
      if (governmentModeOn && c.camera_id.startsWith("manual-")) return false;
      return true;
    });
    // Control-room wall effect: while government mode is on, the handful of
    // cameras it actually pointed at a working relay (see
    // GovernmentModeStatus.camera_ids) sort first, so the grid opens on a
    // wall of live feeds instead of interleaving them among the rest of the
    // (currently-unreachable) catalogue in registry order.
    if (governmentModeOn && governmentCameraIds.size > 0) {
      return [...result].sort((a, b) => {
        const aLive = governmentCameraIds.has(a.camera_id) ? 0 : 1;
        const bLive = governmentCameraIds.has(b.camera_id) ? 0 : 1;
        return aLive - bLive;
      });
    }
    // Demo mode only adds its cameras to the wall; none are hidden. They sort
    // first (stable) so they fall inside the preview stream limit.
    if (demoModeOn) {
      return [...result].sort((a, b) => (isDemoCamera(a) ? 0 : 1) - (isDemoCamera(b) ? 0 : 1));
    }
    return result;
  }, [cameras, wallSelection, dept, anpr, analyticsFilter, isDemoCamera, demoModeOn, governmentModeOn, governmentCameraIds]);

  const focusedCamera = cameras.find((c) => c.camera_id === focusedId) ?? null;

  // /live/<id> for a camera that does not exist, or that this user's grants
  // hide (GET /api/cameras never returns it), is just the wall.
  useEffect(() => {
    if (focusedId && !focusedCamera && !camerasLoading) navigate("/live", { replace: true });
  }, [focusedId, focusedCamera, camerasLoading, navigate]);
  const focusedHasStream = Boolean(
    focusedCamera?.webrtc_preview_available || focusedCamera?.stream_available
  );
  // "Selecting a tile promotes it and demotes the rest to a strip" -- the
  // focused camera is shown once, large, not duplicated in the strip.
  const stripCameras = filtered.filter((c) => c.camera_id !== focusedId);

  // Several cameras may run ANPR at once now (up to
  // max_concurrent_vehicle_finetuned_workers -- demo default 3, production-safe
  // default 1; see backend/app/config.py), so changing focus is purely a
  // viewing choice (plain navigation) and must not touch
  // analytics_enabled on the camera being left. The toggle control still only lives on the focused
  // camera's side panel (see AnalyticsToggle below) -- an operator builds
  // up the enabled set by focusing each camera in turn and switching it
  // on, and turns one off the same way, rather than every tile carrying
  // its own control.

  // Starting ANPR must put the newly-started vehicle detector in view. If
  // the operator previously inspected person/suspicious output, leaving that
  // mode selected made the ANPR panel look blank until they clicked Vehicle
  // themselves. The key also discards any stale "no output" state from the
  // previous attempt and immediately reconnects the detector view.
  const showVehicleDetector = useCallback(() => {
    setDetectorMode("vehicle");
    setDetectorRestartKey((key) => key + 1);
  }, []);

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

  // One bulk poll drives both the toolbar's "N of M running" summary and
  // each tile's status dot -- polling GET /analytics/status/:camera_id per
  // visible tile instead would mean one request per camera every 5s.
  const [analyticsStatus, setAnalyticsStatus] = useState([]);
  const [vehicleCapacity, setVehicleCapacity] = useState(null);

  useEffect(() => {
    let cancelled = false;
    api("/analytics/capacity")
      .then((c) => {
        if (!cancelled) setVehicleCapacity(c.vehicle_finetuned);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  usePolling(async () => {
    try {
      setAnalyticsStatus(await api("/analytics/status"));
    } catch {
      // a failed poll just tries again next tick
    }
  }, 5000);

  const vehicleStatusByCameraId = useMemo(() => {
    const map = new Map();
    for (const entry of analyticsStatus) {
      // Either vehicle mode; the reply lists running, then queued, then exited.
      if (entry.mode.startsWith("vehicle") && !map.has(entry.camera_id)) map.set(entry.camera_id, entry);
    }
    return map;
  }, [analyticsStatus]);
  // The ANPR switch starts "vehicle_finetuned", so the summary counts that
  // mode against its own cap. A "vehicle" (Baseline) worker has a separate cap.
  const vehicleRunningCount = analyticsStatus.filter((e) => e.mode === "vehicle_finetuned" && e.state === "running").length;
  const vehicleQueuedCount = analyticsStatus.filter((e) => e.mode === "vehicle_finetuned" && e.state === "queued").length;

  // Which tiles hold a player is sticky, not recomputed from scratch each
  // time: a tile that is already playing keeps its slot for as long as it
  // stays visible, and only loses it when the cap forces an eviction. An
  // earlier version rebuilt the set purely from current visibility, so
  // scrolling away and back tore the player down and re-attached hls.js --
  // several seconds of black re-buffering on a feed that had been fine.
  useEffect(() => {
    setActiveIds((prev) => {
      const next = new Set();
      // A focused WHEP or HLS player consumes one preview slot; a camera with
      // no preview source must not consume the budget just because it is focused.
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

  const streamable = filtered.filter((c) => c.stream_available || c.webrtc_preview_available);
  const streamingCount = streamable.filter((c) => activeIds.has(c.camera_id)).length;
  const atCap = streamingCount >= streamLimit;

  const gridRef = useGsapReveal(
    ".camera-tile",
    { stagger: 0.035, duration: 0.45, y: 24, scale: true },
    [filtered.length, focusedId]
  );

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
          <select
            value={streamLimit}
            onChange={(e) => {
              // Stored only when an operator picks it, so a later change of
              // the default reaches everyone who never chose.
              setStreamLimit(Number(e.target.value));
              window.localStorage.setItem(STREAM_LIMIT_STORAGE_KEY, e.target.value);
            }}
          >
            {STREAM_LIMITS.map((limit) => (
              <option key={limit} value={limit}>{limit}</option>
            ))}
          </select>
        </label>
        <button type="button" className="secondary" onClick={() => setPickerOpen(true)}>
          {wallSelection.size > 0 ? `Cameras: ${wallSelection.size} of ${cameras.length}` : "Cameras: all"}
        </button>
        {wallSelection.size > 0 && (
          <button type="button" className="link-btn" onClick={() => setPickedIds([])}>
            Show all
          </button>
        )}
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
        {/* The actual configured cap (demo vs production; see
            backend/app/config.py's max_concurrent_vehicle_finetuned_workers), never
            assumed -- vehicleCapacity comes from GET /analytics/capacity,
            not a hardcoded "1". */}
        {vehicleCapacity != null && (
          <span
            className="hint"
            title="How many cameras are running ANPR right now against the configured concurrency cap. A queued camera is enabled and waiting for a free worker slot, not broken."
          >
            {" "}· ANPR {vehicleRunningCount} of {vehicleCapacity} running
            {vehicleQueuedCount > 0 && <strong> · {vehicleQueuedCount} queued</strong>}
          </span>
        )}
      </div>

      <div className="live-layout">
        <div className="live-main">
          {focusedCamera && (
            <div className="live-focused">
              <FocusedPlayer camera={focusedCamera} />
            </div>
          )}
          {!focusedCamera && filtered.length === 0 && wallSelection.size > 0 && (
            <p className="hint">None of the selected cameras match these filters. Change a filter or choose Show all.</p>
          )}
          <div ref={gridRef} className={focusedCamera ? "live-strip" : "live-grid"}>
            {stripCameras.map((c) => (
              <CameraTile
                key={c.camera_id}
                camera={c}
                active={activeIds.has(c.camera_id)}
                paused={!!focusedId && focusedHasStream && streamLimit === 1}
                analyticsState={vehicleStatusByCameraId.get(c.camera_id)?.state}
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
            <div className="toolbar">
              <ExportButtons
                label="Export sightings"
                path={`/cameras/${encodeURIComponent(focusedCamera.camera_id)}/sightings/export`}
                fallbackName={`sightings-${focusedCamera.camera_id}`}
              />
            </div>
            <AnalyticsToggle
              camera={focusedCamera}
              onCameraUpdated={refresh}
              onAnprEnabled={showVehicleDetector}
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
              {["vehicle", "person", "suspicious"].map((m) => (
                <button
                  key={m}
                  className={detectorMode === m ? "link-btn active" : "link-btn"}
                  onClick={() => setDetectorMode(m)}
                >
                  {m}
                </button>
              ))}
            </div>
            <DetectorView
              cameraId={focusedCamera.camera_id}
              // The vehicle tab follows the camera's vehicle mode: the ANPR
              // switch's "vehicle_finetuned", or "vehicle" for a camera that
              // holds analytics_enabled (Baseline). Each publishes its own files.
              mode={detectorMode === "vehicle" && !focusedCamera.analytics_enabled ? "vehicle_finetuned" : detectorMode}
              restartKey={detectorRestartKey}
            />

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

      <Modal open={pickerOpen} onClose={() => setPickerOpen(false)}>
        <h2>Cameras on the wall</h2>
        <p className="hint">
          Tick the cameras to show. With none ticked the wall shows every camera. This does not change the Preview
          limit.
        </p>
        <div role="group" aria-label="Cameras on the wall">
          {cameras.map((c) => (
            <label key={c.camera_id}>
              <input
                type="checkbox"
                checked={wallSelection.has(c.camera_id)}
                onChange={(e) =>
                  setPickedIds(
                    e.target.checked
                      ? [...wallSelection, c.camera_id]
                      : [...wallSelection].filter((id) => id !== c.camera_id),
                  )
                }
              />{" "}
              {c.name}
            </label>
          ))}
        </div>
        <div className="actions">
          <button type="button" className="primary" onClick={() => setPickerOpen(false)}>
            Done
          </button>
        </div>
      </Modal>
    </>
  );
}
