import LocationPicker from "../../components/LocationPicker.jsx";
import { useDepartments } from "../../context/DepartmentsContext.jsx";
import { CAMERA_TYPES, OWNERSHIPS } from "./constants.js";

// The registry-metadata and location fields shared by the create and edit
// camera modals. Each modal keeps its own form state, payload and request.
export default function CameraFields({ form, set, departmentDisabled, metadataHint, coordLabelSuffix = "" }) {
  const { names: departments } = useDepartments();

  function setLatLng(lat, lng) {
    set("latitude", lat.toFixed(6));
    set("longitude", lng.toFixed(6));
  }

  return (
    <>
      <div className="field">
        <label>Department</label>
        <select disabled={departmentDisabled} value={form.department} onChange={(e) => set("department", e.target.value)}>
          <option value="">—</option>
          {departments.map((d) => (
            <option key={d}>{d}</option>
          ))}
        </select>
      </div>
      <div className="row2">
        <div className="field">
          <label>Ownership</label>
          <select value={form.ownership} onChange={(e) => set("ownership", e.target.value)}>
            <option value="">—</option>
            {OWNERSHIPS.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>Camera type</label>
          <select value={form.camera_type} onChange={(e) => set("camera_type", e.target.value)}>
            <option value="">—</option>
            {CAMERA_TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="field">
        <label>Connectivity</label>
        <input value={form.connectivity} onChange={(e) => set("connectivity", e.target.value)} placeholder="e.g. fiber, 4G, unknown" />
      </div>
      <div className="field">
        <label>Storage location</label>
        <input
          value={form.storage_location}
          onChange={(e) => set("storage_location", e.target.value)}
          placeholder="where footage actually lives"
        />
      </div>
      <div className="row2">
        <div className="field">
          <label>Retention (days)</label>
          <input type="number" min="0" value={form.retention_days} onChange={(e) => set("retention_days", e.target.value)} />
        </div>
        <div className="field">
          <label>Installed on</label>
          <input type="date" value={form.installed_on} onChange={(e) => set("installed_on", e.target.value)} />
        </div>
      </div>
      <div className="field">
        <label>Metadata confidence</label>
        <select value={form.metadata_confidence} onChange={(e) => set("metadata_confidence", e.target.value)}>
          <option value="">—</option>
          <option value="confirmed">confirmed</option>
          <option value="inferred">inferred</option>
        </select>
        <div className="hint">{metadataHint}</div>
      </div>
      <div className="row2">
        <div className="field">
          <label>{`Latitude${coordLabelSuffix}`}</label>
          <input type="number" step="0.000001" value={form.latitude} onChange={(e) => set("latitude", e.target.value)} />
        </div>
        <div className="field">
          <label>{`Longitude${coordLabelSuffix}`}</label>
          <input type="number" step="0.000001" value={form.longitude} onChange={(e) => set("longitude", e.target.value)} />
        </div>
      </div>
      <div className="hint">
        Setting both lat/lng marks geocode confidence as "exact". Click the map or drag the pin to set them instead
        of typing.
      </div>
      <div className="field">
        <LocationPicker
          latitude={form.latitude === "" ? null : parseFloat(form.latitude)}
          longitude={form.longitude === "" ? null : parseFloat(form.longitude)}
          onChange={setLatLng}
        />
      </div>
    </>
  );
}
