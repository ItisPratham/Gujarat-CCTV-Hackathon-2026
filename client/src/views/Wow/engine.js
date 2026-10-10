// The show's timeline, as data.
//
// Everything the page animates is a pure function of one number, the show
// time T in seconds: which camera is on screen, what each camera in the
// network is doing, where an alert is along an edge, where the vehicle is on
// the map. Nothing accumulates state as it plays, so pausing, seeking and
// replaying cannot leave the panels disagreeing with each other.

import { adjacency } from "./network.js";

export const INTRO_SECONDS = 6;
export const SEARCH_SECONDS = 4.2;
export const OUTRO_SECONDS = 14;
// How long an alert takes to travel an edge. A neighbour starts ANPR when it
// arrives, not at the instant of the sighting.
export const ALERT_SECONDS = 1.1;
// The winning neighbour tile is called this long before its clip takes over.
export const MATCH_LEAD_SECONDS = 0.9;

export function buildSchedule(show, network) {
  const neighbours = adjacency(network);
  const stopNodes = network.nodes.filter((n) => n.stop).sort((a, b) => a.stop - b.stop);
  const stopIndexByNode = new Map(stopNodes.map((n, i) => [n.id, i]));

  let t = INTRO_SECONDS;
  const stops = show.stops.map((stop, index) => {
    const start = t;
    const end = start + stop.duration;
    const isLast = index === show.stops.length - 1;
    const searchEnd = isLast ? end : end + SEARCH_SECONDS;
    t = searchEnd;
    return {
      index,
      nodeId: stopNodes[index].id,
      start,
      lock: start + stop.lock.t,
      end,
      searchEnd,
      isLast,
    };
  });
  const outroStart = t;
  const total = outroStart + OUTRO_SECONDS;

  // Who each sighting alerts: every neighbour except the cameras the vehicle
  // has already passed. Alerting where it came from would be wasted compute.
  for (const stop of stops) {
    stop.alerted = [...(neighbours.get(stop.nodeId) || [])].filter((id) => {
      const passedIndex = stopIndexByNode.get(id);
      return passedIndex === undefined || passedIndex > stop.index;
    });
  }

  // When each camera is running ANPR. The first stop is the always-on camera
  // that makes the first sighting; everything after it is switched on by an
  // alert and off again when the vehicle turns up somewhere else.
  const armed = new Map(network.nodes.map((n) => [n.id, []]));
  armed.get(stops[0].nodeId).push([0, stops[0].lock]);
  stops.forEach((stop, i) => {
    const from = stop.lock + ALERT_SECONDS;
    const next = stops[i + 1];
    for (const id of stop.alerted) {
      // The camera that makes the next sighting stops being "alerted" the
      // moment it confirms. The others stand down when word of that sighting
      // reaches them -- the same message, and the same delay, that switches
      // the next ring of neighbours on.
      const isNextStop = next && id === next.nodeId;
      const until = !next ? total : isNextStop ? next.lock : next.lock + ALERT_SECONDS;
      const spans = armed.get(id);
      const last = spans[spans.length - 1];
      // Still alerted by the next sighting too: one unbroken run, not a restart.
      if (last && last[1] >= from - ALERT_SECONDS - 0.01) last[1] = Math.max(last[1], until);
      else spans.push([from, until]);
    }
  });

  const alerts = [];
  stops.forEach((stop) => {
    stop.alerted.forEach((id, k) => {
      const t0 = stop.lock + 0.12 + k * 0.07;
      alerts.push({ from: stop.nodeId, to: id, t0, t1: t0 + ALERT_SECONDS - 0.2, stop: stop.index });
    });
  });

  const schedule = { stops, armed, alerts, total, outroStart, nodeCount: network.nodes.length, stopIndexByNode };
  schedule.metrics = measureCompute(schedule);
  return schedule;
}

/** Which stop the show is on at T, and which part of it. */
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
  return {
    phase: "search",
    stop: current.index,
    progress: (T - current.end) / (current.searchEnd - current.end),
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
  const span = until - from;
  const average = cameraSeconds / span;
  return {
    peak,
    average,
    cameras: schedule.nodeCount,
    saved: 1 - average / schedule.nodeCount,
    handoffs: schedule.stops.length - 1,
  };
}

/** The cameras shown as tiles while the network searches after stop `index`. */
export function searchTiles(schedule, index) {
  const stop = schedule.stops[index];
  const next = schedule.stops[index + 1];
  if (!next) return [];
  const others = stop.alerted.filter((id) => id !== next.nodeId);
  const shown = others.slice(0, 4);
  // Not always first: where the winner sits varies from stop to stop.
  const slot = Math.min(shown.length, (index * 2 + 1) % (shown.length + 1));
  const tiles = shown.map((id) => ({ nodeId: id, winner: false }));
  tiles.splice(slot, 0, { nodeId: next.nodeId, winner: true });
  return tiles;
}
