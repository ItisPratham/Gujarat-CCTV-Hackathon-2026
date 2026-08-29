import { useEffect, useRef, useState } from "react";

/**
 * IntersectionObserver wrapper: returns [ref, isVisible]. Attach `ref` to the
 * element to watch. Used by CameraTile so a tile's player only mounts while
 * it's actually scrolled into view (LiveView combines this with the global
 * concurrency cap -- see LiveView.jsx).
 */
export function useVisibility(options) {
  const ref = useRef(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), options);
    observer.observe(el);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return [ref, visible];
}
