import { useCallback, useEffect, useRef, useState } from "react";

import { beatAt, liveLinksAt, networkStateAt, phaseAt, stateKey } from "./engine.js";

// How long a clip may fail to produce frames before the show moves on without
// it. A missing or undecodable file must not leave the page stuck on a poster.
const STALL_SECONDS = 2.5;

/** Move a clip to `seconds`; a video that cannot seek yet starts from zero anyway. */
function cue(video, seconds) {
  if (!video) return;
  try {
    video.currentTime = Math.max(0, seconds);
  } catch {
    // not seekable yet
  }
}

/**
 * Drives the show time T and keeps the footage in step with it.
 *
 * While a clip is on screen the video is the clock: T follows its
 * currentTime, so a stalled decode stalls the maps and the graph with it and
 * the three panels can never drift apart. Between clips T runs on wall time.
 *
 * `hold` freezes the show where it is. When the summary has had its time the
 * clock goes back to T=0 and calls `onEnd`, which is where the page decides
 * whether to hold there or play again.
 *
 * `subscribe` is for per-frame consumers (canvas, map layers) and never goes
 * through React. `snapshot` is React state and changes only when something
 * discrete does: the phase, the stop, or a camera's state.
 */
export function useShowClock(schedule, network, videosRef, { hold = false, onEnd } = {}) {
  const timeRef = useRef(0);
  const onEndRef = useRef(onEnd);
  useEffect(() => {
    onEndRef.current = onEnd;
  }, [onEnd]);
  const listenersRef = useRef(new Set());
  const controlRef = useRef({ playing: true, speed: 1, activeClip: null, stall: 0 });
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeedState] = useState(1);
  const [snapshot, setSnapshot] = useState(() => {
    const phase = phaseAt(schedule, 0);
    return { ...phase, beat: 0, ...networkStateAt(schedule, network, 0), stamps: [], links: [], key: "" };
  });

  const subscribe = useCallback((listener) => {
    listenersRef.current.add(listener);
    return () => listenersRef.current.delete(listener);
  }, []);

  const pauseAllVideos = useCallback(() => {
    for (const video of videosRef.current) if (video && !video.paused) video.pause();
  }, [videosRef]);

  useEffect(() => {
    const control = controlRef.current;
    let frameId = 0;
    let lastNow = performance.now();
    let lastKey = null;
    // The wall-clock moment each camera confirmed the plate. Taken from the
    // system clock as it happens, so the times on screen are simply the time;
    // a sighting skipped over by a jump is dated back from now.
    const stamps = schedule.stops.map(() => null);

    function clipAt(T) {
      return schedule.stops.find((stop) => T >= stop.start && T < stop.end) || null;
    }

    function advance(dt) {
      let T = timeRef.current;
      const clip = clipAt(T);
      if (clip) {
        const video = videosRef.current[clip.index];
        if (control.activeClip !== clip.index) {
          pauseAllVideos();
          control.activeClip = clip.index;
          control.stall = 0;
          cue(video, T - clip.start);
        }
        const usable = video && !video.error && video.readyState >= 2;
        if (usable) {
          video.playbackRate = control.speed;
          if (video.paused && !video.ended) video.play().catch(() => {});
          const length = clip.end - clip.start;
          if (video.ended || video.currentTime >= length - 0.05) T = clip.end;
          else T = Math.max(T, clip.start + video.currentTime);
          control.stall = 0;
        } else {
          control.stall += dt;
          if (control.stall > STALL_SECONDS) T = Math.min(clip.end, T + dt * control.speed);
        }
      } else {
        if (control.activeClip !== null) {
          pauseAllVideos();
          control.activeClip = null;
        }
        T += dt * control.speed;
        // When the summary has had its time, go back to the start, with the
        // first camera back on its opening frame. With nothing to say
        // otherwise this simply plays again.
        if (T >= schedule.total) {
          T = 0;
          cue(videosRef.current[0], 0);
          onEndRef.current?.();
        }
      }
      timeRef.current = T;
    }

    function tick(now) {
      const dt = Math.min(0.1, (now - lastNow) / 1000);
      lastNow = now;
      if (control.playing && !hold) advance(dt);

      const T = timeRef.current;
      const phase = phaseAt(schedule, T);
      const beat = beatAt(schedule, phase, T);
      const net = networkStateAt(schedule, network, T);
      const links = liveLinksAt(schedule, T);
      let stamped = false;
      schedule.stops.forEach((stop, i) => {
        if (T >= stop.lock && stamps[i] === null) {
          stamps[i] = Date.now() - ((T - stop.lock) * 1000) / control.speed;
          stamped = true;
        } else if (T < stop.lock && stamps[i] !== null) {
          stamps[i] = null;
          stamped = true;
        }
      });
      const key = `${phase.phase}|${phase.stop}|${beat}|${stateKey(net.states)}|${links.length}`;
      if (key !== lastKey || stamped) {
        lastKey = key;
        setSnapshot({ ...phase, beat, ...net, links, stamps: stamps.slice(), key });
      }
      for (const listener of listenersRef.current) listener(T, dt);
      frameId = requestAnimationFrame(tick);
    }

    frameId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameId);
  }, [schedule, network, videosRef, hold, pauseAllVideos]);

  useEffect(() => {
    if (hold) pauseAllVideos();
  }, [hold, pauseAllVideos]);

  const seek = useCallback(
    (T) => {
      pauseAllVideos();
      controlRef.current.activeClip = null;
      const target = Math.max(0, Math.min(schedule.total - 0.01, T));
      timeRef.current = target;
      // Put the footage where the show time says it is, even while paused:
      // the frame on screen and the boxes drawn over it both come from the
      // video's own time.
      const clip = schedule.stops.find((stop) => target >= stop.start && target < stop.end);
      if (clip) cue(videosRef.current[clip.index], target - clip.start);
    },
    [pauseAllVideos, schedule, videosRef],
  );

  const toggle = useCallback(() => {
    const control = controlRef.current;
    control.playing = !control.playing;
    if (!control.playing) pauseAllVideos();
    setPlaying(control.playing);
  }, [pauseAllVideos]);

  const setSpeed = useCallback((value) => {
    controlRef.current.speed = value;
    setSpeedState(value);
  }, []);

  const restart = useCallback(() => {
    seek(0);
    controlRef.current.playing = true;
    setPlaying(true);
  }, [seek]);

  const jumpToStop = useCallback(
    (index) => {
      const stop = schedule.stops[Math.max(0, Math.min(schedule.stops.length - 1, index))];
      seek(stop.start);
    },
    [schedule, seek],
  );

  return { timeRef, subscribe, snapshot, playing, speed, toggle, setSpeed, restart, seek, jumpToStop };
}
