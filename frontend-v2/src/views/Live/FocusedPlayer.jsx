import { useEffect, useRef, useState } from "react";

import { hlsProxyUrl } from "../../api.js";
import { useHlsPlayer } from "../../hooks/useHlsPlayer.js";

/**
 * Latency here is inherent to HLS (6-15s, driven by segment duration) and
 * buffering doesn't fix it -- more buffer makes it worse. Rather than
 * fighting it, hls.js's own `.latency` estimate (distance from the live
 * edge) is surfaced directly: honest, pre-empts the obvious question, costs
 * nothing. The sandbox serves recorded footage, so nothing here is
 * time-critical.
 */
export default function FocusedPlayer({ camera }) {
  const videoRef = useRef(null);
  const hlsRef = useRef(null);
  const [latency, setLatency] = useState(null);

  const { reconnects, stalled } = useHlsPlayer(
    camera?.stream_available ? (viewer) => hlsProxyUrl(camera, viewer) : null,
    videoRef,
    (hls) => {
      hlsRef.current = hls;
    },
  );

  useEffect(() => {
    if (!camera?.stream_available) {
      setLatency(null);
      return undefined;
    }
    const interval = setInterval(() => {
      const l = hlsRef.current?.latency;
      if (typeof l === "number" && Number.isFinite(l)) setLatency(l);
    }, 1000);
    return () => clearInterval(interval);
  }, [camera?.stream_available]);

  if (!camera) {
    return <div className="focused-player empty">Select a camera to focus it.</div>;
  }

  if (!camera.stream_available) {
    return <div className="focused-player empty">{camera.name} has no stream URL — nothing to play.</div>;
  }

  return (
    <div className="focused-player">
      {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
      <video ref={videoRef} muted playsInline autoPlay />
      {latency != null && !stalled && <div className="live-lag-indicator">live −{latency.toFixed(0)}s</div>}
      {stalled && <div className="live-lag-indicator reconnecting">reconnecting…</div>}
      {/* Reconnects are shown rather than hidden: this gateway expires a
          session every ~15-35s, so a long-running player genuinely is a
          series of sessions, and presenting it as one unbroken feed would
          misrepresent what the operator is watching. */}
      {reconnects > 0 && <div className="reconnect-count">{reconnects} reconnect{reconnects === 1 ? "" : "s"}</div>}
    </div>
  );
}
