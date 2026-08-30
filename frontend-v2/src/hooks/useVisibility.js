import { useEffect, useRef, useState } from "react";

/**
 * IntersectionObserver wrapper: returns [ref, isVisible]. Attach `ref` to the
 * element to watch. Used by CameraTile so a tile's player only mounts while
 * it's actually scrolled into view (LiveView combines this with the global
 * concurrency cap -- see LiveView.jsx).
 *
 * The default `rootMargin` deliberately extends well past the viewport: a
 * tile only just off-screen still counts as visible. Without that margin,
 * scrolling down a row and back up tears down a player that was fine a
 * second ago, and re-attaching hls.js costs a fresh manifest fetch plus
 * several seconds of re-buffering -- which reads as the feed breaking on
 * every scroll. LiveView's LRU retention handles the rest.
 */
export function useVisibility(options = { threshold: 0.01, rootMargin: "800px 0px" }) {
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
