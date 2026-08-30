import { useEffect, useRef, useState } from "react";
import { RefreshCw, Signal, VideoOff } from "lucide-react";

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
  const [hasFrame, setHasFrame] = useState(false);

  const { reconnects, stalled } = useHlsPlayer(
    camera?.hls_url ? (viewer) => hlsProxyUrl(camera, viewer) : null,
    videoRef,
    (hls) => {
      hlsRef.current = hls;
    },
  );

  useEffect(() => {
    setHasFrame(false);
  }, [camera?.camera_id]);

  useEffect(() => {
    if (!camera?.hls_url) {
      setLatency(null);
      return undefined;
    }
    const interval = setInterval(() => {
      const l = hlsRef.current?.latency;
      if (typeof l === "number" && Number.isFinite(l)) setLatency(l);
    }, 1000);
    return () => clearInterval(interval);
  }, [camera?.hls_url]);

  if (!camera) {
    return (
      <div className="focused-player empty">
        <VideoOff size={22} strokeWidth={1.5} aria-hidden="true" />
        <span>Select a camera to focus it.</span>
      </div>
    );
  }

  if (!camera.hls_url) {
    return (
      <div className="focused-player empty">
        <VideoOff size={22} strokeWidth={1.5} aria-hidden="true" />
        <span>{camera.name} has no stream endpoint — there is nothing to play.</span>
      </div>
    );
  }

  return (
    <div className="focused-player">
      {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
      <video
        ref={videoRef}
        muted
        playsInline
        autoPlay
        onLoadedData={() => setHasFrame(true)}
        onPlaying={() => setHasFrame(true)}
      />

      {!hasFrame && !stalled && <span className="tile-connecting" aria-hidden="true" />}

      <div className="player-overlay-tr">
        {!hasFrame && !stalled && <span className="live-lag-indicator">connecting…</span>}
        {hasFrame && latency != null && !stalled && (
          <span className="live-lag-indicator" title="Distance behind the live edge, reported by the player">
            <Signal size={11} strokeWidth={2.4} aria-hidden="true" />
            live −{latency.toFixed(0)}s
          </span>
        )}
        {stalled && (
          <span className="live-lag-indicator reconnecting">
            <RefreshCw size={11} strokeWidth={2.4} aria-hidden="true" />
            reconnecting…
          </span>
        )}
      </div>

      {/* Reconnects are shown rather than hidden: this gateway expires a
          session every ~15-35s, so a long-running player genuinely is a
          series of sessions, and presenting it as one unbroken feed would
          misrepresent what the operator is watching. */}
      {reconnects > 0 && (
        <div className="player-overlay-tl">
          <span
            className="reconnect-count"
            title="The gateway expires a session every 15-35s; each of these is a fresh one."
          >
            {reconnects} reconnect{reconnects === 1 ? "" : "s"}
          </span>
        </div>
      )}
    </div>
  );
}
