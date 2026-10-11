import { useEffect } from "react";

import { api } from "../api.js";
import { isSuperAdmin } from "../context/AuthContext.jsx";

// One row per shortcut: `event` is announced on window so Live applies the new
// state and reloads the cameras.
const MODES = {
  KeyD: {
    path: "/admin/demo-mode",
    event: "sentinel:demo-mode",
    pending: (enabled) => (enabled ? "Turning demo mode on…" : "Turning demo mode off…"),
    done: (enabled, status) =>
      enabled ? `Demo mode on — ${status.camera_count} demo cameras on the wall` : "Demo mode disabled — rehearsal cameras and watchlist entry removed",
  },
  KeyG: {
    path: "/admin/government-mode",
    event: "sentinel:government-mode",
    pending: (enabled) => (enabled ? "Turning government mode on…" : "Turning government mode off…"),
    done: (enabled, status) =>
      enabled ? `Government mode on — ${status.camera_ids.length} cameras replaying recordings` : "Government mode off — original streams restored",
  },
};

/**
 * Alt+Shift+D flips demo mode and Alt+Shift+G government mode from anywhere in
 * the console (super admins only; the backend enforces that too, and answers
 * 409 when the other mode is on). `event.code`, not `event.key`: Alt turns the
 * key into a special character on macOS.
 */
export function useModeShortcuts(user, showToast) {
  const allowed = isSuperAdmin(user);
  useEffect(() => {
    if (!allowed) return undefined;
    const busy = new Set();
    async function onKeyDown(event) {
      const mode = MODES[event.code];
      if (!mode || !event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey || event.repeat) return;
      const target = event.target;
      if (target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName)) return;
      event.preventDefault();
      if (busy.has(event.code)) return;
      busy.add(event.code);
      try {
        const enabled = !(await api(mode.path)).enabled;
        showToast(mode.pending(enabled));
        const status = await api(`${mode.path}/toggle`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ enabled }),
        });
        window.dispatchEvent(new CustomEvent(mode.event, { detail: status }));
        showToast(mode.done(enabled, status));
      } catch (error) {
        showToast(error.message);
      } finally {
        busy.delete(event.code);
      }
    }
    // Capture phase on window: no component's handler can stop it first.
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [allowed, showToast]);
}
