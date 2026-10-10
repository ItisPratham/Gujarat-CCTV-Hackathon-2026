import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Maximize2, Pause, Play, RotateCcw, SkipBack, SkipForward } from "lucide-react";

import BrandMark from "../../components/BrandMark.jsx";
import { usePageTitle } from "../../hooks/usePageTitle.js";
import { useShowClock } from "./clock.js";
import { buildSchedule } from "./engine.js";
import FeedPanel, { PlateRead } from "./FeedPanel.jsx";
import NetworkMap from "./NetworkMap.jsx";
import { cameraLabel, loadNetwork, saveNetwork } from "./network.js";
import TripMap from "./TripMap.jsx";
import "./wow.css";

const ASSETS = "/wow/";

const STEPS = [
  { title: "A camera reads the plate", detail: "Only where ANPR is on" },
  { title: "It alerts its neighbours", detail: "The cameras one link away" },
  { title: "Only they switch ANPR on", detail: "Everyone else stays idle" },
];

function activeStep(phase) {
  if (phase === "locked") return 1;
  if (phase === "search") return 2;
  if (phase === "watch") return 0;
  return -1;
}

/** One plain sentence for what is happening right now. */
function narrate({ snapshot, schedule, show, network }) {
  const { phase, stop, beat, running } = snapshot;
  const byId = new Map(network.nodes.map((n) => [n.id, n]));
  const timing = schedule.stops[stop];
  const here = cameraLabel(byId.get(timing.nodeId));
  const total = network.nodes.length;
  const idle = total - running;

  if (phase === "intro") {
    return {
      kicker: "Before the first sighting",
      text: `${total} cameras, and only one of them is reading plates.`,
    };
  }
  if (phase === "outro") {
    return {
      kicker: "Journey complete",
      text: `The vehicle was followed the whole way with plate recognition running on about ${schedule.metrics.average.toFixed(1)} of ${total} cameras.`,
    };
  }
  if (phase === "watch") {
    if (stop === 0) {
      return {
        kicker: `${here} · camera 1 of ${show.stops.length}`,
        text: `${here} is reading every plate that passes, looking for ${show.plate}.`,
      };
    }
    const previous = cameraLabel(byId.get(schedule.stops[stop - 1].nodeId));
    return {
      kicker: `${here} · camera ${stop + 1} of ${show.stops.length}`,
      text: `${previous} warned ${here} the vehicle was coming, so it was already reading plates when it arrived.`,
    };
  }
  if (phase === "locked") {
    const count = timing.alerted.length;
    return {
      kicker: `${here} · plate confirmed`,
      text: timing.isLast
        ? `${here} has it. Its ${count} neighbours switch on in case the vehicle keeps going.`
        : `${here} has it. It alerts its ${count} neighbours, and nobody else.`,
    };
  }
  const next = cameraLabel(byId.get(schedule.stops[stop + 1].nodeId));
  if (beat >= 2) {
    return {
      kicker: "Hand-off",
      text: `${next} has the plate. The neighbours that saw nothing switch ANPR off again.`,
    };
  }
  return {
    kicker: "Neighbour search",
    text: `${running} cameras are reading plates. The other ${idle} are doing nothing at all.`,
  };
}

