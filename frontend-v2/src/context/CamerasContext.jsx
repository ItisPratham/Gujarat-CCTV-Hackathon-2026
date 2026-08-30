import { createContext, useCallback, useContext, useEffect, useState } from "react";

import { api } from "../api.js";

const CamerasCtx = createContext(null);

/**
 * Camera list, fetched once at app load and re-fetched on demand after a
 * mutation (create/edit/bulk-import/sync). Shared by Registry and Live --
 * both need the same list and neither should run its own polling loop for
 * what is largely static data.
 *
 * `loaded` is tracked separately from `loading` because they answer
 * different questions. `loading` is "a request is in flight" and goes true
 * again on every manual refresh; `loaded` is "this client has successfully
 * read the registry at least once" and never goes back. Views need the
 * second one to tell an empty registry from an unread one -- rendering
 * "no cameras" during the very first fetch is a lie, and rendering the
 * loading sequence again on every re-sync is a flicker.
 */
export function CamerasProvider({ children }) {
  const [cameras, setCameras] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setCameras(await api("/cameras"));
      setLoaded(true);
      setError(null);
    } catch (e) {
      // Recorded rather than thrown. A failed registry read is usually the
      // backend being down, and the loading sequence needs to say so
      // instead of spinning forever -- but every existing caller treats
      // `refresh` as fire-and-forget (`onSaved={refresh}`), so rejecting
      // here would turn one dead fetch into an unhandled rejection.
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return (
    <CamerasCtx.Provider value={{ cameras, loading, loaded, error, refresh }}>
      {children}
    </CamerasCtx.Provider>
  );
}

export function useCameras() {
  const ctx = useContext(CamerasCtx);
  if (!ctx) throw new Error("useCameras must be used within a CamerasProvider");
  return ctx;
}
