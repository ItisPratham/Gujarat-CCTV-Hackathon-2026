import { useState } from "react";

import { api } from "../../api.js";
import Modal from "../../components/Modal.jsx";
import { useToast } from "../../components/Toast.jsx";
import CameraFields from "./CameraFields.jsx";

const emptyForm = {
  name: "", location_text: "", rtsp_url: "", hls_url: "", webrtc_url: "",
  department: "", ownership: "", camera_type: "", connectivity: "", storage_location: "",
  retention_days: "", installed_on: "", metadata_confidence: "", latitude: "", longitude: "",
};

export default function CreateCameraModal({ open, onClose, onCreated }) {
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const showToast = useToast();

  function set(field, value) {
    setForm((f) => ({ ...f, [field]: value }));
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
    payload.installed_on = form.installed_on || null;
    setSaving(true);
    try {
      const created = await api("/cameras", {
        method: "POST",
        json: payload,
      });
      showToast(`Added ${created.camera_id} (#${created.camera_number})`);
      close();
      await onCreated();
    } catch (err) {
      showToast("Add camera failed: " + err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal open={open} onClose={close}>
      <h2>Add camera manually</h2>
      <div className="hint" style={{ marginBottom: 14 }}>
        For a camera that isn't in the sandbox catalogue. It's assigned an id like <code>manual-1</code> so a future
        catalogue sync can never collide with or overwrite it. A stream URL is optional — you can register the
        camera now and add RTSP/HLS/WebRTC later via Edit.
      </div>
      <form onSubmit={handleSubmit}>
        <div className="field">
          <label>Name *</label>
          <input required value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="e.g. Chowk Junction Camera 2" />
        </div>
        <div className="field">
          <label>Location *</label>
          <input
            required
            value={form.location_text}
            onChange={(e) => set("location_text", e.target.value)}
            placeholder="e.g. Near Chowk Junction, Bhavnagar"
          />
        </div>
        <div className="field">
          <label>
            RTSP URL <span className="hint" style={{ display: "inline" }}>(optional)</span>
          </label>
          <input value={form.rtsp_url} onChange={(e) => set("rtsp_url", e.target.value)} placeholder="rtsp://..." />
        </div>
        <div className="row2">
          <div className="field">
            <label>
              HLS URL <span className="hint" style={{ display: "inline" }}>(optional)</span>
            </label>
            <input value={form.hls_url} onChange={(e) => set("hls_url", e.target.value)} placeholder="https://.../index.m3u8" />
          </div>
          <div className="field">
            <label>
              WebRTC URL <span className="hint" style={{ display: "inline" }}>(optional)</span>
            </label>
            <input value={form.webrtc_url} onChange={(e) => set("webrtc_url", e.target.value)} placeholder="https://.../whep" />
          </div>
        </div>
        <CameraFields
          form={form}
          set={set}
          metadataHint='Set "inferred" if department/ownership was guessed rather than a real source.'
        />
        <div className="actions">
          <button type="button" className="secondary" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={saving}>
            Add camera
          </button>
        </div>
      </form>
    </Modal>
  );
}
