// The show's timeline, as data.
//
// Everything the page animates is a pure function of one number, the show
// time T in seconds: which camera is on screen, what each camera in the
// network is doing, where an alert is along an edge, where the vehicle is on
// the map. Nothing accumulates state as it plays, so pausing, seeking and
// replaying cannot leave the panels disagreeing with each other.

import { distanceM } from "./geo.js";
import { adjacency, edgeKey } from "./network.js";

export const INTRO_SECONDS = 6;
export const OUTRO_SECONDS = 14;
// How long an alert takes to travel an edge. A neighbour starts ANPR when it
// arrives, not at the instant of the sighting.
export const ALERT_SECONDS = 1.1;
// The winning neighbour tile is called this long before its clip takes over.
export const MATCH_LEAD_SECONDS = 0.9;

// The neighbour search between two cameras on the same road is sized to the
// road between them, within these limits.
const SEARCH_MIN_SECONDS = 2.8;
const SEARCH_MAX_SECONDS = 14;

// A jump, where the next camera is nowhere near a neighbour. The neighbours
// search and see nothing; then three things are said, one after another --
// nobody has seen it, how far it could have gone, the search is widened --
// then one camera in the widened search reads a plate one character off the
// watched one, is checked and turned down, and the camera that really has the
// vehicle comes on.
const FIRST_RING_SECONDS = 7;
const LOST_STEP_SECONDS = 2.7;
// The widened search reaches the furthest camera in it this long after it starts.
export const SWEEP_SECONDS = 1.6;
// The false match: the near-miss read is up for this long, then the
// rejection is, then a short pause before the real camera.
export const DECOY_FLAG_SECONDS = 4;
export const DECOY_REJECT_SECONDS = 4;
const DECOY_MARGIN_SECONDS = 0.5;

/**
 * A plate that differs from `plate` in exactly one character, the same way
 * every time: the last digit moves up one (9 wraps to 0), or the last letter
 * moves to the next letter (Z wraps to A).
 */
export function nearMissPlate(plate) {
  const last = plate.slice(-1);
  const code = last.charCodeAt(0);
  let next;
  if (last >= "0" && last <= "9") next = String((Number(last) + 1) % 10);
  else if (last >= "A" && last <= "Z") next = String.fromCharCode(code === 90 ? 65 : code + 1);
  else next = "0";
  return plate.slice(0, -1) + next;
}

/**
 * Each leg of the journey: how long the show gives it and the speed that
 * works out to.
 *
 * The clips are fixed, so the search between them is the only part of a leg
 * that can give. It is sized so the vehicle covers the leg at the chosen
 * pace, within limits: a very long leg would otherwise leave the screen idle
 * for half a minute, and a very short one would give the neighbours no time
 * to be seen switching on.
 */
function planLegs(show, route, paceKmh) {
  return route.legs.map((leg, i) => {
    // The part of the leg that is footage: the end of one clip after its
    // lock, and the start of the next before its own.
    const footage = show.stops[i].duration - show.stops[i].lock.t + show.stops[i + 1].lock.t;
    if (leg.jump) {
      const search = FIRST_RING_SECONDS + LOST_STEP_SECONDS * 3 + DECOY_FLAG_SECONDS + DECOY_REJECT_SECONDS + DECOY_MARGIN_SECONDS;
      return { jump: true, metres: null, search, seconds: footage + search, kmh: null };
    }
    const metres = Math.max(1, leg.metres);
    const wanted = metres / (paceKmh / 3.6) - footage;
    const search = Math.max(SEARCH_MIN_SECONDS, Math.min(SEARCH_MAX_SECONDS, wanted));
    const seconds = footage + search;
    return { jump: false, metres, search, seconds, kmh: (metres / seconds) * 3.6 };
  });
}

