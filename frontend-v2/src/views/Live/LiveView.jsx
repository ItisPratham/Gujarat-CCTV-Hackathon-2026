import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, MapPin, SearchX, TriangleAlert } from "lucide-react";

import { api } from "../../api.js";
import { MetadataBadge } from "../../components/Badge.jsx";
import Button from "../../components/Button.jsx";
import EmptyState from "../../components/EmptyState.jsx";
import LoadSequence, { cameraLoadSteps } from "../../components/LoadSequence.jsx";
import PageHead from "../../components/PageHead.jsx";
import { useCameras } from "../../context/CamerasContext.jsx";
import { useEnter } from "../../motion/useReveal.js";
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

const DETECTOR_MODES = ["vehicle", "person"];

/**
 * Renders the concurrency cap as a budget being spent rather than as a
 * count of working cameras.
 *
 * As plain text ("N of M streaming") the number read like a health metric,
 * as though only N cameras worked. All M are available; this console simply
 * refuses to hold more than CONCURRENCY_CAP gateway connections open at
 * once. Segments make the ceiling visible, so "full" is something you can
 * see rather than something you have to infer from two numbers.
 */
function StreamMeter({ playing, available, cap }) {
  const atCap = playing >= cap;
  return (
    <span
      className="stream-meter"
      data-at-cap={atCap || undefined}
      title={
        `${available} camera(s) in this filter have a stream. This console plays at most ` +
        `${cap} at once, because each open player is a separate stream copy on the ` +
        `gateway. Scroll, or focus a camera, to choose which ones play.`
      }
    >
      <span className="stream-meter-bar" aria-hidden="true">
        {Array.from({ length: cap }, (_, i) => (
          <span key={i} className="stream-meter-seg" data-on={i < playing || undefined} />
        ))}
      </span>
      <span>
        <strong>{playing}</strong> of {available} streaming
        {atCap && <> · at limit</>}
      </span>
    </span>
  );
}

