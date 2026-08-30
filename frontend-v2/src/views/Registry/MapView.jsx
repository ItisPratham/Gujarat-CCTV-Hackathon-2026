import { useState } from "react";
import { CircleMarker, MapContainer, Popup, TileLayer } from "react-leaflet";

import { useCameras } from "../../context/CamerasContext.jsx";
import { DEPARTMENTS } from "./constants.js";

const GUJARAT_CENTER = [22.6, 71.6];

// Marker colours track ANPR viability. They are read off the same tokens
// the rest of the console uses, rather than being a second, drifting set of
// hexes -- Leaflet needs literal colour values, so these are the one place
// the palette is duplicated and they are kept next to each other on purpose.
const MARKER = {
  viable: "#4ade80",
  notViable: "#f87171",
  unsurveyed: "#8494ac",
};

function anprColor(v) {
  if (v === true) return MARKER.viable;
  if (v === false) return MARKER.notViable;
  return MARKER.unsurveyed;
}

export default function MapView() {
  const { cameras } = useCameras();
  const [dept, setDept] = useState("");
  const [anpr, setAnpr] = useState("");
  const [live, setLive] = useState("");

  const filtered = cameras.filter((c) => {
    if (dept && c.department !== dept) return false;
    if (anpr === "true" && c.anpr_viable !== true) return false;
    if (anpr === "false" && c.anpr_viable !== false) return false;
    if (live === "true" && c.is_live !== true) return false;
    if (live === "false" && c.is_live !== false) return false;
    return true;
  });

  const placed = filtered.filter((c) => c.latitude != null && c.longitude != null);
  const unplaced = filtered.filter((c) => c.latitude == null || c.longitude == null);

  return (
    <>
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
          value={live}
          onChange={(e) => setLive(e.target.value)}
          aria-label="Filter by live status"
        >
          <option value="">Any live status</option>
          <option value="true">Live</option>
          <option value="false">Offline</option>
        </select>

        <div className="spacer" />

        {/* The map encodes ANPR viability as marker colour, so it has to
            say so in words somewhere -- otherwise the only carrier of that
            distinction is a red/green pair. */}
        <div className="map-legend">
          <span className="map-legend-item" style={{ color: MARKER.viable }}>
            <span className="map-legend-swatch" />
            <span style={{ color: "var(--text-muted)" }}>ANPR viable</span>
          </span>
          <span className="map-legend-item" style={{ color: MARKER.notViable }}>
            <span className="map-legend-swatch" />
            <span style={{ color: "var(--text-muted)" }}>not viable</span>
          </span>
          <span className="map-legend-item" style={{ color: MARKER.unsurveyed }}>
            <span className="map-legend-swatch" />
            <span style={{ color: "var(--text-muted)" }}>not surveyed</span>
          </span>
        </div>
      </div>

      <div className="map-layout">
        <MapContainer center={GUJARAT_CENTER} zoom={7} className="map-canvas">
          <TileLayer
            attribution="&copy; OpenStreetMap contributors"
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          />
          {placed.map((c) => (
            <CircleMarker
              key={c.camera_id}
              center={[c.latitude, c.longitude]}
              radius={7}
              color={anprColor(c.anpr_viable)}
              fillColor={anprColor(c.anpr_viable)}
              fillOpacity={0.75}
              weight={2}
            >
              <Popup>
                <strong>{c.name}</strong>
                <br />
                {c.location_text}
                <br />
                Department: {c.department ?? "—"}
                <br />
                ANPR: {c.anpr_viable === true ? "viable" : c.anpr_viable === false ? "not viable" : "not surveyed"}
                <br />
                Live: {c.is_live ? "yes" : "no"}
                <br />
                Geocode: {c.geocode_confidence ?? "pending"}
              </Popup>
            </CircleMarker>
          ))}
        </MapContainer>

        <aside className="unplaced-panel">
          <p className="section-title">
            Unplaced ({unplaced.length})
          </p>
          {unplaced.length === 0 ? (
            <div className="cam-row loc">Every camera in this filter has a location.</div>
          ) : (
            unplaced.map((c) => (
              <div className="cam-row" key={c.camera_id}>
                <strong>{c.name}</strong>
                <div className="loc">
                  {c.location_text} — {c.geocode_confidence === "failed" ? "geocode failed" : "not yet geocoded"}
                </div>
              </div>
            ))
          )}
        </aside>
      </div>
    </>
  );
}
