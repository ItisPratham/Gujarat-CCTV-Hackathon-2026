import { useCallback, useEffect, useState } from "react";

import { api } from "../../api.js";
import { useToast } from "../../components/Toast.jsx";
import { isSuperAdmin, useAuth } from "../../context/AuthContext.jsx";
import { useDepartments } from "../../context/DepartmentsContext.jsx";
import { usePageTitle } from "../../hooks/usePageTitle.js";

function title(value) {
  return value.replaceAll("_", " ");
}

const AUDIT_PAGE_SIZE = 25;

export default function AdminView() {
  usePageTitle("Access admin");
  const { user } = useAuth();
  const { departments, refresh: refreshDepartments } = useDepartments();
  const superAdmin = isSuperAdmin(user);
  const showToast = useToast();
  const [requests, setRequests] = useState([]);
  const [users, setUsers] = useState([]);
  const [audit, setAudit] = useState({ total: 0, events: [] });
  const [auditOffset, setAuditOffset] = useState(0);
  const [clearances, setClearances] = useState({});
  const [newDepartment, setNewDepartment] = useState("");
  const [newGrants, setNewGrants] = useState({});
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [requestRows, userRows, auditPage] = await Promise.all([
      api("/admin/registration-requests?request_status=pending"),
      api("/admin/users"),
      api(`/admin/audit-events?limit=${AUDIT_PAGE_SIZE}&offset=${auditOffset}`),
    ]);
    setRequests(requestRows);
    setUsers(userRows);
    setAudit(auditPage);
  }, [auditOffset]);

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
    // Never silently no-op: if the draft somehow has no department the
    // operator gets told, rather than clicking a button that does nothing.
    if (!draft?.department) {
      showToast("Pick a department to grant first.");
      return;
    }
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
          <div className="department-list">
            {departments.map((department) => {
              const members = users.filter((account) => account.home_department === department.name);
              const admins = members.filter((account) => account.role === "department_admin");
              const departmentUsers = members.filter((account) => account.role === "department_user");
              return (
                <details className="department-card" key={department.name}>
                  <summary>
                    <strong>{department.name}</strong>
                    <span className="department-card-counts">
                      {admins.length} admin{admins.length === 1 ? "" : "s"} · {departmentUsers.length} user{departmentUsers.length === 1 ? "" : "s"}
                    </span>
                  </summary>
                  {members.length === 0 ? (
                    <p className="hint">No approved members yet.</p>
                  ) : (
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
                </details>
              );
            })}
          </div>
        </>
      )}

      <h3>Users and department grants</h3>
      <div className="admin-user-list">
        {users.map((account) => {
          const available = departments.filter((department) => !account.grants.some((grant) => grant.department === department.name));
          // Merged over the defaults, not substituted for them. Previously
          // `newGrants[account.id] ?? {defaults}` meant that touching the
          // *clearance* dropdown first stored {clearance} with no department
          // key -- the department <select> then had value={undefined}, went
          // uncontrolled, and still *looked* like the first option was
          // chosen while the state said otherwise. Add grant then read an
          // undefined department and returned silently. That was the
          // "Add grant doesn't work" bug: it depended on which dropdown you
          // touched first.
          const draft = { department: available[0]?.name ?? "", clearance: "viewer", ...newGrants[account.id] };
          return (
            <article
              className={`admin-user-card${account.status === "active" ? "" : " admin-user-card-off"}`}
              key={account.id}
            >
              {/* Identity band. Role sits in the label face rather than a
                  grey pill: it's the most consequential thing about an
                  account, and colour isn't available to mark it (colour is
                  reserved for urgency -- DESIGN.md §4). */}
              <header className="admin-user-title">
                <div className="admin-user-ident">
                  <strong>{account.full_name}</strong>
                  <span className="admin-user-role">{title(account.role)}</span>
                  <small>{account.email}</small>
                </div>
                <div className="admin-user-state">
                  {/* Status was previously only inferable from the button's
                      label, so a disabled account looked identical to an
                      active one when scanning the list. Stated outright, and
                      matching how the department directory already shows it. */}
                  {account.status !== "active" && <span className="badge badge-bad">disabled</span>}
                  <button
                    className="secondary" disabled={busy || account.id === user.id}
                    title={account.id === user.id ? "You cannot change your own account status" : undefined}
                    onClick={() => perform(
                      () => api(`/admin/users/${account.id}/status`, {
                        method: "PUT", headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ status: account.status === "active" ? "disabled" : "active" }),
                      }),
                      `${account.full_name} is now ${account.status === "active" ? "disabled" : "active"}`,
                    )}
                  >{account.status === "active" ? "Disable" : "Enable"}</button>
                </div>
              </header>

              <div className="grant-block">
                <h4 className="grant-heading">Department access</h4>
                {account.grants.length === 0 ? (
                  /* A super admin holds no per-department grants -- their
                     access is global -- so this rendered as an empty gap
                     that read like a control which had failed to load. */
                  <p className="hint grant-empty">
                    {account.role === "super_admin"
                      ? "Global — every department, by role."
                      : "None yet."}
                  </p>
                ) : (
                  <div className="grant-list">
                    {account.grants.map((grant) => (
                      /* display:contents on the row, so every cell joins the
                         one grid on .grant-list and the clearance selects line
                         up down the card. Each row was its own flex container
                         before, so the selects landed wherever the department
                         name happened to end. */
                      <div className="grant-row" key={grant.department}>
                        <span className="grant-dept">
                          {grant.department}
                          {grant.is_home && <span className="grant-home">home</span>}
                        </span>
                        <select
                          aria-label={`${grant.department} clearance`}
                          value={grant.clearance} disabled={busy}
                          onChange={(event) => setGrant(account, grant.department, event.target.value)}
                        >
                          <option value="viewer">viewer</option><option value="operator">operator</option>
                        </select>
                        {superAdmin && !grant.is_home ? (
                          <button className="link-btn danger" disabled={busy} onClick={() => revokeGrant(account, grant.department)}>
                            Revoke
                          </button>
                        ) : (
                          /* Holds the column open so a home grant's select
                             stays aligned with the revocable ones above it. */
                          <span aria-hidden="true" />
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {superAdmin && available.length > 0 && account.role !== "super_admin" && (
                <div className="grant-add">
                  <h4 className="grant-heading">Grant another department</h4>
                  <div className="grant-add-controls">
                    <select
                      aria-label="Department to grant"
                      value={draft.department}
                      onChange={(event) => setGrantDraft(account.id, "department", event.target.value)}
                    >
                      {available.map((department) => (
                        <option key={department.name} value={department.name}>{department.name}</option>
                      ))}
                    </select>
                    <select
                      aria-label="Clearance to grant"
                      value={draft.clearance}
                      onChange={(event) => setGrantDraft(account.id, "clearance", event.target.value)}
                    >
                      <option value="viewer">viewer</option><option value="operator">operator</option>
                    </select>
                    <button className="secondary" disabled={busy} onClick={() => addGrant(account, draft)}>Add grant</button>
                  </div>
                </div>
              )}
            </article>
          );
        })}
      </div>

      <h3>Access audit</h3>
      <p className="hint">
        {superAdmin
          ? "Every recorded action, newest first."
          : `Actions in ${user.home_department}, plus your own — including any that carry no department, such as sign-ins.`}
      </p>
      <div className="table-scroll"><table>
        <thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Department</th><th>Result</th></tr></thead>
        <tbody>{audit.events.map((event) => (
          <tr key={event.id}>
            <td>{new Date(event.occurred_at).toLocaleString()}</td><td>{event.actor_email ?? "system"}</td>
            <td>{event.action}</td><td>{event.department ?? "—"}</td>
            <td><span className={`badge ${event.result === "success" ? "badge-ok" : "badge-bad"}`}>{event.result}</span></td>
          </tr>
        ))}</tbody>
      </table></div>
      {audit.events.length === 0 && <p className="hint">No audit events recorded yet.</p>}
      {audit.total > AUDIT_PAGE_SIZE && (
        <div className="audit-pager">
          <button
            className="secondary" disabled={auditOffset === 0}
            onClick={() => setAuditOffset((current) => Math.max(0, current - AUDIT_PAGE_SIZE))}
          >Newer</button>
          <span className="hint">
            {auditOffset + 1}–{Math.min(auditOffset + AUDIT_PAGE_SIZE, audit.total)} of {audit.total}
          </span>
          <button
            className="secondary" disabled={auditOffset + AUDIT_PAGE_SIZE >= audit.total}
            onClick={() => setAuditOffset((current) => current + AUDIT_PAGE_SIZE)}
          >Older</button>
        </div>
      )}
    </section>
  );
}