function Journey({ show, schedule, network, snapshot, onJump }) {
  const byId = new Map(network.nodes.map((n) => [n.id, n]));
  return (
    <ol className="wow-journey">
      {show.stops.map((stop, i) => {
        const node = byId.get(schedule.stops[i].nodeId);
        const state = snapshot.states[node.id] || "idle";
        const seen = state === "spotted" || state === "passed";
        const current = snapshot.stop === i && snapshot.phase !== "intro" && snapshot.phase !== "outro";
        return (
          <li key={stop.id} data-state={state} className={current ? "is-current" : ""}>
            <button type="button" onClick={() => onJump(i)} title={`Jump to ${cameraLabel(node)}`}>
              <span className="wow-journey-thumb">
                <img src={ASSETS + (seen ? stop.hit : stop.poster)} alt="" draggable={false} />
                <span className="wow-journey-num">{i + 1}</span>
                {seen && (
                  <span className="wow-journey-read">
                    <PlateRead read={stop.lock.read} target={show.plate} size="sm" />
                  </span>
                )}
              </span>
              <span className="wow-journey-meta">
                <span className="wow-journey-cam">{cameraLabel(node)}</span>
                <span className="wow-journey-wait">
                  {seen
                    ? stop.lock.exact
                      ? "read in full"
                      : `${Math.max(1, show.plate.length - stop.lock.read.length)} char short`
                    : state === "armed"
                      ? "reading"
                      : "idle"}
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

function Show({ show, network, onNetworkChange }) {
  const [editing, setEditing] = useState(() => new URLSearchParams(window.location.search).has("edit"));
  const videosRef = useRef([]);
  const rootRef = useRef(null);
  const schedule = useMemo(() => buildSchedule(show, network), [show, network]);
  const clock = useShowClock(schedule, network, videosRef, { hold: editing });
  const { snapshot, playing, toggle, restart, jumpToStop, seek } = clock;

  // For rehearsing one moment: /live/wow?t=17.5 starts there, &paused holds it.
  const startedRef = useRef(false);
  useEffect(() => {
    // Once only, including under StrictMode's double-run: a second toggle
    // would undo the first.
    if (startedRef.current) return;
    startedRef.current = true;
    const params = new URLSearchParams(window.location.search);
    const at = Number(params.get("t"));
    if (params.has("t") && Number.isFinite(at)) seek(at);
    if (params.has("paused")) toggle();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggleEditing = useCallback(() => {
    setEditing((was) => {
      // Back from the editor the network may be a different shape: start over.
      if (was) restart();
      return !was;
    });
  }, [restart]);

  const fullscreen = useCallback(() => {
    if (document.fullscreenElement) document.exitFullscreen?.();
    else rootRef.current?.requestFullscreen?.().catch(() => {});
  }, []);

  useEffect(() => {
    function onKey(event) {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.target instanceof HTMLElement && /INPUT|TEXTAREA|SELECT/.test(event.target.tagName)) return;
      const key = event.key.toLowerCase();
      if (key === "e") toggleEditing();
      else if (editing) return;
      else if (key === " ") toggle();
      else if (key === "r") restart();
      else if (key === "f") fullscreen();
      else if (key === "arrowright") jumpToStop(snapshot.stop + 1);
      else if (key === "arrowleft") jumpToStop(snapshot.stop - (snapshot.phase === "watch" ? 1 : 0));
      else return;
      event.preventDefault();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editing, toggle, restart, fullscreen, jumpToStop, toggleEditing, snapshot.stop, snapshot.phase]);

  const line = narrate({ snapshot, schedule, show, network });
  const step = activeStep(snapshot.phase);
  const total = network.nodes.length;

  return (
    <div className={`wow${editing ? " is-editing" : ""}`} ref={rootRef} data-phase={snapshot.phase}>
      <header className="wow-top">
        <div className="wow-brand">
          <BrandMark size={30} />
          <div>
            <h1>Cooperative ANPR hand-off</h1>
            <p>Cameras tell their neighbours when to start looking</p>
          </div>
        </div>

        <ol className="wow-steps" aria-label="How it works">
          {STEPS.map((s, i) => (
            <li key={s.title} className={i === step ? "is-active" : ""}>
              <span className="wow-steps-num">{i + 1}</span>
              <span>
                <strong>{s.title}</strong>
                <small>{s.detail}</small>
              </span>
            </li>
          ))}
        </ol>

        <div className="wow-meter" title="Cameras running plate recognition right now">
          <span className="wow-meter-value" key={snapshot.running}>
            {snapshot.running}
          </span>
          <span className="wow-meter-of">
            of {total}
            <small>cameras reading plates</small>
          </span>
        </div>

        <div className="wow-controls">
          <button type="button" className="wow-icon-btn" onClick={() => jumpToStop(snapshot.stop - 1)} title="Previous camera (←)" aria-label="Previous camera">
            <SkipBack size={16} />
          </button>
          <button type="button" className="wow-icon-btn" onClick={toggle} title={playing ? "Pause (space)" : "Play (space)"} aria-label={playing ? "Pause" : "Play"}>
            {playing ? <Pause size={16} /> : <Play size={16} />}
          </button>
          <button type="button" className="wow-icon-btn" onClick={() => jumpToStop(snapshot.stop + 1)} title="Next camera (→)" aria-label="Next camera">
            <SkipForward size={16} />
          </button>
          <button type="button" className="wow-icon-btn" onClick={restart} title="Start again (R)" aria-label="Start again">
            <RotateCcw size={16} />
          </button>
          <button type="button" className="wow-icon-btn" onClick={fullscreen} title="Full screen (F)" aria-label="Full screen">
            <Maximize2 size={16} />
          </button>
        </div>
      </header>

      <div className="wow-main">
        <div className="wow-left">
          <FeedPanel
            show={show}
            schedule={schedule}
            network={network}
            snapshot={snapshot}
            subscribe={clock.subscribe}
            videosRef={videosRef}
          />
          <div className="wow-under">
            <div className="wow-say" key={line.text}>
              <p className="wow-kicker">{line.kicker}</p>
              <p className="wow-say-text">{line.text}</p>
            </div>
            <Journey show={show} schedule={schedule} network={network} snapshot={snapshot} onJump={jumpToStop} />
          </div>
        </div>

        <div className="wow-right">
          <TripMap schedule={schedule} network={network} snapshot={snapshot} subscribe={clock.subscribe} />
          <NetworkMap
            schedule={schedule}
            network={network}
            snapshot={snapshot}
            subscribe={clock.subscribe}
            editing={editing}
            onChange={onNetworkChange}
            onEditToggle={toggleEditing}
          />
        </div>
      </div>

      <footer className="wow-foot">
        <span>Proof of concept</span>
        Recorded clips, replayed. Every box and plate read on screen was produced by this project&apos;s own
        detector and plate reader, run over the clips beforehand ({show.detector}).{" "}
        {network.placeholder
          ? "Camera positions are placeholders."
          : "Only the numbered cameras have footage; the others are stand-ins."}
      </footer>
    </div>
  );
}

function Missing() {
  return (
    <div className="wow wow-missing">
      <div>
        <p className="wow-kicker">Nothing to play yet</p>
        <h1>The footage for this demo has not been baked on this machine</h1>
        <p>
          The clips and their detections are kept out of Git. From <code>multi-object-tracking/</code>, with its
          virtual environment active, run:
        </p>
        <pre>python wow_bake.py --plate &lt;the watched plate&gt;</pre>
        <p>
          It writes to <code>client/public/wow/</code>. Reload this page when it finishes.
        </p>
      </div>
    </div>
  );
}

export default function WowView() {
  usePageTitle("Cooperative ANPR");
  // undefined while loading, null when there is nothing baked to play.
  const [show, setShow] = useState(undefined);
  const [network, setNetwork] = useState(null);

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

  useEffect(() => {
    if (!show) return undefined;
    let cancelled = false;
    loadNetwork(show.stops.length).then((loaded) => {
      if (!cancelled) setNetwork(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [show]);

  const changeNetwork = useCallback((next, options) => {
    if (options?.persist !== false) saveNetwork(next);
    setNetwork(options?.persist === false ? next : { ...next, placeholder: false });
  }, []);

  if (show === null) return <Missing />;
  if (!show || !network) {
    return (
      <div className="wow wow-boot">
        <p className="wow-kicker">Loading the camera network</p>
      </div>
    );
  }
  return <Show show={show} network={network} onNetworkChange={changeNetwork} />;
}
