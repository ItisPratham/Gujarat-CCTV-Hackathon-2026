import { Fragment, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";

import { api } from "../../api.js";
import { fmtTime } from "../../format.js";
import RouteMap from "../../components/RouteMap.jsx";
import { useToast } from "../../components/Toast.jsx";
import { useCameras } from "../../context/CamerasContext.jsx";
import { usePageTitle } from "../../hooks/usePageTitle.js";

// The interval between two consecutive sightings is the most
// investigatively interesting number on this screen -- it's what says
// "this vehicle took 40 minutes to cross town" or "these two reads are 3
// seconds apart, so one of them is probably wrong" -- and it was previously
// left for the reader to compute from two wall-clock timestamps.
function fmtGap(fromIso, toIso) {
  const seconds = Math.round((new Date(toIso) - new Date(fromIso)) / 1000);
  if (!Number.isFinite(seconds)) return null;
  if (seconds < 0) return "out of order";
  if (seconds < 60) return `${seconds}s later`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s later`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m later`;
}

// The backend builds all four from one report (vehicle_journey_export in
// sightings.py), so they cannot disagree with each other or with the API.
const EXPORT_FORMATS = ["csv", "json", "html", "pdf"];

export default function JourneyView() {
  const { plate: routePlate } = useParams();
  // A tab reading "Journey · GJ01AB1234" is worth more than a bare "Journey"
  // once an operator has several plates open at once.
  usePageTitle(routePlate ? `Journey · ${routePlate}` : "Journey");
  const navigate = useNavigate();
  const [searchValue, setSearchValue] = useState(routePlate ?? "");
  const [journey, setJourney] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [hoveredIndex, setHoveredIndex] = useState(null);
  const [exporting, setExporting] = useState(false);
  const showToast = useToast();
  const { cameras } = useCameras();

  // Honesty requirement (§6): state how many registered cameras can read
  // plates at all, so a short route reads as a coverage finding, not a
  // broken feature. Omitted until the shared camera list has loaded.
  const coverage = cameras.length > 0
    ? { viable: cameras.filter((c) => c.anpr_viable === true).length, total: cameras.length }
    : null;

  useEffect(() => {
    setSearchValue(routePlate ?? "");
    if (!routePlate) {
      setJourney(null);
      return undefined;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    api(`/vehicles/${encodeURIComponent(routePlate)}/journey`)
      .then((data) => {
        if (!cancelled) setJourney(data);
      })
      .catch((e) => {
        if (!cancelled) setError(e.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [routePlate]);

  function onSearch(e) {
    e.preventDefault();
    const value = searchValue.trim();
    if (value) navigate(`/journey/${encodeURIComponent(value)}`);
  }

  // Fetched through api() rather than opened as a link, so a refused or
  // failed export raises a toast instead of replacing the console with the
  // error body, and an expired session still reaches the sign-in form.
  async function exportJourney(format) {
    setExporting(true);
    try {
      const resp = await api(`/vehicles/${encodeURIComponent(journey.plate)}/journey/export?format=${format}`, { raw: true });
      const url = URL.createObjectURL(await resp.blob());
      const a = document.createElement("a");
      a.href = url;
      // The backend names the csv, json and pdf files. html comes back inline
      // with no filename, so it gets the same shape here.
      // ponytail: html is saved like the others, not opened in a tab -- a tab
      // opened after the await is popup-blocked in some browsers. To read it
      // in place, open the tab before the request and point it at the blob.
      a.download =
        resp.headers.get("content-disposition")?.match(/filename="([^"]+)"/)?.[1] ??
        `journey-${journey.plate}-${new Date().toISOString().slice(0, 10)}.${format}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      showToast("Export failed: " + e.message);
    } finally {
      setExporting(false);
    }
  }

  return (
    <section className="view active">
      <form className="toolbar" onSubmit={onSearch}>
        <input
          placeholder="Search plate, e.g. TESTPLATE001"
          value={searchValue}
          onChange={(e) => setSearchValue(e.target.value)}
          style={{ maxWidth: 240 }}
        />
        <button type="submit" className="primary">
          Search
        </button>
        {journey && journey.stops.length > 0 &&
          EXPORT_FORMATS.map((format) => (
            <button key={format} type="button" className="secondary" disabled={exporting} onClick={() => exportJourney(format)}>
              Export {format.toUpperCase()}
            </button>
          ))}
      </form>

      {!routePlate && <p className="hint">Search a plate to see its route across cameras.</p>}
      {loading && <p className="hint">Loading…</p>}
      {error && <p className="hint">Error: {error}</p>}

      {journey && (
        <>
          <p className="hint">
            Route built from confirmed plate reads only
            {coverage && ` — ${coverage.viable} of ${coverage.total} registered cameras can read plates at all`}.
            {journey.stops.length === 0
              ? " No sightings found for this plate yet."
              : ` ${journey.sighting_count} sighting(s) across ${journey.camera_count} camera(s), ${fmtTime(
                  journey.first_seen
                )} to ${fmtTime(journey.last_seen)}.`}
          </p>

          {journey.restricted_stops > 0 && (
            <p className="hint">
              {journey.restricted_stops} additional stop(s) are hidden because their departments are outside your grants.
            </p>
          )}

          {journey.stops.length > 0 && (
            <>
              <div className="journey-layout">
                <table className="timeline">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>Time</th>
                      <th>Camera</th>
                      <th>Location</th>
                      <th>Department</th>
                      <th>Confidence</th>
                    </tr>
                  </thead>
                  <tbody>
                    {journey.stops.map((s, i) => (
                      <Fragment key={s.sighting_id}>
                        {i > 0 && (
                          <tr className="timeline-gap" aria-hidden="true">
                            <td />
                            <td colSpan={5}>{fmtGap(journey.stops[i - 1].seen_at, s.seen_at)}</td>
                          </tr>
                        )}
                      <tr
                        className={hoveredIndex === i ? "row-hover" : ""}
                        onMouseEnter={() => setHoveredIndex(i)}
                        onMouseLeave={() => setHoveredIndex(null)}
                      >
                        <td>{i + 1}</td>
                        <td>{fmtTime(s.seen_at)}</td>
                        <td>{s.camera_name}</td>
                        <td>{s.location_text}</td>
                        <td>{s.department ?? "—"}</td>
                        <td>
                          {s.confidence != null ? (
                            <>
                              <meter
                                min="0"
                                max="1"
                                value={s.confidence}
                                low={0.5}
                                high={0.8}
                                optimum={1}
                              />
                              {" "}{s.confidence.toFixed(2)}
                            </>
                          ) : (
                            "—"
                          )}
                        </td>
                      </tr>
                      </Fragment>
                    ))}
                  </tbody>
                </table>
                <div className="route-map-container">
                  <RouteMap stops={journey.stops} hoveredIndex={hoveredIndex} onHover={setHoveredIndex} />
                </div>
              </div>

              {journey.unplaced_stops > 0 && (
                <p className="hint">
                  {journey.unplaced_stops} stop(s) not shown on map — camera location unknown.
                </p>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