export function buildSchedule(show, network) {
  const neighbours = adjacency(network);
  const legs = planLegs(show, network.route, network.pace);
  const stopNodes = network.nodes.filter((n) => n.stop).sort((a, b) => a.stop - b.stop);
  const stopIndexByNode = new Map(stopNodes.map((n, i) => [n.id, i]));
  const byId = new Map(network.nodes.map((n) => [n.id, n]));
  const paceMps = network.pace / 3.6;

  let t = INTRO_SECONDS;
  const stops = show.stops.map((stop, index) => {
    const start = t;
    const end = start + stop.duration;
    const leg = legs[index];
    const searchEnd = leg ? end + leg.search : end;
    t = searchEnd;
    const timing = {
      index,
      nodeId: stopNodes[index].id,
      start,
      lock: start + stop.lock.t,
      end,
      searchEnd,
      isLast: !leg,
      jump: Boolean(leg?.jump),
      // The speed the vehicle is assumed to keep after this camera: the one
      // it was just measured at, where there is a leg behind it to measure.
      speed: legs[index - 1]?.kmh ? legs[index - 1].kmh / 3.6 : paceMps,
    };
    if (timing.jump) {
      timing.lostAt = end + FIRST_RING_SECONDS;
      timing.reckonAt = timing.lostAt + LOST_STEP_SECONDS;
      timing.widenAt = timing.reckonAt + LOST_STEP_SECONDS;
      // The false match: flagged once the widened step has had its turn,
      // rejected after that. Its camera and plate (`decoyNodeId`,
      // `decoyPlate`) are chosen below, once the widened search is known.
      timing.decoyAt = timing.widenAt + LOST_STEP_SECONDS;
      timing.rejectAt = timing.decoyAt + DECOY_FLAG_SECONDS;
      // How far it could have gone by the time anyone works it out.
      timing.could = timing.speed * (timing.reckonAt - timing.lock);
      // The straight-line distance to the camera that will find it.
      timing.gap = network.route.legs[index].gap;
    }
    return timing;
  });
  const outroStart = t;
  const total = outroStart + OUTRO_SECONDS;

  // Who each sighting alerts: every neighbour except the cameras the vehicle
  // has already passed. Alerting where it came from would be wasted compute.
  for (const stop of stops) {
    const passed = (id) => {
      const index = stopIndexByNode.get(id);
      return index !== undefined && index <= stop.index;
    };
    stop.alerted = [...(neighbours.get(stop.nodeId) || [])].filter((id) => !passed(id));
    stop.links = stop.alerted.map((id) => edgeKey(stop.nodeId, id));
    stop.widened = [];
    stop.armAt = new Map();
    if (!stop.jump) continue;

    // The widened search. First the cameras two links out; then, because the
    // vehicle may be on a road no link reaches, every camera within range of
    // where it was last seen -- except those back along the road it has
    // already come down. The range is set to take in the camera that will
    // find it, with a little to spare.
    const origin = byId.get(stop.nodeId);
    const first = new Set(stop.alerted);
    const twoOut = new Set();
    for (const parent of stop.alerted) for (const id of neighbours.get(parent) || []) twoOut.add(id);
    stop.wideRadius = Math.ceil((stop.gap * 1.08 + 30) / 10) * 10;
    for (const node of network.nodes) {
      if (node.id === stop.nodeId || first.has(node.id) || passed(node.id)) continue;
      const away = distanceM([origin.lng, origin.lat], [node.lng, node.lat]);
      const behind = node.near !== undefined && node.near < stop.index;
      if (!twoOut.has(node.id) && (away > stop.wideRadius || behind)) continue;
      stop.widened.push(node.id);
      stop.armAt.set(node.id, stop.widenAt + Math.min(1, away / stop.wideRadius) * SWEEP_SECONDS);
    }

    // The false match is read by the widened camera nearest the last sighting,
    // preferring a stand-in over a camera with footage. It is never the camera
    // that goes on to find the vehicle, and never one the vehicle has passed.
    // Its read is the watched plate with the last character moved on by one.
    const nextNodeId = stopNodes[stop.index + 1].id;
    const away = (id) => distanceM([origin.lng, origin.lat], [byId.get(id).lng, byId.get(id).lat]);
    const candidates = stop.widened.filter((id) => id !== nextNodeId).sort((a, b) => away(a) - away(b));
    stop.decoyNodeId = candidates.find((id) => !byId.get(id).stop) || candidates[0] || null;
    stop.decoyPlate = stop.decoyNodeId ? nearMissPlate(show.plate) : null;
  }

  // When each camera is running ANPR. The first stop is the always-on camera
  // that makes the first sighting; everything after it is switched on by an
  // alert, and off again when word arrives that the vehicle has turned up
  // somewhere else -- the same message, and the same delay, that switches the
  // next ring of neighbours on.
  const armed = new Map(network.nodes.map((n) => [n.id, []]));
  const arm = (id, from, until) => {
    const spans = armed.get(id);
    const last = spans[spans.length - 1];
    // Still alerted by the next sighting too: one unbroken run, not a restart.
    if (last && last[1] >= from - ALERT_SECONDS - 0.01) last[1] = Math.max(last[1], until);
    else spans.push([from, until]);
  };
  arm(stops[0].nodeId, 0, stops[0].lock);
  stops.forEach((stop, i) => {
    const next = stops[i + 1];
    const until = (id) => (!next ? total : id === next.nodeId ? next.lock : next.lock + ALERT_SECONDS);
    for (const id of stop.alerted) arm(id, stop.lock + ALERT_SECONDS, until(id));
    for (const id of stop.widened) arm(id, stop.armAt.get(id), until(id));
  });

  const alerts = [];
  stops.forEach((stop) => {
    stop.alerted.forEach((id, k) => {
      const t0 = stop.lock + 0.12 + k * 0.07;
      alerts.push({ from: stop.nodeId, to: id, t0, t1: t0 + ALERT_SECONDS - 0.2 });
    });
  });

  const schedule = { stops, armed, alerts, legs, total, outroStart, nodeCount: network.nodes.length, stopIndexByNode };
  schedule.metrics = measureCompute(schedule);
  return schedule;
}

