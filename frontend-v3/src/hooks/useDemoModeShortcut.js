import { useEffect } from "react";

import { api } from "../api.js";
import { isSuperAdmin } from "../context/AuthContext.jsx";

/**
 * Alt+Shift+D flips demo mode from anywhere in the console (super admins
 * only; the backend enforces that too). `event.code`, not `event.key`: Alt
 * turns the key into a special character on macOS.
 */
export function useDemoModeShortcut(user, showToast) {
  const allowed = isSuperAdmin(user);
  useEffect(() => {
    if (!allowed) return undefined;
    let busy = false;
    async function onKeyDown(event) {
      if (event.code !== "KeyD" || !event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey || event.repeat) return;
      const target = event.target;
      if (target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName)) return;
      event.preventDefault();
      if (busy) return;
      busy = true;
      try {
        const enabled = !(await api("/admin/demo-mode")).enabled;
        showToast(enabled ? "Turning demo mode on…" : "Turning demo mode off…");
        const status = await api("/admin/demo-mode/toggle", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ enabled }),
        });
        // Live listens for this to apply the new state and reload the cameras.
        window.dispatchEvent(new CustomEvent("sentinel:demo-mode", { detail: status }));
        showToast(enabled ? `Demo mode on — ${status.camera_count} demo cameras on the wall` : "Demo mode disabled — rehearsal cameras and watchlist entry removed");
      } catch (error) {
        showToast(error.message);
      } finally {
        busy = false;
      }
    }
    // Capture phase on window: no component's handler can stop it first.
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [allowed, showToast]);
}
