import { useState } from "react";
import { CircleMarker, MapContainer, Popup, TileLayer } from "react-leaflet";

import { useCameras } from "../../context/CamerasContext.jsx";
import { useDepartments } from "../../context/DepartmentsContext.jsx";
import { usePageTitle } from "../../hooks/usePageTitle.js";

const GUJARAT_CENTER = [22.6, 71.6];

// Leaflet draws these as canvas/SVG fills, outside the CSS cascade, so they
// can't reference the token custom properties -- kept as literals matching
// --nominal/--critical/--haze-400 in style.css.
function anprColor(v) {
  if (v === true) return "#2fc67f";
  if (v === false) return "#ef4f43";
  return "#7a7a7a";
}

export default function MapView() {
  usePageTitle("Registry · GIS map");
  const { cameras } = useCameras();
  const { names: departments } = useDepartments();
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
        <select value={live} onChange={(e) => setLive(e.target.value)}>
          <option value="">Any live status</option>
          <option value="true">Live</option>
          <option value="false">Offline</option>
        </select>
      </div>
      <div className="map-layout">
        <MapContainer center={GUJARAT_CENTER} zoom={7} id="map">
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
        {/* <details>, not a div -- and open by default, so this behaves
            exactly as before (always visible) unless the operator chooses
            to collapse it. This is new capability, not a JS-toggle it
            replaced; the list had no collapse state previously. */}
        <details className="unplaced-panel" open>
          <summary>Unplaced cameras</summary>
          {unplaced.length === 0 ? (
            <div className="cam-row loc">None — every filtered camera is placed.</div>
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
        </details>
      </div>
    </>
  );
}
