import { useEffect, useRef, useState } from "react";
import { Maximize2, VideoOff } from "lucide-react";

import { hlsProxyUrl } from "../../api.js";
import { useHlsPlayer } from "../../hooks/useHlsPlayer.js";
import { useVisibility } from "../../hooks/useVisibility.js";

/**
 * One camera on the wall.
 *
 * `active` (decided by LiveView, combining viewport visibility with the
 * global concurrency cap) is the only thing that mounts or unmounts this
 * tile's player -- passing null to useHlsPlayer tears it down, never just
 * pauses it, because a paused player still holds its connection open.
 *
 * The tile is a real <button>. It was a div with an onClick, which meant
 * the entire camera wall was unreachable by keyboard and invisible to
 * assistive tech: thirty controls that only a mouse could operate. All of
 * its chrome is therefore built from spans rather than divs, so the markup
 * stays valid inside a button.
 *
 * It distinguishes four non-playing states, because they have four
 * different causes and conflating them is what made a healthy paused tile
 * look identical to a broken one:
 *   - no stream endpoint at all (a registry fact, not a failure)
 *   - deliberately paused so the focused view gets the connection budget
 *   - waiting for a slot under the concurrency cap
 *   - connecting: a player is attached but no frame has arrived yet
 */
export default function CameraTile({ camera, active, paused, onFocus, onVisibilityChange }) {
  const videoRef = useRef(null);
  const [visRef, visible] = useVisibility();
  const [hasFrame, setHasFrame] = useState(false);

  useEffect(() => {
    onVisibilityChange(camera.camera_id, visible);
    return () => onVisibilityChange(camera.camera_id, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, camera.camera_id]);

  // A tile losing its slot has to forget that it ever had a picture, or the
  // next time it is promoted it renders "playing" chrome over a black
  // element for the several seconds hls.js takes to rebuild.
  useEffect(() => {
    if (!active) setHasFrame(false);
  }, [active]);

  const { stalled } = useHlsPlayer(
    active ? (viewer) => hlsProxyUrl(camera, viewer) : null,
    videoRef,
  );

  const live = camera.is_live === true;

  if (!camera.hls_url) {
    return (
      <div ref={visRef} className="camera-tile" data-empty="true">
        <span className="tile-placeholder">
          <VideoOff size={18} strokeWidth={1.6} className="tile-placeholder-icon" aria-hidden="true" />
          <span className="tile-placeholder-label">No stream endpoint</span>
        </span>
        <span className="tile-bottom">
          <span className="tile-name">{camera.name}</span>
          <span className="tile-pill tile-pill-bad">no feed</span>
        </span>
      </div>
    );
  }

  return (
    <button
      ref={visRef}
      type="button"
      className="camera-tile"
      data-live={live || undefined}
      onClick={() => onFocus(camera.camera_id)}
      aria-label={`Focus camera ${camera.name}${camera.location_text ? `, ${camera.location_text}` : ""}`}
    >
      {active ? (
        <>
          {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
          <video
            ref={videoRef}
            muted
            playsInline
            autoPlay
            onLoadedData={() => setHasFrame(true)}
            onPlaying={() => setHasFrame(true)}
          />
          {/* The shimmer sits over the video element rather than replacing
              it: the element must stay mounted for hls.js to attach to. */}
          {!hasFrame && !stalled && <span className="tile-connecting" aria-hidden="true" />}
        </>
      ) : (
        <span className="tile-placeholder">
          <span className="tile-placeholder-label">
            {paused
              ? "Paused — focused view has the budget"
              : visible
                ? "Waiting for a free stream slot…"
                : ""}
          </span>
        </span>
      )}

      <span className="tile-top">
        <span>
          {active && hasFrame && !stalled && (
            <span className="tile-pill tile-pill-live">
              <span className="live-dot live-dot-animated" /> live
            </span>
          )}
          {active && !hasFrame && !stalled && <span className="tile-pill">connecting…</span>}
          {stalled && <span className="tile-pill tile-pill-warn">reconnecting…</span>}
        </span>
      </span>

      <span className="tile-hover-hint" aria-hidden="true">
        <span>
          <Maximize2 size={13} strokeWidth={2} /> Focus
        </span>
      </span>

      <span className="tile-bottom">
        <span className="tile-name">{camera.name}</span>
        {camera.anpr_viable === false && (
          <span className="tile-pill tile-pill-bad" title="This camera cannot read plates">
            no plates
          </span>
        )}
        {camera.anpr_viable === true && <span className="tile-pill tile-pill-live">anpr</span>}
        {camera.is_live === false && <span className="tile-pill tile-pill-bad">offline</span>}
      </span>
    </button>
  );
}
