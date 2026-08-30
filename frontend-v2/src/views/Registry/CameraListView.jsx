import { useState } from "react";

import { api } from "../../api.js";
import { AnprBadge, GeocodeBadge, LiveBadge, MetadataBadge } from "../../components/Badge.jsx";
import { useToast } from "../../components/Toast.jsx";
import { isDepartmentAdmin, isSuperAdmin, useAuth } from "../../context/AuthContext.jsx";
import { useCameras } from "../../context/CamerasContext.jsx";
import { useDepartments } from "../../context/DepartmentsContext.jsx";
import { usePageTitle } from "../../hooks/usePageTitle.js";
import CreateCameraModal from "./CreateCameraModal.jsx";
import EditCameraModal from "./EditCameraModal.jsx";

export default function CameraListView() {
  usePageTitle("Registry");
  const { cameras, refresh } = useCameras();
  const { user } = useAuth();
  const { names: departments } = useDepartments();
  const superAdmin = isSuperAdmin(user);
  const [dept, setDept] = useState("");
  const [anpr, setAnpr] = useState("");
  const [live, setLive] = useState("");
  const [editing, setEditing] = useState(null);
  const [creating, setCreating] = useState(false);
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

  async function handleResync() {
    showToast("Syncing catalogue…");
    try {
      const result = await api("/sync", { method: "POST" });
      showToast(`Synced: ${result.fetched} fetched, ${result.inserted} new, ${result.updated} updated`);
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
      showToast(`Import: ${result.updated} updated, ${result.failed} failed (of ${result.total_rows})`);
      await refresh();
    } catch (err) {
      showToast("Import failed: " + err.message);
    }
    e.target.value = "";
  }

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
          <option value="null">Not surveyed</option>
        </select>
        <select value={live} onChange={(e) => setLive(e.target.value)}>
          <option value="">Any live status</option>
          <option value="true">Live</option>
          <option value="false">Offline</option>
        </select>
        <div className="spacer" />
        {superAdmin && (
          <>
            <label
              className="secondary"
              style={{
                display: "inline-flex", alignItems: "center", gap: 6, border: "1px solid var(--border)",
                padding: "6px 12px", borderRadius: 6, cursor: "pointer", fontSize: 13, background: "white",
              }}
            >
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
    </>
  );
}
