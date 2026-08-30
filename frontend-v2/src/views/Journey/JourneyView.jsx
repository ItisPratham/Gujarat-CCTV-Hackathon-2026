import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Download, MapPinOff, Route as RouteIcon, Search, TriangleAlert } from "lucide-react";

import { api } from "../../api.js";
import Button from "../../components/Button.jsx";
import EmptyState from "../../components/EmptyState.jsx";
import PageHead from "../../components/PageHead.jsx";
import RouteMap from "../../components/RouteMap.jsx";
import { useReveal } from "../../motion/useReveal.js";

function fmtTime(iso) {
  return new Date(iso).toLocaleString();
}

function toCsv(journey) {
  const header = [
    "seq", "seen_at", "camera_id", "camera_name", "location_text", "department",
    "confidence", "vehicle_type", "latitude", "longitude", "geocode_confidence",
  ];
  const rows = journey.stops.map((s, i) => [
    i + 1, s.seen_at, s.camera_id, s.camera_name, s.location_text, s.department ?? "",
    s.confidence ?? "", s.vehicle_type ?? "", s.latitude ?? "", s.longitude ?? "", s.geocode_confidence ?? "",
  ]);
  return [header, ...rows]
    .map((row) => row.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(","))
    .join("\n");
}

function downloadCsv(journey) {
  const blob = new Blob([toCsv(journey)], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `journey-${journey.plate}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

export default function JourneyView() {
  const { plate: routePlate } = useParams();
  const navigate = useNavigate();
  const [searchValue, setSearchValue] = useState(routePlate ?? "");
  const [journey, setJourney] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [hoveredIndex, setHoveredIndex] = useState(null);
  const [coverage, setCoverage] = useState(null);

  // Honesty requirement (§6): state how many registered cameras can read
  // plates at all, so a short route reads as a coverage finding, not a
  // broken feature.
  useEffect(() => {
    api("/cameras")
      .then((cams) => setCoverage({
        viable: cams.filter((c) => c.anpr_viable === true).length,
        total: cams.length,
      }))
      .catch(() => {});
  }, []);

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

  const scope = useReveal([journey?.plate, journey?.stops?.length ?? 0]);

  function onSearch(e) {
    e.preventDefault();
    const value = searchValue.trim();
    if (value) navigate(`/journey/${encodeURIComponent(value)}`);
  }

  return (
    <section ref={scope}>
      <PageHead
        title="Journey"
        subtitle="Where a plate has been seen, in order, across the camera network. Built from confirmed reads only — never from inferred ones."
      />

      <form className="toolbar" onSubmit={onSearch}>
        <span className="input-icon-wrap">
          <Search size={14} strokeWidth={2} aria-hidden="true" />
          <input
            className="input"
            placeholder="Search plate, e.g. TESTPLATE001"
            value={searchValue}
            onChange={(e) => setSearchValue(e.target.value)}
            aria-label="Plate to search"
            style={{ minWidth: 240 }}
          />
        </span>
        <Button type="submit" variant="primary" busy={loading}>
          Search
        </Button>
        {journey && journey.stops.length > 0 && (
          <Button icon={Download} onClick={() => downloadCsv(journey)}>
            Export CSV
          </Button>
        )}
      </form>

      {!routePlate && !loading && (
        <EmptyState icon={RouteIcon} title="Search a plate to trace it">
          Enter a registration to see every camera that confirmed a read of it, in time order,
          plotted against the route between them.
          {coverage &&
            ` Right now ${coverage.viable} of ${coverage.total} registered cameras can read plates at all.`}
        </EmptyState>
      )}

      {error && (
        <EmptyState icon={TriangleAlert} title="Could not load that journey">
          {error}
        </EmptyState>
      )}

      {journey && (
        <>
          {/* The coverage caveat is a headline stat rather than a footnote:
              a two-stop route across a network where only four cameras can
              read plates is a coverage finding, and reading it as a
              complete journey would be the wrong conclusion. */}
          <dl className="journey-summary" data-reveal>
            <div className="journey-stat">
              <dt>plate</dt>
              <dd className="mono">{journey.plate}</dd>
            </div>
            <div className="journey-stat">
              <dt>sightings</dt>
              <dd>{journey.sighting_count}</dd>
            </div>
            <div className="journey-stat">
              <dt>cameras</dt>
              <dd>{journey.camera_count}</dd>
            </div>
            {journey.stops.length > 0 && (
              <>
                <div className="journey-stat">
                  <dt>first seen</dt>
                  <dd className="small">{fmtTime(journey.first_seen)}</dd>
                </div>
                <div className="journey-stat">
                  <dt>last seen</dt>
                  <dd className="small">{fmtTime(journey.last_seen)}</dd>
                </div>
              </>
            )}
            {coverage && (
              <div className="journey-stat">
                <dt>plate-capable cameras</dt>
                <dd className="small">
                  {coverage.viable} of {coverage.total}
                </dd>
              </div>
            )}
          </dl>

          {journey.stops.length === 0 ? (
            <EmptyState icon={MapPinOff} title="No sightings for this plate yet">
              No camera has confirmed a read of {journey.plate}. On a network where
              {coverage ? ` only ${coverage.viable} of ${coverage.total} cameras` : " few cameras"}
              {" "}can resolve a plate at all, this is a coverage result rather than evidence the
              vehicle was never there.
            </EmptyState>
          ) : (
            <>
              <div className="journey-layout">
                <div className="journey-timeline table-wrap">
                  <div className="table-scroll">
                    <table className="data">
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
                          <tr
                            key={s.sighting_id}
                            className={hoveredIndex === i ? "row-hover" : ""}
                            onMouseEnter={() => setHoveredIndex(i)}
                            onMouseLeave={() => setHoveredIndex(null)}
                            data-reveal
                            data-reveal-group="stops"
                          >
                            <td className="num">{i + 1}</td>
                            <td className="num">{fmtTime(s.seen_at)}</td>
                            <td>{s.camera_name}</td>
                            <td>{s.location_text}</td>
                            <td>{s.department ?? "—"}</td>
                            <td className="num">
                              {s.confidence != null ? s.confidence.toFixed(2) : "—"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
                <div className="route-map-sticky">
                  <RouteMap
                    stops={journey.stops}
                    hoveredIndex={hoveredIndex}
                    onHover={setHoveredIndex}
                  />
                </div>
              </div>

              {journey.unplaced_stops > 0 && (
                <p className="hint" style={{ marginTop: "var(--sp-3)" }}>
                  {journey.unplaced_stops} stop(s) are not drawn on the map — those cameras have
                  no known location.
                </p>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
