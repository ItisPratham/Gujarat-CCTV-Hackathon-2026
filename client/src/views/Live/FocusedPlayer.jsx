import { useEffect, useRef, useState } from "react";

import { hlsProxyUrl } from "../../api.js";
import { useHlsPlayer } from "../../hooks/useHlsPlayer.js";
import { useWebRtcPlayer } from "../../hooks/useWebRtcPlayer.js";
import { getPoster, usePosterCapture } from "../../lib/posters.js";

/**
 * Latency here is inherent to HLS (6-15s, driven by segment duration) and
 * buffering doesn't fix it -- more buffer makes it worse. Rather than
 * fighting it, hls.js's own `.latency` estimate (distance from the live
 * edge) is surfaced directly: honest, pre-empts the obvious question, costs
 * nothing. The sandbox serves recorded footage, so nothing here is
 * time-critical.
 *
 * Transport selection: WebRTC (a local MediaMTX relay -- see
 * backend/app/pipeline/webrtc_relay.py) is tried first; a failure (offer
 * refused, no frame decoded, feed stopped, connection dropped) falls back to
 * the HLS path below. The two never run at once. This player was HLS-only for
 * a while, because a source with no WebRTC stalled through a negotiation
 * timeout first. The backend relay now serves any RTSP or HLS source over
 * WHEP and fails at once for a source it remembers as refused, so the attempt
 * is back, as in frontend-v3.
 *
 * That memory lasts two minutes, so the fallback badge is a button: it asks
 * for one real attempt (?retry=1) and lands back on HLS if that fails too.
 */
export default function FocusedPlayer({ camera, onLatency }) {
  const videoRef = useRef(null);
  const hlsRef = useRef(null);
  const [latency, setLatency] = useState(null);
  const [transport, setTransport] = useState("webrtc");
  const [attempt, setAttempt] = useState(0);
  // Whether the <video> is actually presenting frames, from the element's own
  // events.
  const [playing, setPlaying] = useState(false);
  useEffect(() => setPlaying(false), [camera?.camera_id]);
  usePosterCapture(videoRef, camera?.camera_id, playing);
  const poster = camera ? getPoster(camera.camera_id) : null;

  useEffect(() => {
    setTransport(camera?.webrtc_preview_available ? "webrtc" : "hls");
    setAttempt(0);
  }, [camera?.camera_id, camera?.webrtc_preview_available]);

  // focused=true sends ?focus=1: at the relay cap this player gets a relay
  // ahead of a wall tile.
  const { failed: webrtcFailed } = useWebRtcPlayer(
    transport === "webrtc" ? camera : null,
    videoRef,
    attempt,
    true,
  );

  useEffect(() => {
    if (webrtcFailed) setTransport(camera?.stream_available ? "hls" : "unavailable");
  }, [webrtcFailed, camera?.stream_available]);

  const { reconnects, stalled, playbackState } = useHlsPlayer(
    transport === "hls" && camera?.stream_available ? (viewer) => hlsProxyUrl(camera, viewer) : null,
    videoRef,
    (hls) => {
      hlsRef.current = hls;
    },
  );

  // `onLatency` reports hls.js's live-edge estimate outward so the detector's
  // own "behind live" reading can be shown against the player's. WebRTC has no
  // such estimate, so the reading is withdrawn while it plays.
  useEffect(() => {
    if (transport !== "hls") {
      setLatency(null);
      onLatency?.(null);
      return undefined;
    }
    const interval = setInterval(() => {
      const l = hlsRef.current?.latency;
      if (typeof l === "number" && Number.isFinite(l)) {
        setLatency(l);
        onLatency?.(l);
      }
    }, 1000);
    return () => clearInterval(interval);
  }, [transport, onLatency]);

  if (!camera) {
    return <div className="focused-player empty">Select a camera to focus it.</div>;
  }

  if (!camera.webrtc_preview_available && !camera.stream_available) {
    return <div className="focused-player empty">{camera.name} has no RTSP or HLS preview source.</div>;
  }

  if (transport === "unavailable") {
    return (
      <div className="focused-player empty">
        WebRTC could not connect to this RTSP-only source, and no HLS fallback is configured.
      </div>
    );
  }

  return (
    <div className="focused-player">
      {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
      {/* The camera's last still, held under the player until it presents a
          frame, so opening a camera never flashes black while HLS buffers its
          first segment. */}
      {poster && !playing && <img className="focused-player-poster" src={poster.url} alt="" aria-hidden="true" />}
      <video
        ref={videoRef}
        muted
        playsInline
        autoPlay
        onPlaying={() => setPlaying(true)}
        onWaiting={() => setPlaying(false)}
        onEmptied={() => setPlaying(false)}
      />
      {transport === "hls" && camera.webrtc_preview_available ? (
        <button
          type="button"
          className="transport-indicator fallback"
          title="Try WebRTC again"
          onClick={() => {
            setAttempt((n) => n + 1);
            setTransport("webrtc");
          }}
        >
          hls (fallback)
        </button>
      ) : (
        <div className="transport-indicator">{transport}</div>
      )}
      {transport === "hls" && latency != null && !stalled && (
        <div className="live-lag-indicator">live −{latency.toFixed(0)}s</div>
      )}
      {(transport === "webrtc" ? !playing : playbackState === "connecting") && (
        <div className="live-lag-indicator reconnecting">connecting…</div>
      )}
      {transport === "hls" && stalled && <div className="live-lag-indicator reconnecting">reconnecting…</div>}
      {/* Reconnects are shown rather than hidden: this gateway expires a
          session every ~15-35s, so a long-running player genuinely is a
          series of sessions, and presenting it as one unbroken feed would
          misrepresent what the operator is watching. */}
      {transport === "hls" && reconnects > 0 && (
        <div className="reconnect-count">{reconnects} reconnect{reconnects === 1 ? "" : "s"}</div>
      )}
    </div>
  );
}
