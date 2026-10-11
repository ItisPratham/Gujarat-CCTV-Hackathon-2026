import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Maximize2, Pause, Play, RotateCcw, SkipBack, SkipForward } from "lucide-react";

import BrandMark from "../../components/BrandMark.jsx";
import { usePageTitle } from "../../hooks/usePageTitle.js";
import { useShowClock } from "./clock.js";
import { buildSchedule } from "./engine.js";
import FeedPanel, { PlateRead } from "./FeedPanel.jsx";
import NetworkMap from "./NetworkMap.jsx";
import { buildNetwork, cameraLabel, loadShowDraft } from "./network.js";
import { clockText, dateText } from "./time.js";
import { useShow } from "./useShow.js";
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
  if (phase === "search" || phase === "lost") return 2;
  if (phase === "watch") return 0;
  return -1;
}

/** One plain sentence for what is happening right now. */
function narrate({ snapshot, schedule, show, network, watchlisted }) {
  const { phase, stop, beat, running } = snapshot;
  const byId = new Map(network.nodes.map((n) => [n.id, n]));
  const timing = schedule.stops[stop];
  const here = cameraLabel(byId.get(timing.nodeId));
  const total = network.nodes.length;
  const idle = total - running;
  const next = timing.isLast ? null : cameraLabel(byId.get(schedule.stops[stop + 1].nodeId));

  if (phase === "intro") {
    // The first moment after the plate is typed: say that it was taken.
    if (watchlisted && beat === 0) {
      return {
        kicker: "Added to the watchlist",
        text: `${show.plate} is now being looked for.`,
      };
    }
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
    const before = schedule.stops[stop - 1];
    const previous = cameraLabel(byId.get(before.nodeId));
    return {
      kicker: `${here} · camera ${stop + 1} of ${show.stops.length}`,
      text: before.jump
        ? `${here} is ${Math.round(before.gap / 10) * 10} m from ${previous}, on another road. The wider search switched it on in time.`
        : `${previous} warned ${here} the vehicle was coming, so it was already reading plates when it arrived.`,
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
  if (phase === "lost") {
    const decoy = byId.get(timing.decoyNodeId);
    if (beat === 3) {
      return {
        kicker: "Possible match",
        text: `${cameraLabel(decoy)} read ${timing.decoyPlate}, one character off ${show.plate}. Checking it before anyone is alerted.`,
      };
    }
    if (beat === 4) {
      return {
        kicker: "Not the vehicle",
        text: `${timing.decoyPlate} is a different registration. The alert is not raised; the widened search keeps going.`,
      };
    }
    if (beat >= 2) {
      return {
        kicker: "Wider search",
        text: `${running} cameras are now reading plates. The other ${idle} are still idle.`,
      };
    }
    return {
      kicker: "Track lost",
      text:
        beat === 0
          ? `The vehicle is overdue at every camera next to ${here}. The estimate on the map is withdrawn.`
          : "Speed and time since the last sighting give how far it could have gone.",
    };
  }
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

/** The system clock, in the header: the page presents itself in the present. */
function LiveClock() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(id);
  }, []);
  return (
    <div className="wow-clock">
      <span className="wow-clock-time">{clockText(now)}</span>
      <span className="wow-clock-date">{dateText(now)}</span>
    </div>
  );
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
                  {seen ? clockText(snapshot.stamps[i]) : state === "armed" ? "reading" : "idle"}
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

/** Capitals only, no spaces or hyphens: "gj-14 s 5619" is the same plate as "GJ14S5619". */
function normalisePlate(text) {
  return text.toUpperCase().replace(/[\s-]/g, "");
}

/**
 * Where the page waits: over the dimmed page, held at T=0, until it is told
 * which plate to look for. The footage was read for one plate, so any other
 * is turned away honestly rather than played as if it had been found.
 */
function WatchlistCard({ plate, onMatch }) {
  const [value, setValue] = useState("");
  const [message, setMessage] = useState("");

  function submit(event) {
    event.preventDefault();
    const entered = normalisePlate(value);
    if (entered === plate) onMatch();
    else setMessage(entered ? `No camera in this footage has seen ${entered}.` : "Type the registration number to look for.");
  }

  return (
    <div className="wow-gate">
      <form className="wow-gate-card" role="dialog" aria-modal="true" aria-labelledby="wow-gate-title" onSubmit={submit}>
        <p className="wow-kicker">Watchlist</p>
        <h2 id="wow-gate-title">Which vehicle are we looking for?</h2>
        <input
          type="text"
          value={value}
          onChange={(event) => {
            setValue(event.target.value.toUpperCase());
            setMessage("");
          }}
          maxLength={12}
          placeholder="Registration number"
          aria-label="Registration number"
          aria-invalid={Boolean(message)}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          autoFocus
        />
        <p className="wow-gate-note" role="alert">
          {message}
        </p>
        <button type="submit" className="wow-gate-go">
          Start tracking
        </button>
      </form>
    </div>
  );
}

/** ?t=<seconds> is a rehearsal: it skips the watchlist card and starts there. */
function rehearsalAt() {
  const params = new URLSearchParams(window.location.search);
  const at = Number(params.get("t"));
  return params.has("t") && Number.isFinite(at) ? at : null;
}

function Show({ show, network }) {
  const videosRef = useRef([]);
  const rootRef = useRef(null);
  const schedule = useMemo(() => buildSchedule(show, network), [show, network]);
  // Held at T=0 behind the watchlist card until the plate is typed. A
  // rehearsal (?t=) goes straight in; the summary ending, or R, comes back.
  const [started, setStarted] = useState(() => rehearsalAt() !== null);
  const [watchlisted, setWatchlisted] = useState(false);
  const backToCard = useCallback(() => {
    setStarted(false);
    setWatchlisted(false);
  }, []);
  const clock = useShowClock(schedule, network, videosRef, { hold: !started, onEnd: backToCard });
  const { snapshot, playing, toggle, jumpToStop, seek, restart: rewind } = clock;
  const restart = useCallback(() => {
    rewind();
    backToCard();
  }, [rewind, backToCard]);
  // The vehicle map from above, as imagery; M swaps it for the street map.
  const [satellite, setSatellite] = useState(true);

  // For rehearsing one moment: /live/wow?t=17.5 starts there, &paused holds it.
  const startedRef = useRef(false);
  useEffect(() => {
    // Once only, including under StrictMode's double-run: a second toggle
    // would undo the first.
    if (startedRef.current) return;
    startedRef.current = true;
    const at = rehearsalAt();
    if (at === null) return;
    seek(at);
    if (new URLSearchParams(window.location.search).has("paused")) toggle();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fullscreen = useCallback(() => {
    if (document.fullscreenElement) document.exitFullscreen?.();
    else rootRef.current?.requestFullscreen?.().catch(() => {});
  }, []);

  useEffect(() => {
    function onKey(event) {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.target instanceof HTMLElement && /INPUT|TEXTAREA|SELECT/.test(event.target.tagName)) return;
      // Nothing to control while the page is waiting for a plate.
      if (!started) return;
      const key = event.key.toLowerCase();
      if (key === " ") toggle();
      else if (key === "r") restart();
      else if (key === "f") fullscreen();
      else if (key === "m") setSatellite((on) => !on);
      else if (key === "arrowright") jumpToStop(snapshot.stop + 1);
      else if (key === "arrowleft") jumpToStop(snapshot.stop - (snapshot.phase === "watch" ? 1 : 0));
      else return;
      event.preventDefault();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [started, toggle, restart, fullscreen, jumpToStop, snapshot.stop, snapshot.phase]);

  const line = narrate({ snapshot, schedule, show, network, watchlisted });
  const step = activeStep(snapshot.phase);
  const total = network.nodes.length;

  return (
    <div className="wow" ref={rootRef} data-phase={snapshot.phase}>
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

        <LiveClock />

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
          <TripMap schedule={schedule} network={network} snapshot={snapshot} subscribe={clock.subscribe} satellite={satellite} />
          <NetworkMap schedule={schedule} network={network} snapshot={snapshot} subscribe={clock.subscribe} />
        </div>
      </div>

      {!started && (
        <WatchlistCard
          plate={show.plate}
          onMatch={() => {
            setWatchlisted(true);
            setStarted(true);
          }}
        />
      )}
    </div>
  );
}

function Missing() {
  return (
    <div className="wow wow-missing">
      <div>
        <p className="wow-kicker">Nothing to play yet</p>
        <h1>The footage for this demo is not on this machine</h1>
        <p>
          The clips and their detections are kept out of Git, in <code>client/public/wow/</code>. There are two ways
          to get them. Reload this page after either.
        </p>
        <p>
          <strong>Copy the folder.</strong> Ask whoever has the demo running for their{" "}
          <code>client/public/wow/</code> folder and put it in the same place here. Nothing else is needed.
        </p>
        <p>
          <strong>Or bake it</strong> from the source clips in <code>recorded-streams/newly_purpose_extra/</code>. From{" "}
          <code>multi-object-tracking/</code>, with its virtual environment active:
        </p>
        <pre>python wow_bake.py --plate &lt;the watched plate&gt;</pre>
      </div>
    </div>
  );
}

export default function WowView() {
  usePageTitle("Cooperative ANPR");
  const show = useShow();
  const [network, setNetwork] = useState(null);

  useEffect(() => {
    if (!show) return undefined;
    let cancelled = false;
    loadShowDraft(show.stops.length).then((draft) => {
      if (!cancelled) setNetwork(buildNetwork(draft));
    });
    return () => {
      cancelled = true;
    };
  }, [show]);

  if (show === null) return <Missing />;
  if (!show || !network) {
    return (
      <div className="wow wow-boot">
        <p className="wow-kicker">Loading the camera network</p>
      </div>
    );
  }
  return <Show show={show} network={network} />;
}
