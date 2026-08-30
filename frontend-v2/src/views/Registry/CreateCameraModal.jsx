import { useState } from "react";

import { api } from "../../api.js";
import Button from "../../components/Button.jsx";
import LocationPicker from "../../components/LocationPicker.jsx";
import Modal, { ModalHead } from "../../components/Modal.jsx";
import { useToast } from "../../components/Toast.jsx";
import { CAMERA_TYPES, DEPARTMENTS, OWNERSHIPS } from "./constants.js";

const emptyForm = {
  name: "", location_text: "", rtsp_url: "", hls_url: "", webrtc_url: "",
  department: "", ownership: "", camera_type: "", connectivity: "", storage_location: "",
  retention_days: "", metadata_confidence: "", latitude: "", longitude: "",
};

export default function CreateCameraModal({ open, onClose, onCreated }) {
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const showToast = useToast();

  function set(field, value) {
    setForm((f) => ({ ...f, [field]: value }));
  }

  function setLatLng(lat, lng) {
    setForm((f) => ({ ...f, latitude: lat.toFixed(6), longitude: lng.toFixed(6) }));
  }

  function close() {
    setForm(emptyForm);
    onClose();
  }

  async function handleSubmit(e) {
    e.preventDefault();
    const payload = {};
    for (const [key, raw] of Object.entries(form)) {
      if (raw === "") continue;
      if (key === "retention_days") payload[key] = parseInt(raw, 10);
      else if (key === "latitude" || key === "longitude") payload[key] = parseFloat(raw);
      else payload[key] = raw;
    }
    setSaving(true);
    try {
      const created = await api("/cameras", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      showToast(`Added ${created.camera_id} (#${created.camera_number})`);
      close();
      await onCreated();
    } catch (err) {
      showToast("Add camera failed: " + err.message, "error");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal open={open} onClose={close} wide labelledBy="create-camera-title">
      <ModalHead
        id="create-camera-title"
        title="Add camera manually"
        hint="For a camera that isn't in the sandbox catalogue. It is assigned an id like manual-1 so a future catalogue sync can never collide with or overwrite it."
        onClose={close}
      />

      <form onSubmit={handleSubmit}>
        <div className="modal-body">
          <div className="field">
            <label className="field-label" htmlFor="cc-name">
              Name<span className="req">*</span>
            </label>
            <input
              id="cc-name"
              className="input"
              required
              value={form.name}
              onChange={(e) => set("name", e.target.value)}
              placeholder="e.g. Chowk Junction Camera 2"
            />
          </div>

          <div className="field">
            <label className="field-label" htmlFor="cc-location">
              Location<span className="req">*</span>
            </label>
            <input
              id="cc-location"
              className="input"
              required
              value={form.location_text}
              onChange={(e) => set("location_text", e.target.value)}
              placeholder="e.g. Near Chowk Junction, Bhavnagar"
            />
          </div>

          <div className="field">
            <label className="field-label" htmlFor="cc-rtsp">
              RTSP URL
            </label>
            <input
              id="cc-rtsp"
              className="input"
              value={form.rtsp_url}
              onChange={(e) => set("rtsp_url", e.target.value)}
              placeholder="rtsp://…"
              autoComplete="off"
              spellCheck={false}
            />
            <p className="field-hint">
              All three stream URLs are optional — register the camera now and add them later.
            </p>
          </div>

          <div className="modal-row2">
            <div className="field">
              <label className="field-label" htmlFor="cc-hls">
                HLS URL
              </label>
              <input
                id="cc-hls"
                className="input"
                value={form.hls_url}
                onChange={(e) => set("hls_url", e.target.value)}
                placeholder="https://…/index.m3u8"
                autoComplete="off"
                spellCheck={false}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="cc-webrtc">
                WebRTC URL
              </label>
              <input
                id="cc-webrtc"
                className="input"
                value={form.webrtc_url}
                onChange={(e) => set("webrtc_url", e.target.value)}
                placeholder="https://…/whep"
                autoComplete="off"
                spellCheck={false}
              />
            </div>
          </div>

          <div className="modal-row2">
            <div className="field">
              <label className="field-label" htmlFor="cc-dept">
                Department
              </label>
              <select
                id="cc-dept"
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
              <label className="field-label" htmlFor="cc-ownership">
                Ownership
              </label>
              <select
                id="cc-ownership"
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
              <label className="field-label" htmlFor="cc-type">
                Camera type
              </label>
              <select
                id="cc-type"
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
              <label className="field-label" htmlFor="cc-conn">
                Connectivity
              </label>
              <input
                id="cc-conn"
                className="input"
                value={form.connectivity}
                onChange={(e) => set("connectivity", e.target.value)}
                placeholder="e.g. fiber, 4G, unknown"
              />
            </div>
          </div>

          <div className="modal-row2">
            <div className="field">
              <label className="field-label" htmlFor="cc-storage">
                Storage location
              </label>
              <input
                id="cc-storage"
                className="input"
                value={form.storage_location}
                onChange={(e) => set("storage_location", e.target.value)}
                placeholder="where footage actually lives"
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="cc-retention">
                Retention (days)
              </label>
              <input
                id="cc-retention"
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
            <label className="field-label" htmlFor="cc-confidence">
              Metadata confidence
            </label>
            <select
              id="cc-confidence"
              className="select"
              value={form.metadata_confidence}
              onChange={(e) => set("metadata_confidence", e.target.value)}
            >
              <option value="">—</option>
              <option value="confirmed">confirmed</option>
              <option value="inferred">inferred</option>
            </select>
            <p className="field-hint">
              Set &ldquo;inferred&rdquo; if department or ownership was guessed rather than taken
              from a real source. It renders differently everywhere in the console.
            </p>
          </div>

          <div className="modal-row2">
            <div className="field">
              <label className="field-label" htmlFor="cc-lat">
                Latitude
              </label>
              <input
                id="cc-lat"
                className="input"
                type="number"
                step="0.000001"
                inputMode="decimal"
                value={form.latitude}
                onChange={(e) => set("latitude", e.target.value)}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="cc-lng">
                Longitude
              </label>
              <input
                id="cc-lng"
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
              Setting both marks geocode confidence as &ldquo;exact&rdquo;. Search, click the map,
              or drag the pin instead of typing.
            </p>
            <LocationPicker
              latitude={form.latitude === "" ? null : parseFloat(form.latitude)}
              longitude={form.longitude === "" ? null : parseFloat(form.longitude)}
              onChange={setLatLng}
            />
          </div>
        </div>

        <div className="modal-actions">
          <Button type="button" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={saving}>
            Add camera
          </Button>
        </div>
      </form>
    </Modal>
  );
}