/**
 * Which stop the show is on at T, and which part of it:
 * intro, watch, locked, search, lost, outro.
 */
export function phaseAt(schedule, T) {
  if (T < schedule.stops[0].start) return { phase: "intro", stop: 0, progress: T / schedule.stops[0].start };
  if (T >= schedule.outroStart) {
    return {
      phase: "outro",
      stop: schedule.stops.length - 1,
      progress: Math.min(1, (T - schedule.outroStart) / (schedule.total - schedule.outroStart)),
    };
  }
  let current = schedule.stops[0];
  for (const stop of schedule.stops) if (T >= stop.start) current = stop;
  if (T < current.lock) return { phase: "watch", stop: current.index, progress: 0 };
  if (T < current.end) return { phase: "locked", stop: current.index, progress: 0 };
  if (current.jump && T >= current.lostAt) return { phase: "lost", stop: current.index, progress: 0 };
  return { phase: "search", stop: current.index, progress: 0 };
}

/**
 * How far the current phase has got.
 *   search: 0 starting, 1 scanning, 2 one of them has it
 *   lost:   0 nobody has seen it, 1 how far it could have gone, 2 the search is widened,
 *           3 a camera reads a near-miss plate, 4 it is checked and turned down
 */
export function beatAt(schedule, phase, T) {
  const stop = schedule.stops[phase.stop];
  if (phase.phase === "intro") return Math.min(3, Math.floor(phase.progress * 4));
  if (phase.phase === "outro") return Math.ceil(schedule.total - T);
  if (phase.phase === "search") {
    if (!stop.jump && T >= stop.searchEnd - MATCH_LEAD_SECONDS) return 2;
    return T - stop.end < 0.9 ? 0 : 1;
  }
  if (phase.phase === "lost") {
    // Without a camera to read it (a very small network) the false match is skipped.
    if (stop.decoyNodeId) {
      if (T >= stop.rejectAt) return 4;
      if (T >= stop.decoyAt) return 3;
    }
    return T >= stop.widenAt ? 2 : T >= stop.reckonAt ? 1 : 0;
  }
  return 0;
}

/**
 * The circles drawn round the place a lost vehicle was last seen: how far it
 * could have gone, and how far the widened search has reached. Null when no
 * track is lost at T.
 */
