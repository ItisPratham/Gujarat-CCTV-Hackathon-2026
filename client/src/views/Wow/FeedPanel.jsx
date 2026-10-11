import { useEffect, useLayoutEffect, useMemo, useRef } from "react";

import { searchTiles } from "./engine.js";
import { cameraLabel } from "./network.js";
import { clockText, dateText } from "./time.js";

const ASSETS = "/wow/";
const AMBER = "hsl(38 92% 60%)";
const GREEN = "hsl(152 70% 54%)";

/** The watched plate, with what was actually read marked character by character. */
export function PlateRead({ read, target, size = "md" }) {
  const cells = useMemo(() => {
    if (read === target) return [...target].map((ch) => ({ ch, kind: "ok" }));
    if (read.length < target.length && target.startsWith(read)) {
      return [...target].map((ch, i) => (i < read.length ? { ch, kind: "ok" } : { ch: "", kind: "missing" }));
    }
    if (read.length === target.length) {
      return [...read].map((ch, i) => ({ ch, kind: ch === target[i] ? "ok" : "differs" }));
    }
    return [...read].map((ch) => ({ ch, kind: "ok" }));
  }, [read, target]);
  return (
    <span className={`wow-plate wow-plate-${size}`} aria-label={`Plate read as ${read}`}>
      {cells.map((cell, i) => (
        <span key={i} className={`wow-plate-cell is-${cell.kind}`}>
          {cell.ch}
        </span>
      ))}
    </span>
  );
}

