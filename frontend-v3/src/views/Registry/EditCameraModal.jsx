import { useEffect, useState } from "react";

import { api } from "../../api.js";
import Modal from "../../components/Modal.jsx";
import { useToast } from "../../components/Toast.jsx";
import { isSuperAdmin, useAuth } from "../../context/AuthContext.jsx";
import CameraFields from "./CameraFields.jsx";

const emptyForm = {
  department: "", ownership: "", camera_type: "", connectivity: "", storage_location: "",
  retention_days: "", installed_on: "", metadata_confidence: "", latitude: "", longitude: "",
  anpr_viable: "", anpr_notes: "", analytics_enabled: false,
};

export default function EditCameraModal({ camera, onClose, onSaved }) {
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const showToast = useToast();
  const { user } = useAuth();

  useEffect(() => {
    if (!camera) return;
    setForm({
      department: camera.department ?? "",
      ownership: camera.ownership ?? "",
      camera_type: camera.camera_type ?? "",
      connectivity: camera.connectivity ?? "",
      storage_location: camera.storage_location ?? "",
      retention_days: camera.retention_days ?? "",
      installed_on: camera.installed_on ?? "",
      metadata_confidence: camera.metadata_confidence ?? "",
      latitude: camera.latitude ?? "",
      longitude: camera.longitude ?? "",
      anpr_viable: camera.anpr_viable === true ? "true" : camera.anpr_viable === false ? "false" : "",
      anpr_notes: camera.anpr_notes ?? "",
      analytics_enabled: camera.analytics_enabled || camera.analytics_finetuned_enabled,
    });
  }, [camera]);

  function set(field, value) {
    setForm((f) => ({ ...f, [field]: value }));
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
    // The checkbox offers no model choice: on asks for the fine-tuned mode
    // (stock when the backend lacks the file), a camera already on keeps its
    // model, and off clears both flags.
    delete payload.analytics_enabled;
    const wasOn = camera.analytics_enabled || camera.analytics_finetuned_enabled;
    if (form.analytics_enabled && !wasOn) payload.analytics_finetuned_enabled = true;
    if (!form.analytics_enabled) payload.analytics_enabled = payload.analytics_finetuned_enabled = false;
    // Unlike the fields above, an emptied date is sent as null so it clears.
    payload.installed_on = form.installed_on || null;
    setSaving(true);
    try {
      await api(`/cameras/${camera.camera_id}`, {
        method: "PUT",
        json: payload,
      });
      showToast("Saved");
      onClose();
      await onSaved();
    } catch (err) {
      showToast("Save failed: " + err.message);
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!window.confirm(`Delete camera "${camera.name}" (${camera.camera_id})? This only works if it has no ` +
      "sightings, alerts, or analytics history on record.")) return;
    setDeleting(true);
    try {
      await api(`/cameras/${camera.camera_id}`, { method: "DELETE" });
      showToast("Camera deleted");
      onClose();
      await onSaved();
    } catch (err) {
      showToast("Delete failed: " + err.message);
    } finally {
      setDeleting(false);
    }
  }

  return (
    <Modal open={!!camera} onClose={onClose}>
      {camera && (
        <>
          <h2>
            Edit — {camera.name} ({camera.location_text})
          </h2>
          <form onSubmit={handleSubmit}>
            <CameraFields
              form={form}
              set={set}
              departmentDisabled={!isSuperAdmin(user)}
              metadataHint='Set "inferred" if department/ownership was guessed from the location name rather than a real source.'
              coordLabelSuffix=" (manual override)"
            />
            <div className="field">
              <label>ANPR viable</label>
              <select value={form.anpr_viable} onChange={(e) => set("anpr_viable", e.target.value)}>
                <option value="">— not surveyed —</option>
                <option value="true">Yes</option>
                <option value="false">No</option>
              </select>
            </div>
            <div className="field">
              <label>ANPR notes</label>
              <textarea
                rows={2}
                value={form.anpr_notes}
                onChange={(e) => set("anpr_notes", e.target.value)}
                placeholder="e.g. night IR motion blur, PTZ wide angle, plate too few pixels"
              />
            </div>
            <div className="field">
              <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <input
                  type="checkbox"
                  checked={form.analytics_enabled}
                  onChange={(e) => set("analytics_enabled", e.target.checked)}
                />
                Continuous ANPR monitoring
              </label>
              <div className="hint">
                Keeps an ANPR analytics worker running on this camera automatically -- the supervisor
                starts/restarts it, up to the concurrency cap, ANPR-viable cameras first. This only sets the
                intent; it doesn't start anything itself.
              </div>
            </div>
            <div className="actions">
              {isSuperAdmin(user) && (
                <button
                  type="button"
                  className="link-btn danger"
                  onClick={handleDelete}
                  disabled={deleting || saving}
                  style={{ marginRight: "auto" }}
                >
                  Delete camera
                </button>
              )}
              <button type="button" className="secondary" onClick={onClose}>
                Cancel
              </button>
              <button type="submit" className="primary" disabled={saving}>
                Save
              </button>
            </div>
          </form>
        </>
      )}
    </Modal>
  );
}
