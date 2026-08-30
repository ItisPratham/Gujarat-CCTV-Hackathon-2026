import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Plus, ShieldOff, Upload } from "lucide-react";

import { api } from "../../api.js";
import Button from "../../components/Button.jsx";
import EmptyState from "../../components/EmptyState.jsx";
import PageHead from "../../components/PageHead.jsx";
import { useToast } from "../../components/Toast.jsx";
import { useReveal } from "../../motion/useReveal.js";
import WatchlistEntryModal from "./WatchlistEntryModal.jsx";

function severityBadge(sev) {
  const cls = sev === "high" ? "badge-bad" : sev === "medium" ? "badge-warn" : "badge-muted";
  return <span className={`badge ${cls}`}>{sev}</span>;
}

export default function WatchlistView() {
  const [entries, setEntries] = useState([]);
  const [activeOnly, setActiveOnly] = useState(false);
  const [editing, setEditing] = useState(null);
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const showToast = useToast();

  async function load() {
    const params = activeOnly ? "?active=true" : "";
    setEntries(await api(`/watchlist${params}`));
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeOnly]);

  const scope = useReveal([entries.length, activeOnly]);

  async function handleDelete(entry) {
    if (!window.confirm(`Remove ${entry.raw_value} from the watchlist?`)) return;
    try {
      await api(`/watchlist/${entry.id}`, { method: "DELETE" });
      showToast("Removed");
      await load();
    } catch (err) {
      showToast("Delete failed: " + err.message, "error");
    }
  }

  async function handleBulkImport(e) {
    const file = e.target.files[0];
    if (!file) return;
    const fd = new FormData();
    fd.append("file", file);
    setImporting(true);
    try {
      const result = await api("/watchlist/bulk", { method: "POST", body: fd });
      showToast(`Import: ${result.added} added, ${result.failed} failed (of ${result.total_rows})`);
      await load();
    } catch (err) {
      showToast("Import failed: " + err.message, "error");
    } finally {
      setImporting(false);
    }
    e.target.value = "";
  }

  return (
    <section ref={scope}>
      <PageHead
        title="Watchlist"
        subtitle="Plates the detectors match every confirmed read against. An inactive entry stays on record but stops raising alerts."
        actions={
          <>
            {/* A file input styled as a button rather than a button that
                fakes one: the label keeps the native picker, its keyboard
                behaviour and its accessible name. */}
            <label className="btn" data-busy={importing || undefined}>
              {importing && <span className="btn-spinner" aria-hidden="true" />}
              <Upload size={15} strokeWidth={2} aria-hidden="true" />
              <span className="btn-label">Bulk import CSV</span>
              <input
                type="file"
                accept=".csv"
                className="sr-only"
                onChange={handleBulkImport}
                disabled={importing}
              />
            </label>
            <Button variant="primary" icon={Plus} onClick={() => setCreating(true)}>
              Add entry
            </Button>
          </>
        }
      />

      <div className="toolbar">
        <label className="check">
          <input
            type="checkbox"
            checked={activeOnly}
            onChange={(e) => setActiveOnly(e.target.checked)}
          />
          Active entries only
        </label>
      </div>

      {entries.length === 0 ? (
        <EmptyState
          icon={ShieldOff}
          title={activeOnly ? "No active watchlist entries" : "No watchlist entries yet"}
          action={
            <Button variant="primary" icon={Plus} onClick={() => setCreating(true)}>
              Add entry
            </Button>
          }
        >
          {activeOnly
            ? "Every entry on the watchlist is currently inactive, so nothing is being matched."
            : "Nothing is being watched for. Add a plate, or bulk-import a CSV, to start raising alerts on confirmed reads."}
        </EmptyState>
      ) : (
        <div className="table-wrap">
          <div className="table-scroll">
            <table className="data">
              <thead>
                <tr>
                  <th>Plate</th>
                  <th>Reason</th>
                  <th>Severity</th>
                  <th>Source</th>
                  <th>Active</th>
                  <th>Added</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {entries.map((entry) => (
                  <tr key={entry.id} data-reveal data-reveal-group="watchlist">
                    <td className="num">
                      <Link to={`/journey/${entry.normalised_value}`}>{entry.raw_value}</Link>
                    </td>
                    <td>{entry.reason_code ?? "—"}</td>
                    <td>{severityBadge(entry.severity)}</td>
                    <td>{entry.source ?? "—"}</td>
                    <td>
                      <span className={`badge ${entry.active ? "badge-ok" : "badge-muted"}`}>
                        {entry.active ? "active" : "inactive"}
                      </span>
                    </td>
                    <td className="num">{new Date(entry.created_at).toLocaleDateString()}</td>
                    <td className="actions">
                      <button className="link-btn" onClick={() => setEditing(entry)}>
                        Edit
                      </button>{" "}
                      <button
                        className="link-btn link-btn-danger"
                        onClick={() => handleDelete(entry)}
                      >
                        Delete
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <WatchlistEntryModal
        open={!!editing}
        entry={editing}
        onClose={() => setEditing(null)}
        onSaved={load}
      />
      <WatchlistEntryModal
        open={creating}
        entry={null}
        onClose={() => setCreating(false)}
        onSaved={load}
      />
    </section>
  );
}
