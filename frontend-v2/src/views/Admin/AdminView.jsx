import { Fragment, useCallback, useEffect, useState } from "react";

import { api } from "../../api.js";
import { useToast } from "../../components/Toast.jsx";
import { isSuperAdmin, useAuth } from "../../context/AuthContext.jsx";
import { useDepartments } from "../../context/DepartmentsContext.jsx";
import { usePageTitle } from "../../hooks/usePageTitle.js";

function title(value) {
  return value.replaceAll("_", " ");
}

export default function AdminView() {
  usePageTitle("Access admin");
  const { user } = useAuth();
  const { departments, refresh: refreshDepartments } = useDepartments();
  const superAdmin = isSuperAdmin(user);
  const showToast = useToast();
  const [requests, setRequests] = useState([]);
  const [users, setUsers] = useState([]);
  const [events, setEvents] = useState([]);
  const [clearances, setClearances] = useState({});
  const [newDepartment, setNewDepartment] = useState("");
  const [newGrants, setNewGrants] = useState({});
  const [expandedDepartments, setExpandedDepartments] = useState({});
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [requestRows, userRows, eventRows] = await Promise.all([
      api("/admin/registration-requests?request_status=pending"),
      api("/admin/users"),
      api("/admin/audit-events?limit=40"),
    ]);
    setRequests(requestRows);
    setUsers(userRows);
    setEvents(eventRows);
  }, []);

  useEffect(() => {
    load().catch((error) => showToast("Admin data failed: " + error.message));
  }, [load, showToast]);

  async function perform(work, success) {
    setBusy(true);
    try {
      await work();
      await load();
      showToast(success);
    } catch (error) {
      showToast(error.message);
    } finally {
      setBusy(false);
    }
  }

  function approve(request) {
    const clearance = request.requested_role === "department_admin"
      ? "operator"
      : clearances[request.id] ?? "viewer";
    return perform(
      () => api(`/admin/registration-requests/${request.id}/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clearance }),
      }),
      `Approved ${request.full_name} as ${title(request.requested_role)}`,
    );
  }

  function reject(request) {
    const reason = window.prompt(`Reason for rejecting ${request.full_name}:`);
    if (!reason?.trim()) return;
    perform(
      () => api(`/admin/registration-requests/${request.id}/reject`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason }),
      }),
      `Rejected ${request.full_name}`,
    );
  }

  function setGrant(account, department, clearance) {
    perform(
      () => api(`/admin/users/${account.id}/grants/${encodeURIComponent(department)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clearance }),
      }),
      `Updated ${account.full_name}'s ${department} access`,
    );
  }

  function revokeGrant(account, department) {
    perform(
      () => api(`/admin/users/${account.id}/grants/${encodeURIComponent(department)}`, { method: "DELETE" }),
      `Revoked ${department} access`,
    );
  }

  function addGrant(account, draft) {
    if (!draft?.department) return;
    setGrant(account, draft.department, draft.clearance ?? "viewer");
  }

  function setGrantDraft(accountId, field, value) {
    setNewGrants((current) => ({
      ...current,
      [accountId]: { clearance: "viewer", ...current[accountId], [field]: value },
    }));
  }

  function createDepartment(event) {
    event.preventDefault();
    const name = newDepartment.trim();
    if (!name) return;
    perform(async () => {
      await api("/admin/departments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      setNewDepartment("");
      await refreshDepartments();
    }, `Created ${name}`);
  }

  function toggleDepartment(name) {
    setExpandedDepartments((current) => ({ ...current, [name]: !current[name] }));
  }

  return (
    <section className="view active admin-view">
      <div className="admin-heading">
        <div>
          <h2>Access administration</h2>
          <p className="hint">
            {superAdmin
              ? "Approve any request, create departments, and manage cross-department grants."
              : `Approve employees and set clearance inside ${user.home_department}.`}
          </p>
        </div>
        {superAdmin && (
          <form className="toolbar" onSubmit={createDepartment}>
            <input
              required minLength={2} placeholder="New department"
              value={newDepartment} onChange={(event) => setNewDepartment(event.target.value)}
            />
            <button className="primary" disabled={busy}>Create</button>
          </form>
        )}
      </div>

      <h3>Pending registration requests</h3>
      {requests.length === 0 ? <p className="hint">No requests are waiting for your approval.</p> : (
        <div className="table-scroll"><table>
          <thead><tr><th>Applicant</th><th>Department</th><th>Requested role</th><th>Clearance</th><th>Submitted</th><th /></tr></thead>
          <tbody>{requests.map((request) => (
            <tr key={request.id}>
              <td><strong>{request.full_name}</strong><br /><small>{request.email}</small></td>
              <td>{request.requested_department}</td>
              <td>{title(request.requested_role)}</td>
              <td>
                {request.requested_role === "department_admin" ? "operator" : (
                  <select
                    value={clearances[request.id] ?? "viewer"}
                    onChange={(event) => setClearances((current) => ({ ...current, [request.id]: event.target.value }))}
                  >
                    <option value="viewer">viewer</option><option value="operator">operator</option>
                  </select>
                )}
              </td>
              <td>{new Date(request.created_at).toLocaleString()}</td>
              <td className="row-actions">
                <button className="link-btn" disabled={busy} onClick={() => approve(request)}>Approve</button>
                <button className="link-btn danger" disabled={busy} onClick={() => reject(request)}>Reject</button>
              </td>
            </tr>
          ))}</tbody>
        </table></div>
      )}

      {superAdmin && (
        <>
          <h3>Departments</h3>
          <div className="table-scroll"><table className="department-directory">
            <thead><tr><th>Department</th><th>Admins</th><th>Users</th><th /></tr></thead>
            <tbody>{departments.map((department) => {
              const members = users.filter((account) => account.home_department === department.name);
              const admins = members.filter((account) => account.role === "department_admin");
              const departmentUsers = members.filter((account) => account.role === "department_user");
              const expanded = expandedDepartments[department.name];
              return (
                <Fragment key={department.name}>
                  <tr>
                    <td><strong>{department.name}</strong></td>
                    <td>{admins.length}</td>
                    <td>{departmentUsers.length}</td>
                    <td className="row-actions">
                      <button
                        className="link-btn"
                        aria-expanded={Boolean(expanded)}
                        onClick={() => toggleDepartment(department.name)}
                      >{expanded ? "Hide" : "View"}</button>
                    </td>
                  </tr>
                  {expanded && (
                    <tr className="department-members">
                      <td colSpan="4">
                        {members.length === 0 ? <span className="hint">No approved members yet.</span> : (
                          <table className="department-members-table">
                            <thead><tr><th>Name</th><th>Role</th><th>Home clearance</th><th>Status</th></tr></thead>
                            <tbody>{members.map((account) => {
                              const homeGrant = account.grants.find((grant) => grant.is_home);
                              return (
                                <tr key={account.id}>
                                  <td><strong>{account.full_name}</strong><br /><small>{account.email}</small></td>
                                  <td>{title(account.role)}</td>
                                  <td>{homeGrant?.clearance ?? "—"}</td>
                                  <td><span className={`badge ${account.status === "active" ? "badge-ok" : "badge-bad"}`}>{account.status}</span></td>
                                </tr>
                              );
                            })}</tbody>
                          </table>
                        )}
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}</tbody>
          </table></div>
        </>
      )}

      <h3>Users and department grants</h3>
      <div className="admin-user-list">
        {users.map((account) => {
          const available = departments.filter((department) => !account.grants.some((grant) => grant.department === department.name));
          const draft = newGrants[account.id] ?? { department: available[0]?.name ?? "", clearance: "viewer" };
          return (
            <article className="admin-user-card" key={account.id}>
              <div className="admin-user-title">
                <div><strong>{account.full_name}</strong> <span className="badge badge-muted">{title(account.role)}</span><br /><small>{account.email}</small></div>
                <button
                  className="secondary" disabled={busy || account.id === user.id}
                  onClick={() => perform(
                    () => api(`/admin/users/${account.id}/status`, {
                      method: "PUT", headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ status: account.status === "active" ? "disabled" : "active" }),
                    }),
                    `${account.full_name} is now ${account.status === "active" ? "disabled" : "active"}`,
                  )}
                >{account.status === "active" ? "Disable" : "Enable"}</button>
              </div>
              <div className="grant-list">
                {account.grants.map((grant) => (
                  <div className="grant-row" key={grant.department}>
                    <span>{grant.department}{grant.is_home && <small> · home</small>}</span>
                    <select value={grant.clearance} disabled={busy} onChange={(event) => setGrant(account, grant.department, event.target.value)}>
                      <option value="viewer">viewer</option><option value="operator">operator</option>
                    </select>
                    {superAdmin && !grant.is_home && <button className="link-btn danger" onClick={() => revokeGrant(account, grant.department)}>Revoke</button>}
                  </div>
                ))}
              </div>
              {superAdmin && available.length > 0 && account.role !== "super_admin" && (
                <div className="grant-add">
                  <select value={draft.department} onChange={(event) => setGrantDraft(account.id, "department", event.target.value)}>
                    {available.map((department) => <option key={department.name}>{department.name}</option>)}
                  </select>
                  <select value={draft.clearance} onChange={(event) => setGrantDraft(account.id, "clearance", event.target.value)}>
                    <option value="viewer">viewer</option><option value="operator">operator</option>
                  </select>
                  <button className="secondary" disabled={busy} onClick={() => addGrant(account, draft)}>Add grant</button>
                </div>
              )}
            </article>
          );
        })}
      </div>

      <h3>Recent access audit</h3>
      <div className="table-scroll"><table>
        <thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Department</th><th>Result</th></tr></thead>
        <tbody>{events.map((event) => (
          <tr key={event.id}>
            <td>{new Date(event.occurred_at).toLocaleString()}</td><td>{event.actor_email ?? "system"}</td>
            <td>{event.action}</td><td>{event.department ?? "—"}</td><td>{event.result}</td>
          </tr>
        ))}</tbody>
      </table></div>
    </section>
  );
}
