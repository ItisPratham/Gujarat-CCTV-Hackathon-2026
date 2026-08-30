import { useEffect, useState } from "react";

import { api } from "../../api.js";
import Button from "../../components/Button.jsx";
import Modal, { ModalHead } from "../../components/Modal.jsx";
import { useToast } from "../../components/Toast.jsx";

const SEVERITIES = ["low", "medium", "high"];

const emptyForm = { raw_value: "", reason_code: "", severity: "medium", notes: "", source: "", active: true };

// `entry` is null for "create new", an object for "edit existing". Editing
// only touches metadata (reason/severity/notes/source/active) -- the
// backend's PUT doesn't allow changing raw_value/normalised_value after
// creation, so that field is read-only once an entry exists.
export default function WatchlistEntryModal({ open, entry, onClose, onSaved }) {
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const showToast = useToast();
  const isEdit = !!entry;

  useEffect(() => {
    if (entry) {
      setForm({
        raw_value: entry.raw_value,
        reason_code: entry.reason_code ?? "",
        severity: entry.severity,
        notes: entry.notes ?? "",
        source: entry.source ?? "",
        active: entry.active,
      });
    } else {
      setForm(emptyForm);
    }
  }, [entry, open]);

  function set(field, value) {
    setForm((f) => ({ ...f, [field]: value }));
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setSaving(true);
    try {
      if (isEdit) {
        await api(`/watchlist/${entry.id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            reason_code: form.reason_code || null,
            severity: form.severity,
            notes: form.notes || null,
            source: form.source || null,
            active: form.active,
          }),
        });
        showToast("Saved");
      } else {
        await api("/watchlist", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            raw_value: form.raw_value,
            reason_code: form.reason_code || undefined,
            severity: form.severity,
            notes: form.notes || undefined,
            source: form.source || undefined,
            active: form.active,
          }),
        });
        showToast("Added to watchlist");
      }
      onClose();
      await onSaved();
    } catch (err) {
      showToast("Save failed: " + err.message, "error");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} labelledBy="watchlist-modal-title">
      <ModalHead
        id="watchlist-modal-title"
        title={isEdit ? `Edit — ${entry.raw_value}` : "Add watchlist entry"}
        hint={
          isEdit
            ? "Only the metadata can change; the plate value itself is fixed."
            : "The plate is normalised before matching, so spacing and case do not matter."
        }
        onClose={onClose}
      />
      <form onSubmit={handleSubmit}>
        <div className="modal-body">
          <div className="field">
            <label className="field-label" htmlFor="wl-plate">
              Plate / value{!isEdit && <span className="req">*</span>}
            </label>
            <input
              id="wl-plate"
              className="input"
              required={!isEdit}
              disabled={isEdit}
              value={form.raw_value}
              onChange={(e) => set("raw_value", e.target.value)}
              placeholder="e.g. TESTPLATE001"
              autoComplete="off"
              spellCheck={false}
            />
            {isEdit && (
              <p className="field-hint">
                The plate value can&rsquo;t be changed after creation — remove and re-add instead.
              </p>
            )}
          </div>

          <div className="field">
            <label className="field-label" htmlFor="wl-reason">
              Reason
            </label>
            <input
              id="wl-reason"
              className="input"
              value={form.reason_code}
              onChange={(e) => set("reason_code", e.target.value)}
              placeholder="e.g. stolen_vehicle"
            />
          </div>

          <div className="modal-row2">
            <div className="field">
              <label className="field-label" htmlFor="wl-severity">
                Severity
              </label>
              <select
                id="wl-severity"
                className="select"
                value={form.severity}
                onChange={(e) => set("severity", e.target.value)}
              >
                {SEVERITIES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="wl-source">
                Source
              </label>
              <input
                id="wl-source"
                className="input"
                value={form.source}
                onChange={(e) => set("source", e.target.value)}
                placeholder="e.g. eGujCop demo seed"
              />
            </div>
          </div>

          <div className="field">
            <label className="field-label" htmlFor="wl-notes">
              Notes
            </label>
            <textarea
              id="wl-notes"
              className="textarea"
              rows={2}
              value={form.notes}
              onChange={(e) => set("notes", e.target.value)}
            />
          </div>

          <div className="field">
            <label className="check">
              <input
                type="checkbox"
                checked={form.active}
                onChange={(e) => set("active", e.target.checked)}
              />
              Active — matches new sightings
            </label>
          </div>
        </div>

        <div className="modal-actions">
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={saving}>
            {isEdit ? "Save" : "Add"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