export function lostCirclesAt(schedule, T) {
  let current = null;
  for (const stop of schedule.stops) if (T >= stop.lock) current = stop;
  const next = current && schedule.stops[current.index + 1];
  if (!current?.jump || T < current.lostAt || !next || T >= next.lock) return null;
  const sweep = Math.max(0, Math.min(1, (T - current.widenAt) / SWEEP_SECONDS));
  return {
    nodeId: current.nodeId,
    could: T >= current.reckonAt ? current.could : 0,
    search: T >= current.widenAt ? current.wideRadius * (1 - (1 - sweep) ** 3) : 0,
  };
}

/** idle | armed | spotted | passed, for one camera at T. */
export function nodeStateAt(schedule, nodeId, T) {
  const stopIndex = schedule.stopIndexByNode.get(nodeId);
  if (stopIndex !== undefined) {
    const stop = schedule.stops[stopIndex];
    const next = schedule.stops[stopIndex + 1];
    if (T >= stop.lock) return next && T >= next.lock ? "passed" : "spotted";
  }
  for (const [from, until] of schedule.armed.get(nodeId) || []) {
    if (T >= from && T < until) return "armed";
  }
  return "idle";
}

export function networkStateAt(schedule, network, T) {
  const states = {};
  let running = 0;
  for (const node of network.nodes) {
    const state = nodeStateAt(schedule, node.id, T);
    states[node.id] = state;
    if (state === "armed") running += 1;
  }
  // The camera that has just confirmed keeps reading until the vehicle has
  // left its view, so it still counts as running for the rest of its clip.
  for (const stop of schedule.stops) if (T >= stop.lock && T < stop.end) running += 1;
  return { states, running };
}

/** The links an alert is live on at T: from the last sighting to its neighbours. */
export function liveLinksAt(schedule, T) {
  let current = null;
  for (const stop of schedule.stops) if (T >= stop.lock) current = stop;
  return current ? current.links : [];
}

/** A compact signature that changes only when some camera changes state. */
export function stateKey(states) {
  let key = "";
  for (const id in states) key += states[id][0];
  return key;
}

function measureCompute(schedule) {
  const from = schedule.stops[0].start;
  const until = schedule.stops[schedule.stops.length - 1].end;
  const marks = new Set([from, until]);
  for (const spans of schedule.armed.values()) for (const [a, b] of spans) for (const v of [a, b]) if (v > from && v < until) marks.add(v);
  for (const stop of schedule.stops) for (const v of [stop.lock, stop.end]) if (v > from && v < until) marks.add(v);
  const sorted = [...marks].sort((a, b) => a - b);

  let cameraSeconds = 0;
  let peak = 0;
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const mid = (sorted[i] + sorted[i + 1]) / 2;
    let running = 0;
    for (const spans of schedule.armed.values()) if (spans.some(([a, b]) => mid >= a && mid < b)) running += 1;
    for (const stop of schedule.stops) if (mid >= stop.lock && mid < stop.end) running += 1;
    peak = Math.max(peak, running);
    cameraSeconds += running * (sorted[i + 1] - sorted[i]);
  }
  const average = cameraSeconds / (until - from);
  return {
    peak,
    average,
    cameras: schedule.nodeCount,
    saved: 1 - average / schedule.nodeCount,
    handoffs: schedule.stops.length - 1,
    jumps: schedule.stops.filter((stop) => stop.jump).length,
  };
}

/**
 * The neighbours shown as tiles while they search after stop `index`. Across
 * a jump none of them is the winner: the camera that finds the vehicle is not
 * a neighbour at all.
 */
export function searchTiles(schedule, index) {
  const stop = schedule.stops[index];
  const next = schedule.stops[index + 1];
  if (!next) return { tiles: [], total: 0 };
  const others = stop.alerted.filter((id) => id !== next.nodeId);
  const hasWinner = stop.alerted.includes(next.nodeId);
  const shown = others.slice(0, hasWinner ? 3 : 4);
  const tiles = shown.map((id) => ({ nodeId: id, winner: false }));
  if (hasWinner) {
    // Not always first: where the winner sits varies from stop to stop.
    tiles.splice(Math.min(shown.length, (index * 2 + 1) % (shown.length + 1)), 0, { nodeId: next.nodeId, winner: true });
  }
  return { tiles, total: stop.alerted.length };
}
