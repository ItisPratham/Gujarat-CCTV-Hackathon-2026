import { useEffect, useState } from "react";

const ASSETS = "/wow/";

/** show.json: the baked clips and detections. undefined while loading, null when there are none. */
export function useShow() {
  const [show, setShow] = useState(undefined);
  useEffect(() => {
    let cancelled = false;
    fetch(`${ASSETS}show.json`, { cache: "no-store" })
      .then((response) => {
        // The dev server answers an unknown path with index.html and a 200.
        const isJson = (response.headers.get("content-type") || "").includes("json");
        return response.ok && isJson ? response.json() : null;
      })
      .then((data) => {
        if (!cancelled) setShow(data && Array.isArray(data.stops) && data.stops.length > 1 ? data : null);
      })
      .catch(() => {
        if (!cancelled) setShow(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return show;
}
