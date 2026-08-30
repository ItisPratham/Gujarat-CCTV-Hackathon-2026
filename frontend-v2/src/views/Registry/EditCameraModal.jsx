import { useEffect, useState } from "react";

import { api } from "../../api.js";
import Button from "../../components/Button.jsx";
import LocationPicker from "../../components/LocationPicker.jsx";
import Modal, { ModalHead } from "../../components/Modal.jsx";
import { useToast } from "../../components/Toast.jsx";
import { CAMERA_TYPES, DEPARTMENTS, OWNERSHIPS } from "./constants.js";

const emptyForm = {
  department: "", ownership: "", camera_type: "", connectivity: "", storage_location: "",
  retention_days: "", metadata_confidence: "", latitude: "", longitude: "",
  anpr_viable: "", anpr_notes: "", analytics_enabled: false,
};

export default function EditCameraModal({ camera, onClose, onSaved }) {
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const showToast = useToast();

  useEffect(() => {
    if (!camera) return;
    setForm({
      department: camera.department ?? "",
      ownership: camera.ownership ?? "",
      camera_type: camera.camera_type ?? "",
      connectivity: camera.connectivity ?? "",
      storage_location: camera.storage_location ?? "",
      retention_days: camera.retention_days ?? "",
      metadata_confidence: camera.metadata_confidence ?? "",
      latitude: camera.latitude ?? "",
      longitude: camera.longitude ?? "",
      anpr_viable: camera.anpr_viable === true ? "true" : camera.anpr_viable === false ? "false" : "",
      anpr_notes: camera.anpr_notes ?? "",
      analytics_enabled: camera.analytics_enabled,
    });
  }, [camera]);

  function set(field, value) {
    setForm((f) => ({ ...f, [field]: value }));
  }

  function setLatLng(lat, lng) {
    setForm((f) => ({ ...f, latitude: lat.toFixed(6), longitude: lng.toFixed(6) }));
  }

  async function handleSubmit(e) {
    e.preventDefault();
    const payload = {};
    for (const [key, raw] of Object.entries(form)) {
      if (raw === "") continue;
      if (key === "retention_days") payload[key] = parseInt(raw, 10);
      else if (key === "latitude" || key === "longitude") payload[key] = parseFloat(raw);
      else if (key === "anpr_viable") payload[key] = raw === "true";
      else payload[key] = raw;
    }
    setSaving(true);
    try {
      await api(`/cameras/${camera.camera_id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      showToast("Saved");
      onClose();
      await onSaved();
    } catch (err) {
      showToast("Save failed: " + err.message, "error");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal open={!!camera} onClose={onClose} wide labelledBy="edit-camera-title">
      {camera && (
        <>
          <ModalHead
            id="edit-camera-title"
            title={`Edit — ${camera.name}`}
            hint={camera.location_text}
            onClose={onClose}
          />

          <form onSubmit={handleSubmit}>
            <div className="modal-body">
              <div className="modal-row2">
                <div className="field">
                  <label className="field-label" htmlFor="ec-dept">
                    Department
                  </label>
                  <select
                    id="ec-dept"
                    className="select"
                    value={form.department}
                    onChange={(e) => set("department", e.target.value)}
                  >
                    <option value="">—</option>
                    {DEPARTMENTS.map((d) => (
                      <option key={d}>{d}</option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="ec-ownership">
                    Ownership
                  </label>
                  <select
                    id="ec-ownership"
                    className="select"
                    value={form.ownership}
                    onChange={(e) => set("ownership", e.target.value)}
                  >
                    <option value="">—</option>
                    {OWNERSHIPS.map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="modal-row2">
                <div className="field">
                  <label className="field-label" htmlFor="ec-type">
                    Camera type
                  </label>
                  <select
                    id="ec-type"
                    className="select"
                    value={form.camera_type}
                    onChange={(e) => set("camera_type", e.target.value)}
                  >
                    <option value="">—</option>
                    {CAMERA_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="ec-conn">
                    Connectivity
                  </label>
                  <input
                    id="ec-conn"
                    className="input"
                    value={form.connectivity}
                    onChange={(e) => set("connectivity", e.target.value)}
                    placeholder="e.g. fiber, 4G, unknown"
                  />
                </div>
              </div>

              <div className="modal-row2">
                <div className="field">
                  <label className="field-label" htmlFor="ec-storage">
                    Storage location
                  </label>
                  <input
                    id="ec-storage"
                    className="input"
                    value={form.storage_location}
                    onChange={(e) => set("storage_location", e.target.value)}
                    placeholder="where footage actually lives"
                  />
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="ec-retention">
                    Retention (days)
                  </label>
                  <input
                    id="ec-retention"
                    className="input"
                    type="number"
                    min="0"
                    inputMode="numeric"
                    value={form.retention_days}
                    onChange={(e) => set("retention_days", e.target.value)}
                  />
                </div>
              </div>

              <div className="field">
                <label className="field-label" htmlFor="ec-confidence">
                  Metadata confidence
                </label>
                <select
                  id="ec-confidence"
                  className="select"
                  value={form.metadata_confidence}
                  onChange={(e) => set("metadata_confidence", e.target.value)}
                >
                  <option value="">—</option>
                  <option value="confirmed">confirmed</option>
                  <option value="inferred">inferred</option>
                </select>
                <p className="field-hint">
                  Set &ldquo;inferred&rdquo; if department or ownership was guessed from the
                  location name rather than taken from a real source.
                </p>
              </div>

              <div className="modal-row2">
                <div className="field">
                  <label className="field-label" htmlFor="ec-lat">
                    Latitude (manual override)
                  </label>
                  <input
                    id="ec-lat"
                    className="input"
                    type="number"
                    step="0.000001"
                    inputMode="decimal"
                    value={form.latitude}
                    onChange={(e) => set("latitude", e.target.value)}
                  />
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="ec-lng">
                    Longitude (manual override)
                  </label>
                  <input
                    id="ec-lng"
                    className="input"
                    type="number"
                    step="0.000001"
                    inputMode="decimal"
                    value={form.longitude}
                    onChange={(e) => set("longitude", e.target.value)}
                  />
                </div>
              </div>

              <div className="field">
                <p className="field-hint">
                  Setting both marks geocode confidence as &ldquo;exact&rdquo;. Search, click the
                  map, or drag the pin instead of typing.
                </p>
                <LocationPicker
                  latitude={form.latitude === "" ? null : parseFloat(form.latitude)}
                  longitude={form.longitude === "" ? null : parseFloat(form.longitude)}
                  onChange={setLatLng}
                />
              </div>

              <div className="field">
                <label className="field-label" htmlFor="ec-anpr">
                  ANPR viable
                </label>
                <select
                  id="ec-anpr"
                  className="select"
                  value={form.anpr_viable}
                  onChange={(e) => set("anpr_viable", e.target.value)}
                >
                  <option value="">— not surveyed —</option>
                  <option value="true">Yes</option>
                  <option value="false">No</option>
                </select>
              </div>

              <div className="field">
                <label className="field-label" htmlFor="ec-anpr-notes">
                  ANPR notes
                </label>
                <textarea
                  id="ec-anpr-notes"
                  className="textarea"
                  rows={2}
                  value={form.anpr_notes}
                  onChange={(e) => set("anpr_notes", e.target.value)}
                  placeholder="e.g. night IR motion blur, PTZ wide angle, plate too few pixels"
                />
              </div>

              <div className="field">
                <label className="check">
                  <input
                    type="checkbox"
                    checked={form.analytics_enabled}
                    onChange={(e) => set("analytics_enabled", e.target.checked)}
                  />
                  Continuous ANPR monitoring
                </label>
                <p className="field-hint">
                  Keeps a vehicle-mode analytics worker running on this camera automatically — the
                  supervisor starts and restarts it, up to the concurrency cap, ANPR-viable
                  cameras first. This only records the intent; it does not start anything itself.
                </p>
              </div>
            </div>

            <div className="modal-actions">
              <Button type="button" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" busy={saving}>
                Save
              </Button>
            </div>
          </form>
        </>
      )}
    </Modal>
  );
}