export default function LiveView() {
  const { cameras, loaded, error, refresh } = useCameras();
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusedCamera?.camera_id]);

  // The wall staggers in once, when the registry first lands. Keyed on
  // `loaded` rather than on the filtered list so re-filtering re-flows the
  // grid instantly -- an operator narrowing a filter is looking for
  // something, and making them watch thirty tiles fade in again would put
  // an animation between them and it.
  const gridScope = useEnter(".camera-tile", loaded);

  const filtersActive = Boolean(dept || anpr || analyticsFilter);

  return (
    <>
      <PageHead
        title="Live"
        subtitle="Camera wall for the registered network. Focus a camera to enlarge it, run analytics on it, and watch what the detector sees."
      />

      <div className="toolbar">
        <select
          className="select"
          value={dept}
          onChange={(e) => setDept(e.target.value)}
          aria-label="Filter by department"
        >
          <option value="">All departments</option>
          {DEPARTMENTS.map((d) => (
            <option key={d}>{d}</option>
          ))}
        </select>
        <select
          className="select"
          value={anpr}
          onChange={(e) => setAnpr(e.target.value)}
          aria-label="Filter by ANPR status"
        >
          <option value="">Any ANPR status</option>
          <option value="true">ANPR viable</option>
          <option value="false">Not ANPR viable</option>
        </select>
        <select
          className="select"
          value={analyticsFilter}
          onChange={(e) => setAnalyticsFilter(e.target.value)}
          aria-label="Filter by analytics status"
        >
          <option value="">Any analytics status</option>
          <option value="true">Continuous monitoring on</option>
        </select>
        <div className="spacer" />
        <StreamMeter
          playing={streamingCount}
          available={streamable.length}
          cap={CONCURRENCY_CAP}
        />
      </div>

      {/* The load sequence names the actual phases of bringing the wall up,
          so a slow start reports which step it is on rather than spinning.
          It is replaced -- not overlaid -- so nothing animates underneath
          a placeholder. */}
      {!loaded && !error && (
        <LoadSequence
          steps={cameraLoadSteps({
            registryDone: false,
            cameraCount: 0,
            streamCount: 0,
          })}
          note="Streams are negotiated per tile as they scroll into view, so the wall fills in progressively."
        />
      )}

      {error && (
        <EmptyState
          icon={TriangleAlert}
          title="Could not read the camera registry"
          action={<Button variant="primary" onClick={refresh}>Retry</Button>}
        >
          {error}. The console needs the backend at /api to be reachable before it can show
          anything on this view.
        </EmptyState>
      )}

      {loaded && filtered.length === 0 && (
        <EmptyState
          icon={SearchX}
          title={filtersActive ? "No cameras match these filters" : "No cameras registered"}
          action={
            filtersActive ? (
              <Button
                onClick={() => {
                  setDept("");
                  setAnpr("");
                  setAnalyticsFilter("");
                }}
              >
                Clear filters
              </Button>
            ) : null
          }
        >
          {filtersActive
            ? "Every registered camera was excluded by the current filter combination."
            : "Run a catalogue sync from the Registry view to populate the network."}
        </EmptyState>
      )}

      {loaded && filtered.length > 0 && (
        <div className="live-layout" data-focused={Boolean(focusedCamera)}>
          <div className="live-main" ref={gridScope}>
            {focusedCamera && (
              <div className="focused-shell">
                <div className="focused-head">
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={ArrowLeft}
                    onClick={() => changeFocus(null)}
                  >
                    Back to wall
                  </Button>
                  <div className="focused-head-text">
                    <h2>{focusedCamera.name}</h2>
                  </div>
                </div>
                <FocusedPlayer camera={focusedCamera} />
              </div>
            )}

            <div className="camera-grid" data-mode={focusedCamera ? "strip" : "wall"}>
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
            <aside className="live-rail" aria-label={`Details for ${focusedCamera.name}`}>
              <div className="rail-ident">
                <h3>{focusedCamera.name}</h3>
                {focusedCamera.location_text && (
                  <span className="rail-meta-item">
                    <MapPin size={13} strokeWidth={2} aria-hidden="true" />
                    {focusedCamera.location_text}
                  </span>
                )}
                <div className="rail-meta">
                  <span className="badge badge-muted">{focusedCamera.department ?? "no department"}</span>
                  <MetadataBadge camera={focusedCamera} />
                  <span className="badge badge-muted">{focusedCamera.camera_type ?? "unknown type"}</span>
                  <span className="badge badge-muted">
                    {focusedCamera.transport_ok ?? "no transport"}
                  </span>
                </div>
              </div>

              <AnalyticsToggle
                camera={focusedCamera}
                onCameraUpdated={refresh}
                otherEnabledCameraId={
                  cameras.find((c) => c.analytics_enabled && c.camera_id !== focusedCamera.camera_id)
                    ?.camera_id ?? null
                }
              />

              <div>
                <div className="detector-head">
                  <p className="section-title" style={{ margin: 0 }}>
                    Detector view
                  </p>
                  <div
                    className="segmented"
                    role="group"
                    aria-label="Detector mode"
                  >
                    {DETECTOR_MODES.map((m) => (
                      <button
                        key={m}
                        type="button"
                        className="segmented-option"
                        aria-pressed={detectorMode === m}
                        onClick={() => setDetectorMode(m)}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                </div>
                <p
                  className="hint"
                  style={{ marginBottom: "var(--sp-3)" }}
                  title="The worker holds its own connection to this stream, so these frames are seconds apart from the live player above. Shown as a separate detector view rather than an overlay for that reason."
                >
                  The worker&rsquo;s own frames — seconds apart from the player above, by
                  construction.
                </p>
                <DetectorView cameraId={focusedCamera.camera_id} mode={detectorMode} />
              </div>

              <div>
                <p className="section-title">Recent sightings</p>
                {recentSightings.length === 0 ? (
                  <p className="hint">
                    None yet. Confirmed plate reads on this camera will appear here.
                  </p>
                ) : (
                  <ul className="sightings">
                    {recentSightings.map((s) => (
                      <li key={s.id}>
                        <Link to={`/journey/${s.plate}`}>{s.plate}</Link>
                        <time dateTime={s.seen_at}>
                          {new Date(s.seen_at).toLocaleTimeString()}
                        </time>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </aside>
          )}
        </div>
      )}
    </>
  );
}
