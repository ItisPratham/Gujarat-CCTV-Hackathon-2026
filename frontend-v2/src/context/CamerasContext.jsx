import { createContext, useCallback, useContext, useEffect, useState } from "react";

import { api } from "../api.js";

const CamerasCtx = createContext(null);

/**
 * Camera list, fetched once at app load and re-fetched on demand after a
 * mutation (create/edit/bulk-import/sync). Shared by Registry and, later,
 * Live -- both need the same list and neither should each run their own
 * polling loop for what is largely static data.
 */
export function CamerasProvider({ children }) {
  const [cameras, setCameras] = useState([]);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setCameras(await api("/cameras"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return <CamerasCtx.Provider value={{ cameras, loading, refresh }}>{children}</CamerasCtx.Provider>;
}

export function useCameras() {
  const ctx = useContext(CamerasCtx);
  if (!ctx) throw new Error("useCameras must be used within a CamerasProvider");
  return ctx;
}