function lastReadBefore(reads, frame) {
  let lo = 0;
  let hi = reads.length - 1;
  let found = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (reads[mid][0] <= frame) {
      found = reads[mid];
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

function brackets(ctx, x, y, w, h, arm) {
  ctx.beginPath();
  ctx.moveTo(x, y + arm);
  ctx.lineTo(x, y);
  ctx.lineTo(x + arm, y);
  ctx.moveTo(x + w - arm, y);
  ctx.lineTo(x + w, y);
  ctx.lineTo(x + w, y + arm);
  ctx.moveTo(x + w, y + h - arm);
  ctx.lineTo(x + w, y + h);
  ctx.lineTo(x + w - arm, y + h);
  ctx.moveTo(x + arm, y + h);
  ctx.lineTo(x, y + h);
  ctx.lineTo(x, y + h - arm);
  ctx.stroke();
}

function drawFrame(ctx, width, height, dpr, stop, frame, sinceLock) {
  ctx.clearRect(0, 0, width, height);

  // Everything else the detector found: boxed, and deliberately quiet. The
  // point is that the camera looks at all of it and matches one.
  ctx.lineWidth = dpr;
  ctx.strokeStyle = "rgba(235, 228, 214, 0.26)";
  for (const [x, y, w, h] of stop.others[frame] || []) {
    ctx.strokeRect(x * width, y * height, w * width, h * height);
  }

  const box = stop.track[frame];
  if (!box) return;
  const locked = sinceLock >= 0;
  const colour = locked ? GREEN : AMBER;
  let [x, y, w, h] = [box[0] * width, box[1] * height, box[2] * width, box[3] * height];

  // The lock: brackets close in over a third of a second, one ring goes out.
  if (locked && sinceLock < 0.7) {
    const p = sinceLock / 0.7;
    const ease = 1 - (1 - p) ** 3;
    const grow = 0.16 * (1 - Math.min(1, sinceLock / 0.33)) ** 2;
    ctx.strokeStyle = `hsla(152, 70%, 60%, ${0.75 * (1 - ease)})`;
    ctx.lineWidth = 2 * dpr;
    const spread = 46 * dpr * ease;
    ctx.strokeRect(x - spread, y - spread, w + spread * 2, h + spread * 2);
    x -= (w * grow) / 2;
    y -= (h * grow) / 2;
    w *= 1 + grow;
    h *= 1 + grow;
  }

  ctx.strokeStyle = locked ? "hsla(152, 70%, 54%, 0.5)" : "hsla(38, 92%, 60%, 0.34)";
  ctx.lineWidth = dpr;
  ctx.strokeRect(x, y, w, h);

  ctx.strokeStyle = colour;
  ctx.lineWidth = 3 * dpr;
  ctx.lineCap = "square";
  ctx.shadowColor = colour;
  ctx.shadowBlur = 10 * dpr;
  brackets(ctx, x, y, w, h, Math.max(9 * dpr, Math.min(44 * dpr, Math.min(w, h) * 0.22)));
  ctx.shadowBlur = 0;

  const plate = stop.plateBox[frame];
  if (plate) {
    const [px, py, pw, ph] = [plate[0] * width, plate[1] * height, plate[2] * width, plate[3] * height];
    ctx.fillStyle = locked ? "hsla(152, 70%, 54%, 0.2)" : "hsla(38, 92%, 60%, 0.14)";
    ctx.fillRect(px, py, pw, ph);
    ctx.strokeStyle = colour;
    ctx.lineWidth = 1.5 * dpr;
    ctx.strokeRect(px, py, pw, ph);
  }
}

function SearchMosaic({ show, schedule, network, snapshot, stageRef }) {
  const gridRef = useRef(null);
  const { stop: stopIndex, beat } = snapshot;
  const origin = schedule.stops[stopIndex];
  const { tiles, total } = useMemo(() => {
    const byId = new Map(network.nodes.map((n) => [n.id, n]));
    const seeds = network.nodes.filter((n) => !n.stop).map((n) => n.id);
    const used = new Set();
    const picked = searchTiles(schedule, stopIndex);
    return {
      total: picked.total,
      tiles: picked.tiles.map((tile) => {
        const node = byId.get(tile.nodeId);
        let image;
        if (tile.winner) image = show.stops[stopIndex + 1].poster;
        else if (show.decoys.length > 0) {
          // One still per stand-in camera, the same every time it is shown,
          // and never the same still twice in one search.
          let pick = Math.max(0, seeds.indexOf(tile.nodeId)) % show.decoys.length;
          for (let n = 0; used.has(pick) && n < show.decoys.length; n += 1) pick = (pick + 1) % show.decoys.length;
          used.add(pick);
          image = show.decoys[pick];
        }
        return { ...tile, node, image };
      }),
    };
  }, [show, schedule, network, stopIndex]);

  const calling = beat >= 2 && tiles.some((tile) => tile.winner);

  // The winning tile grows to fill the stage; the next clip opens on the very
  // frame the tile was showing, so the cut is invisible.
  useLayoutEffect(() => {
    const grid = gridRef.current;
    const stage = stageRef.current;
    if (!grid || !stage) return;
    const winner = grid.querySelector(".wow-tile.is-winner");
    if (!winner) return;
    if (!calling) {
      winner.style.transform = "";
      return;
    }
    const from = winner.getBoundingClientRect();
    const to = stage.getBoundingClientRect();
    const scale = to.width / from.width;
    const dx = to.left + to.width / 2 - (from.left + from.width / 2);
    const dy = to.top + to.height / 2 - (from.top + from.height / 2);
    winner.style.transform = `translate(${dx}px, ${dy}px) scale(${scale})`;
  }, [calling, stageRef, tiles]);

  const originLabel = cameraLabel(network.nodes.find((n) => n.id === origin.nodeId));

  return (
    <div className={`wow-mosaic${calling ? " is-calling" : ""}`}>
      <div className="wow-mosaic-head">
        <p className="wow-kicker">Neighbour search</p>
        <h3>
          {originLabel} alerted {total} neighbour{total === 1 ? "" : "s"}
        </h3>
        <p className="wow-mosaic-sub">
          {beat === 0
            ? "Each one is starting plate recognition."
            : beat === 1
              ? `All ${total} are reading plates. Every other camera stays idle.`
              : "One of them has the plate."}
        </p>
      </div>
      <div ref={gridRef} className="wow-mosaic-grid" data-count={tiles.length}>
        {tiles.map((tile, i) => {
          const status = beat === 0 ? "Starting ANPR" : beat === 1 ? "Scanning" : tile.winner ? "Match" : "No match";
          return (
            <figure key={tile.nodeId} className={`wow-tile${tile.winner ? " is-winner" : ""}`} data-beat={beat} style={{ "--i": i }}>
              {tile.image && <img src={ASSETS + tile.image} alt="" draggable={false} />}
              <span className="wow-tile-scan" aria-hidden="true" />
              <figcaption>
                <span className="wow-tile-cam">{cameraLabel(tile.node)}</span>
                <span className="wow-tile-status">{status}</span>
              </figcaption>
            </figure>
          );
        })}
        {total > tiles.length && <p className="wow-mosaic-more">+{total - tiles.length} more alerted</p>}
      </div>
    </div>
  );
}

/**
 * The track is lost. Plain statements, one after another, each staying up as
 * the next arrives: nobody has seen it, how far it could have gone, what the
 * search has been widened to, then the false match -- a camera in the wider
 * search reads a plate one character off, and it is turned down.
 */
function LostPanel({ show, schedule, network, snapshot }) {
  const stop = schedule.stops[snapshot.stop];
  const here = cameraLabel(network.nodes.find((n) => n.id === stop.nodeId));
  const neighbours = stop.alerted.length;
  const kmh = Math.round(stop.speed * 3.6);
  const seconds = Math.round(stop.reckonAt - stop.lock);
  const could = Math.round(stop.could / 10) * 10;
  const decoyNode = network.nodes.find((n) => n.id === stop.decoyNodeId);
  const decoyLabel = decoyNode ? cameraLabel(decoyNode) : "";
  // The same still the neighbour tiles would give that stand-in camera.
  const decoyStill = useMemo(() => {
    const seeds = network.nodes.filter((n) => !n.stop).map((n) => n.id);
    return show.decoys.length > 0 ? show.decoys[Math.max(0, seeds.indexOf(stop.decoyNodeId)) % show.decoys.length] : null;
  }, [show, network, stop]);
  const steps = [
    {
      title: "No nearby camera has seen the vehicle",
      detail: `All ${neighbours} cameras next to ${here} have been reading plates since it passed. None of them has matched it.`,
    },
    {
      title: `It could be ${could} m away by now`,
      detail: `It left ${here} at about ${kmh} km/h, ${seconds} seconds ago. ${kmh} km/h for ${seconds} s is roughly ${could} m.`,
    },
    {
      title: `Search widened to ${stop.wideRadius} m`,
      detail: `Past the neighbours to the cameras two links out, then every camera within ${stop.wideRadius} m that the vehicle has not already passed: ${stop.widened.length} more switched on.`,
    },
  ];
  if (decoyNode) {
    steps.push(
      {
        title: `${decoyLabel} read a similar plate`,
        detail: `It differs from ${show.plate} in one character. It is checked before anyone is alerted.`,
        read: true,
      },
      {
        title: "Not the vehicle",
        detail: `${stop.decoyPlate} is a different registration, so the alert is not raised. ${decoyLabel} keeps searching with the rest.`,
      },
    );
  }
  return (
    <div className="wow-lost">
      <p className="wow-kicker">Track lost after {here}</p>
      <ol data-steps={steps.length} data-beat={snapshot.beat}>
        {steps.map((step, i) => (
          <li key={step.title} className={i <= snapshot.beat ? (i === snapshot.beat ? "is-in is-now" : "is-in") : ""}>
            <span className="wow-lost-num">{i + 1}</span>
            <div>
              <h3>{step.title}</h3>
              <p>{step.detail}</p>
              {step.read && (
                <figure className="wow-lost-read" data-rejected={snapshot.beat >= 4}>
                  {decoyStill && <img src={ASSETS + decoyStill} alt="" draggable={false} />}
                  <figcaption>
                    <span>{decoyLabel}</span>
                    <PlateRead read={stop.decoyPlate} target={show.plate} size="lg" />
                    <span>{snapshot.beat >= 4 ? "Different plate" : "Checking"}</span>
                  </figcaption>
                </figure>
              )}
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

function Intro({ show, schedule, beat }) {
  const cameras = schedule.nodeCount;
  return (
    <div className="wow-intro">
      <p className="wow-kicker">How it works</p>
      <h2>Cameras that tell each other where to look</h2>
      <ol>
        <li className={beat >= 0 ? "is-in" : ""}>
          {cameras} cameras cover this area. Reading every plate on all of them, all the time, is the expensive
          way to follow one vehicle.
        </li>
        <li className={beat >= 1 ? "is-in" : ""}>
          Here a single camera is reading plates. When it sees <strong>{show.plate}</strong>, it alerts only the
          cameras next to it.
        </li>
        <li className={beat >= 2 ? "is-in" : ""}>
          Those neighbours switch plate recognition on. Everyone else stays idle.
        </li>
      </ol>
    </div>
  );
}

function Outro({ show, schedule, beat }) {
  const { metrics } = schedule;
  const exact = show.stops.filter((s) => s.lock.exact).length;
  return (
    <div className="wow-outro">
      <p className="wow-kicker">Result</p>
      <h2>
        Followed across {show.stops.length} cameras, with {metrics.handoffs} hand-offs
      </h2>
      <dl className="wow-outro-stats">
        <div>
          <dt>Cameras running ANPR, on average</dt>
          <dd>
            {metrics.average.toFixed(1)} <small>of {metrics.cameras}</small>
          </dd>
        </div>
        <div>
          <dt>Most at any one moment</dt>
          <dd>
            {metrics.peak} <small>of {metrics.cameras}</small>
          </dd>
        </div>
        <div>
          <dt>Camera-seconds of ANPR avoided</dt>
          <dd>{Math.round(metrics.saved * 100)}%</dd>
        </div>
        <div>
          <dt>Plate read in full</dt>
          <dd>
            {exact} <small>of {show.stops.length} cameras</small>
          </dd>
        </div>
      </dl>
      <p className="wow-outro-note">
        At the other {show.stops.length - exact}, the last character was cut off in every read. A camera that has
        been told which plate to expect still matches it.
        {metrics.jumps > 0 &&
          " Once, no neighbour saw the vehicle at all: the search was widened by distance, and a camera on another road found it."}
      </p>
      <p className="wow-outro-replay">Back to the watchlist in {Math.max(1, beat)}s</p>
    </div>
  );
}

export default function FeedPanel({ show, schedule, network, snapshot, subscribe, videosRef }) {
  const stageRef = useRef(null);
  const canvasRef = useRef(null);
  const tagRef = useRef(null);
  const tagKickerRef = useRef(null);
  const tagTextRef = useRef(null);
  const osdRef = useRef(null);
  const mediaTimesRef = useRef([]);
  const { phase, stop: stopIndex } = snapshot;
  const stop = show.stops[stopIndex];
  const node = network.nodes.find((n) => n.id === schedule.stops[stopIndex].nodeId);
  const previousNode = stopIndex > 0 ? network.nodes.find((n) => n.id === schedule.stops[stopIndex - 1].nodeId) : null;
  const foundByWiderSearch = stopIndex > 0 && schedule.stops[stopIndex - 1].jump;
  const foundAway = foundByWiderSearch ? Math.round(schedule.stops[stopIndex - 1].gap / 10) * 10 : 0;

  // The presented frame's own media time, where the browser reports it:
  // currentTime can run a frame ahead of what is on screen, which is enough
  // to make a box trail a fast-moving vehicle.
  useEffect(() => {
    const cancels = [];
    videosRef.current.forEach((video, i) => {
      if (!video || typeof video.requestVideoFrameCallback !== "function") return;
      let id = 0;
      const onFrame = (_now, meta) => {
        mediaTimesRef.current[i] = meta.mediaTime;
        id = video.requestVideoFrameCallback(onFrame);
      };
      id = video.requestVideoFrameCallback(onFrame);
      cancels.push(() => video.cancelVideoFrameCallback(id));
    });
    return () => cancels.forEach((cancel) => cancel());
  }, [show, videosRef]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const stage = stageRef.current;
    if (!canvas || !stage) return undefined;
    const ctx = canvas.getContext("2d");
    const tag = tagRef.current;
    let shownText = null;

    let shownSecond = 0;

    function draw(T) {
      // The on-screen time is the system clock, written once a second.
      const second = Math.floor(Date.now() / 1000);
      if (osdRef.current && (second !== shownSecond || !osdRef.current.textContent)) {
        shownSecond = second;
        osdRef.current.textContent = `${dateText(second * 1000)}  ${clockText(second * 1000)}`;
      }
      const dpr = window.devicePixelRatio || 1;
      const cssW = stage.clientWidth;
      const cssH = stage.clientHeight;
      if (canvas.width !== Math.round(cssW * dpr)) canvas.width = Math.round(cssW * dpr);
      if (canvas.height !== Math.round(cssH * dpr)) canvas.height = Math.round(cssH * dpr);

      const timing = schedule.stops.find((s) => T >= s.start && T < s.end);
      if (!timing) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        tag.style.opacity = "0";
        return;
      }
      const data = show.stops[timing.index];
      const video = videosRef.current[timing.index];
      let t = video ? video.currentTime : T - timing.start;
      const presented = mediaTimesRef.current[timing.index];
      if (presented !== undefined && Math.abs(presented - t) < 0.2) t = presented;
      const frame = Math.max(0, Math.min(data.frames - 1, Math.round(t * show.fps)));
      const sinceLock = t - data.lock.t;
      drawFrame(ctx, canvas.width, canvas.height, dpr, data, frame, sinceLock);

      const box = data.track[frame];
      if (!box) {
        tag.style.opacity = "0";
        return;
      }
      const locked = sinceLock >= 0;
      let text;
      if (locked) text = data.lock.read;
      else {
        // A read is shown once it is within a few characters of the plate;
        // earlier ones are noise from a plate still too small to read.
        const read = lastReadBefore(data.reads, frame);
        text = read && frame - read[0] <= 14 && read[3] <= 3 ? read[1] : "";
      }
      const signature = `${locked ? "L" : "C"}|${text}`;
      if (signature !== shownText) {
        shownText = signature;
        tag.dataset.locked = locked ? "true" : "false";
        tagKickerRef.current.textContent = locked ? "Match" : text ? "Reading" : "Vehicle";
        tagTextRef.current.textContent = text || "plate not readable yet";
      }
      const tagW = tag.offsetWidth;
      const tagH = tag.offsetHeight;
      const left = Math.max(8, Math.min(cssW - tagW - 8, box[0] * cssW));
      const above = box[1] * cssH - tagH - 10;
      const top = above < 54 ? Math.min(cssH - tagH - 8, (box[1] + box[3]) * cssH + 10) : above;
      tag.style.transform = `translate(${left}px, ${top}px)`;
      tag.style.opacity = "1";
    }

    return subscribe(draw);
  }, [show, schedule, subscribe, videosRef]);

  const onScreen = phase === "watch" || phase === "locked";
  const locked = phase === "locked";

  return (
    <div className="wow-feed" ref={stageRef} data-phase={phase}>
      {show.stops.map((s, i) => (
        <video
          key={s.id}
          ref={(el) => {
            videosRef.current[i] = el;
          }}
          className={i === stopIndex ? "is-active" : ""}
          src={ASSETS + s.clip}
          poster={ASSETS + s.poster}
          muted
          playsInline
          preload="auto"
          disablePictureInPicture
        />
      ))}
      <canvas ref={canvasRef} className="wow-feed-canvas" />
      <div ref={tagRef} className="wow-tag" data-locked="false">
        <span ref={tagKickerRef} className="wow-tag-kicker" />
        <span ref={tagTextRef} className="wow-tag-text" />
      </div>

      {onScreen && (
        <>
          <div className="wow-hud wow-hud-tl">
            <span className="wow-cam-badge">{cameraLabel(node)}</span>
            <span className="wow-osd" ref={osdRef} />
            <span className={`wow-state-pill${locked ? " is-confirmed" : ""}`}>
              <i aria-hidden="true" />
              {locked ? "Plate confirmed" : "ANPR running"}
            </span>
          </div>
          <div className="wow-hud wow-hud-tr">
            <span className="wow-hud-label">Looking for</span>
            <span className="wow-hud-plate">{show.plate}</span>
          </div>
          <p className="wow-hud wow-hud-bl" key={`${stopIndex}-${locked}`}>
            {locked
              ? `Alerting ${schedule.stops[stopIndex].alerted.length} neighbouring cameras`
              : previousNode
                ? foundByWiderSearch
                  ? `Switched on by the wider search, ${foundAway} m from ${cameraLabel(previousNode)}`
                  : `Switched on by an alert from ${cameraLabel(previousNode)}`
                : "The one camera reading plates before the first sighting"}
          </p>
          {foundByWiderSearch && !locked && (
            <div className="wow-found" key={stopIndex}>
              <p className="wow-kicker">Found by the wider search</p>
              <p className="wow-found-text">
                Spotted at {cameraLabel(node)}, <strong>{foundAway} m</strong> from where it was last seen
              </p>
            </div>
          )}
          {locked && (
            <div className="wow-confirm" key={stopIndex}>
              <img src={ASSETS + stop.plateImage} alt="" />
              <div>
                <PlateRead read={stop.lock.read} target={show.plate} size="lg" />
                <p>
                  <strong>{clockText(snapshot.stamps[stopIndex])}</strong>
                  {stop.lock.exact
                    ? "Read in full, three frames agreeing"
                    : `Read ${stop.lock.read.length} of ${show.plate.length} characters, matched to the expected plate`}
                </p>
              </div>
            </div>
          )}
        </>
      )}

      {phase === "search" && (
        <SearchMosaic show={show} schedule={schedule} network={network} snapshot={snapshot} stageRef={stageRef} />
      )}
      {phase === "lost" && <LostPanel show={show} schedule={schedule} network={network} snapshot={snapshot} />}
      {phase === "intro" && <Intro show={show} schedule={schedule} beat={snapshot.beat} />}
      {phase === "outro" && <Outro show={show} schedule={schedule} beat={snapshot.beat} />}
    </div>
  );
}
