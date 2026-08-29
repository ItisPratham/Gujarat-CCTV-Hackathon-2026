import { useEffect } from "react";
import Hls from "hls.js";

/**
 * Attaches hls.js to a <video> element for `src`, and tears it down whenever
 * `src` changes (including to null/undefined) or the component unmounts.
 * `hls.destroy()` on cleanup is mandatory, not tidiness: a leaked instance
 * holds a gateway connection open, and GOV-ING-012 counts every connection
 * as a stream copy. Passing `src=null` (e.g. a tile scrolling out of view,
 * or the concurrency cap being reached) tears the player down through this
 * same path -- LiveView controls mount/unmount purely by flipping the `src`
 * this hook receives, nothing else needed here.
 *
 * Native HLS (Safari) falls back to setting video.src directly since hls.js
 * only implements Media Source Extensions playback.
 */
export function useHlsPlayer(src, videoRef, onHlsReady) {
  useEffect(() => {
    const video = videoRef.current;
    if (!src || !video) return undefined;

    if (Hls.isSupported()) {
      const hls = new Hls({
        lowLatencyMode: true,
        maxBufferLength: 10,
        liveSyncDurationCount: 3,
        manifestLoadingMaxRetry: 4,
        manifestLoadingRetryDelay: 2000, // backoff per GOV-ING-006
        manifestLoadingMaxRetryTimeout: 30000,
      });
      hls.loadSource(src);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (!video.duration) return;
        video.currentTime = Math.max(0, video.duration - 6);
        video.play().catch(() => {});
      });
      // Callers that need the instance for something read-only (FocusedPlayer
      // polling .latency for the honest live-lag indicator) get it here; the
      // hook still owns creation/destruction either way.
      if (onHlsReady) onHlsReady(hls);
      return () => hls.destroy();
    }

    if (video.canPlayType("application/vnd.apple.mpegurl")) {
      video.src = src;
      video.play().catch(() => {});
      return () => {
        video.removeAttribute("src");
        video.load();
      };
    }

    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src]);
}
