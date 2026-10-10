import { useState } from "react";

import { API, api } from "../../api.js";
import { AnprBadge, GeocodeBadge, LiveBadge, MetadataBadge } from "../../components/Badge.jsx";
import Modal from "../../components/Modal.jsx";
import { useToast } from "../../components/Toast.jsx";
import { isDepartmentAdmin, isSuperAdmin, useAuth } from "../../context/AuthContext.jsx";
import { useCameras } from "../../context/CamerasContext.jsx";
import { useDepartments } from "../../context/DepartmentsContext.jsx";
import { usePageTitle } from "../../hooks/usePageTitle.js";
import CreateCameraModal from "./CreateCameraModal.jsx";
import EditCameraModal from "./EditCameraModal.jsx";
import { matchesCameraFilters } from "./constants.js";

export default function CameraListView() {
  usePageTitle("Registry");
  const { cameras, refresh } = useCameras();
  const { user } = useAuth();
  const { names: departments } = useDepartments();
  const superAdmin = isSuperAdmin(user);
  const [dept, setDept] = useState("");
  const [query, setQuery] = useState("");
  const [cameraType, setCameraType] = useState("");
  const [anpr, setAnpr] = useState("");
  const [live, setLive] = useState("");
  const [editing, setEditing] = useState(null);
  const [creating, setCreating] = useState(false);
  const [importErrors, setImportErrors] = useState([]);
  const showToast = useToast();

  const rows = cameras.filter((c) => {
    const needle = query.trim().toLowerCase();
    if (needle && ![c.camera_id, c.name, c.location_text, c.department].some((value) => value?.toLowerCase().includes(needle))) return false;
    return matchesCameraFilters(c, { dept, cameraType, anpr, live });
  });

  async function handleResync() {
    showToast("Syncing catalogue…");
    try {
      const result = await api("/sync", { method: "POST" });
      const lacking = result.properties_missing ? `, ${result.properties_missing} need a probe for codec and resolution` : "";
      showToast(`Synced: ${result.fetched} fetched, ${result.inserted} new, ${result.updated} updated${lacking}`);
      await refresh();
    } catch (e) {
      showToast("Sync failed: " + e.message);
    }
  }

  async function handleBulkImport(e) {
    const file = e.target.files[0];
    if (!file) return;
    const fd = new FormData();
    fd.append("file", file);
    try {
      const result = await api("/cameras/bulk", { method: "POST", body: fd });
      showToast(`Import: ${result.created} created, ${result.updated} updated, ${result.failed} failed (of ${result.total_rows})`);
      // Each result carries `row`, its line in the uploaded CSV.
      setImportErrors((result.results ?? []).filter((r) => r.status === "error"));
      await refresh();
    } catch (err) {
      showToast("Import failed: " + err.message);
    }
    e.target.value = "";
  }

  function exportRegistry(format) {
    const params = new URLSearchParams();
    if (query.trim()) params.set("q", query.trim());
    if (dept) params.set("department", dept);
    if (cameraType) params.set("camera_type", cameraType);
    if (anpr) params.set("anpr_viable", anpr);
    if (live) params.set("is_live", live);
    params.set("format", format);
    window.location.assign(`${API}/cameras/export?${params.toString()}`);
  }

  return (
    <>
      <div className="toolbar">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search ID, name, location, department"
          aria-label="Search cameras"
          style={{ minWidth: 220 }}
        />
        <select value={dept} onChange={(e) => setDept(e.target.value)}>
          <option value="">All departments</option>
          {departments.map((d) => (
            <option key={d}>{d}</option>
          ))}
        </select>
        <select value={cameraType} onChange={(e) => setCameraType(e.target.value)}>
          <option value="">All camera types</option>
          <option value="fixed">Fixed</option>
          <option value="ptz">PTZ</option>
          <option value="analog">Analog</option>
          <option value="ip">IP</option>
        </select>
        <select value={anpr} onChange={(e) => setAnpr(e.target.value)}>
          <option value="">Any ANPR status</option>
          <option value="true">ANPR viable</option>
          <option value="false">Not ANPR viable</option>
          <option value="null">Not surveyed</option>
        </select>
        <select value={live} onChange={(e) => setLive(e.target.value)}>
          <option value="">Any live status</option>
          <option value="true">Live</option>
          <option value="false">Offline</option>
        </select>
        <button className="secondary" onClick={() => exportRegistry("csv")}>Export CSV</button>
        <button className="secondary" onClick={() => exportRegistry("json")}>Export JSON</button>
        <div className="spacer" />
        {superAdmin && (
          <>
            <label className="secondary" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              Bulk import CSV
              <input type="file" accept=".csv" style={{ display: "none" }} onChange={handleBulkImport} />
            </label>
            <button className="secondary" onClick={handleResync}>Re-sync catalogue</button>
            <button className="primary" onClick={() => setCreating(true)}>+ Add camera</button>
          </>
        )}
      </div>

      <table>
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
            <th></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((c) => (
            <tr key={c.camera_id}>
              <td>{c.camera_number}</td>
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
              <td>
                {(superAdmin || (isDepartmentAdmin(user) && c.department === user.home_department)) && (
                  <button className="link-btn" onClick={() => setEditing(c)}>Edit</button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <EditCameraModal camera={editing} onClose={() => setEditing(null)} onSaved={refresh} />
      {superAdmin && <CreateCameraModal open={creating} onClose={() => setCreating(false)} onCreated={refresh} />}
      <Modal open={importErrors.length > 0} onClose={() => setImportErrors([])} wide>
        <h2>Import: {importErrors.length} row(s) not applied</h2>
        <div className="hint" style={{ marginBottom: 14 }}>
          The other rows were imported. Row 1 is the CSV header.
        </div>
        <table>
          <thead>
            <tr>
              <th>Row</th>
              <th>Camera ID</th>
              <th>Problem</th>
            </tr>
          </thead>
          <tbody>
            {importErrors.map((r) => (
              <tr key={r.row}>
                <td>{r.row}</td>
                <td>{r.camera_id || "—"}</td>
                <td>{r.errors.join("; ")}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="actions">
          <button type="button" className="secondary" onClick={() => setImportErrors([])}>
            Close
          </button>
        </div>
      </Modal>
    </>
  );
}
