import { useState } from "react";
import { Plus, RefreshCw, SearchX, TriangleAlert, Upload } from "lucide-react";

import { api } from "../../api.js";
import { AnprBadge, GeocodeBadge, LiveBadge, MetadataBadge } from "../../components/Badge.jsx";
import Button from "../../components/Button.jsx";
import EmptyState from "../../components/EmptyState.jsx";
import LoadSequence, { cameraLoadSteps } from "../../components/LoadSequence.jsx";
import { useToast } from "../../components/Toast.jsx";
import { useCameras } from "../../context/CamerasContext.jsx";
import { useReveal } from "../../motion/useReveal.js";
import { DEPARTMENTS } from "./constants.js";
import CreateCameraModal from "./CreateCameraModal.jsx";
import EditCameraModal from "./EditCameraModal.jsx";

export default function CameraListView() {
  const { cameras, loaded, error, refresh } = useCameras();
  const [dept, setDept] = useState("");
  const [anpr, setAnpr] = useState("");
  const [live, setLive] = useState("");
  const [editing, setEditing] = useState(null);
  const [creating, setCreating] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [importing, setImporting] = useState(false);
  const showToast = useToast();

  const rows = cameras.filter((c) => {
    if (dept && c.department !== dept) return false;
    if (anpr === "true" && c.anpr_viable !== true) return false;
    if (anpr === "false" && c.anpr_viable !== false) return false;
    if (anpr === "null" && c.anpr_viable !== null) return false;
    if (live === "true" && c.is_live !== true) return false;
    if (live === "false" && c.is_live !== false) return false;
    return true;
  });

  const scope = useReveal([rows.length, loaded]);
  const filtersActive = Boolean(dept || anpr || live);

  async function handleResync() {
    setSyncing(true);
    showToast("Syncing catalogue…");
    try {
      const result = await api("/sync", { method: "POST" });
      showToast(`Synced: ${result.fetched} fetched, ${result.inserted} new, ${result.updated} updated`);
      await refresh();
    } catch (e) {
      showToast("Sync failed: " + e.message, "error");
    } finally {
      setSyncing(false);
    }
  }

  async function handleBulkImport(e) {
    const file = e.target.files[0];
    if (!file) return;
    const fd = new FormData();
    fd.append("file", file);
    setImporting(true);
    try {
      const result = await api("/cameras/bulk", { method: "POST", body: fd });
      showToast(`Import: ${result.updated} updated, ${result.failed} failed (of ${result.total_rows})`);
      await refresh();
    } catch (err) {
      showToast("Import failed: " + err.message, "error");
    } finally {
      setImporting(false);
    }
    e.target.value = "";
  }

  return (
    <div ref={scope}>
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
          <option value="null">Not surveyed</option>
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
        <Button icon={RefreshCw} busy={syncing} onClick={handleResync}>
          Re-sync catalogue
        </Button>
        <Button variant="primary" icon={Plus} onClick={() => setCreating(true)}>
          Add camera
        </Button>
      </div>

      {!loaded && !error && (
        <LoadSequence
          steps={cameraLoadSteps({ registryDone: false, cameraCount: 0, streamCount: 0 })}
        />
      )}

      {error && (
        <EmptyState
          icon={TriangleAlert}
          title="Could not read the camera registry"
          action={
            <Button variant="primary" onClick={refresh}>
              Retry
            </Button>
          }
        >
          {error}
        </EmptyState>
      )}

      {loaded && rows.length === 0 && (
        <EmptyState
          icon={SearchX}
          title={filtersActive ? "No cameras match these filters" : "The registry is empty"}
          action={
            filtersActive ? (
              <Button
                onClick={() => {
                  setDept("");
                  setAnpr("");
                  setLive("");
                }}
              >
                Clear filters
              </Button>
            ) : (
              <Button variant="primary" icon={RefreshCw} busy={syncing} onClick={handleResync}>
                Re-sync catalogue
              </Button>
            )
          }
        >
          {filtersActive
            ? "Every registered camera was excluded by the current filter combination."
            : "No cameras have been catalogued yet. A sync pulls them from the upstream catalogue."}
        </EmptyState>
      )}

      {loaded && rows.length > 0 && (
        <div className="table-wrap">
          <div className="table-scroll">
            <table className="data">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Name</th>
                  <th>Location</th>
                  <th>Department</th>
                  <th>Live</th>
                  <th>ANPR viable</th>
                  <th>Geocode</th>
                  <th>Transport</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => (
                  <tr key={c.camera_id} data-reveal data-reveal-group="cameras">
                    <td className="num">{c.camera_number}</td>
                    <td>{c.name}</td>
                    <td>{c.location_text}</td>
                    <td>
                      {c.department ?? "—"} <MetadataBadge camera={c} />
                    </td>
                    <td>
                      <LiveBadge value={c.is_live} />
                    </td>
                    <td>
                      <AnprBadge value={c.anpr_viable} />
                    </td>
                    <td>
                      <GeocodeBadge value={c.geocode_confidence} />
                    </td>
                    <td>{c.transport_ok ?? "—"}</td>
                    <td className="actions">
                      <button className="link-btn" onClick={() => setEditing(c)}>
                        Edit
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <EditCameraModal camera={editing} onClose={() => setEditing(null)} onSaved={refresh} />
      <CreateCameraModal open={creating} onClose={() => setCreating(false)} onCreated={refresh} />
    </div>
  );
}
