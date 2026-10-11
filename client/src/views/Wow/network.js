// The camera network the demo runs on.
//
// What is recorded, on /live/wow/draw or by hand, is the "draft": where the
// cameras with footage stand, and the road the vehicle takes, in one or more
// pieces. Everything else is derived from it here, the same way on every
// load: the stand-in cameras scattered along the road, and which cameras are
// neighbours. It reads nothing from the registry or the backend.

import { distanceM, measure, offsetM, pointAlong } from "./geo.js";
// The route as recorded for the demo. It is in the repository so that a fresh
// clone plays the same route as soon as its footage is there.
import recordedRoute from "./recorded-route.json";
import { prepareRoute } from "./route.js";

const STORAGE_KEY = "wow-draft-v2";
const LOCAL_FILE = "/wow/network.json";
const RECORD_ENDPOINT = "/__wow/network";

// Where the drawing page opens: Vasna, Ahmedabad, between Vishala Circle and
// New Vasna.
export const DRAW_CENTRE = [72.5385, 22.999];

export const DEFAULT_PACE_KMH = 60;
const STAND_INS = 28;

// What the page plays when the footage has a different number of stops from
// the recorded route: six cameras along one road and a seventh off on its
// own, so the lost-track sequence is still there to see.
function placeholderDraft(stopCount) {
  const cameras = [
    [72.5338, 22.996],
    [72.5356, 22.9972],
    [72.5375, 22.9981],
    [72.5393, 22.9995],
    [72.541, 23.0008],
    [72.5428, 23.0018],
    [72.5466, 23.0052],
  ].slice(0, stopCount);
  const joined = cameras.slice(0, Math.max(1, stopCount - 1));
  const pieces = [[[72.5328, 22.9953], ...joined]];
  if (stopCount >= 7) pieces.push([[72.5456, 23.0043], cameras[6], [72.5476, 23.0061]]);
  return { version: 2, placeholder: true, cameras, pieces, pace: DEFAULT_PACE_KMH };
}

function isPoint(value) {
  return Array.isArray(value) && value.length === 2 && value.every(Number.isFinite);
}

/** A draft the show can run on: every camera placed, every route point a point. */
export function isCompleteDraft(value, stopCount) {
  return (
    value !== null &&
    typeof value === "object" &&
    Array.isArray(value.cameras) &&
    value.cameras.length === stopCount &&
    value.cameras.every(isPoint) &&
    Array.isArray(value.pieces) &&
    value.pieces.every((piece) => Array.isArray(piece) && piece.every(isPoint))
  );
}

export function emptyDraft(stopCount) {
  return { version: 2, cameras: new Array(stopCount).fill(null), pieces: [[]], pace: DEFAULT_PACE_KMH };
}

async function readFile() {
  try {
    const response = await fetch(LOCAL_FILE, { cache: "no-store" });
    // The dev server answers an unknown path with index.html and a 200.
    if (response.ok && (response.headers.get("content-type") || "").includes("json")) return await response.json();
  } catch {
    // no recorded file
  }
  return null;
}

function readStorage() {
  try {
    return JSON.parse(window.localStorage.getItem(STORAGE_KEY) || "null");
  } catch {
    return null;
  }
}

/**
 * The draft as last drawn, for the drawing page: finished or not. The file
 * the dev server recorded wins over the browser's copy, because it is the one
 * that travels with the folder.
 */
export async function loadDraft(stopCount) {
  for (const candidate of [await readFile(), readStorage(), recordedRoute]) {
    if (candidate && Array.isArray(candidate.cameras) && candidate.cameras.length === stopCount && Array.isArray(candidate.pieces)) {
      return { ...emptyDraft(stopCount), ...candidate };
    }
  }
  return emptyDraft(stopCount);
}

/**
 * The draft the show plays. A route recorded to disk on this machine wins;
 * without one it is the route in the repository, so every clone plays the
 * same thing. The browser's own copy is left out on purpose: it can be an
 * old or half-finished drawing, and the show must not depend on which
 * browser opened it.
 */
export async function loadShowDraft(stopCount) {
  for (const candidate of [await readFile(), recordedRoute]) {
    if (isCompleteDraft(candidate, stopCount)) return candidate;
  }
  return placeholderDraft(stopCount);
}

/** Keep the draft in this browser, and on disk when the dev server is there to write it. */
export async function recordDraft(draft) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(draft));
  } catch {
    // storage full or blocked
  }
  try {
    const response = await fetch(RECORD_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(draft),
    });
    return response.ok ? "disk" : "browser";
  } catch {
    return "browser";
  }
}

// Deterministic, so the generated stand-ins are the same on every load.
function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function nodeId(n) {
  return `c${String(n).padStart(2, "0")}`;
}

export function edgeKey(a, b) {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

/**
 * Stand-in cameras: a few either side of every piece of road along its
 * length, and at least three within reach of each camera with footage. Each
 * remembers which piece of road it belongs to.
 */
function scatterStandIns(draft, route) {
  const random = seeded(20261012);
  const taken = draft.cameras.map((c) => [...c]);
  const standIns = [];
  const tryAdd = (point, piece, gap = 70) => {
    if (standIns.length >= STAND_INS || taken.some((other) => distanceM(other, point) < gap)) return;
    taken.push(point);
    standIns.push({ point, piece });
  };

  // Around each camera first, so a short piece of road is not left bare.
  draft.cameras.forEach((camera, i) => {
    const stop = route.stops[i];
    const along = pointAlong(route.pieces[stop.piece].line, route.pieces[stop.piece].cumulative, stop.at).bearing;
    for (const [turn, reach] of [[70, 120], [-80, 135], [150, 170]]) {
      tryAdd(offsetM(camera, along + turn + (random() - 0.5) * 30, reach + random() * 40), stop.piece, 60);
    }
  });
  // Then along the road, to one side and the other.
  for (let round = 0; round < 6 && standIns.length < STAND_INS; round += 1) {
    route.pieces.forEach((piece, p) => {
      const step = 170;
      for (let d = 60 + ((round * 53 + p * 31) % step); d < piece.total; d += step) {
        const at = pointAlong(piece.line, piece.cumulative, d);
        const side = (Math.round(d / step) + round) % 2 === 0 ? 90 : -90;
        tryAdd(offsetM(at.point, at.bearing + side + (random() - 0.5) * 50, 150 + round * 60 + random() * 60), p);
      }
    });
  }
  return standIns;
}

/** The network the show runs on, built from a complete draft. */
export function buildNetwork(draft) {
  const route = prepareRoute(draft);
  const standIns = scatterStandIns(draft, route);
  const stops = draft.cameras.map((c, i) => ({ id: nodeId(i + 1), lng: c[0], lat: c[1], stop: i + 1, piece: route.stops[i].piece }));
  // `near` is the camera with footage each stand-in is closest to: where
  // along the journey it sits.
  const seeds = standIns.map((s, i) => {
    let near = 0;
    draft.cameras.forEach((camera, k) => {
      if (distanceM(camera, s.point) < distanceM(draft.cameras[near], s.point)) near = k;
    });
    return { id: nodeId(stops.length + i + 1), lng: s.point[0], lat: s.point[1], piece: s.piece, near };
  });
  const nodes = [...stops, ...seeds];
  const at = (n) => [n.lng, n.lat];

  const edges = new Set();
  const degree = new Map(nodes.map((n) => [n.id, 0]));
  const link = (a, b) => {
    const key = edgeKey(a.id, b.id);
    if (a.id === b.id || edges.has(key)) return;
    edges.add(key);
    degree.set(a.id, degree.get(a.id) + 1);
    degree.set(b.id, degree.get(b.id) + 1);
  };

  // The road itself: consecutive cameras on the same piece are neighbours.
  // Nothing links one piece of road to another -- across a jump the two
  // groups of cameras are simply not connected, and it is the widening
  // search, by distance, that gets from one to the other.
  route.legs.forEach((leg, i) => {
    if (!leg.jump) link(stops[i], stops[i + 1]);
  });

  const nearest = (node, pool) =>
    pool
      .filter((other) => other.id !== node.id && other.piece === node.piece)
      .map((other) => ({ other, d: distanceM(at(node), at(other)) }))
      .sort((a, b) => a.d - b.d);

  // Kept sparse on purpose: a camera with a dozen neighbours would wake most
  // of the network on every sighting, which is the opposite of the point.
  for (const seed of seeds) {
    let linked = degree.get(seed.id);
    for (const { other, d } of nearest(seed, nodes)) {
      if (linked >= 3 || d > 460) break;
      if (degree.get(other.id) >= (other.stop ? 5 : 4)) continue;
      link(seed, other);
      linked += 1;
    }
  }
  // Every camera with footage gets at least three stand-in neighbours, so a
  // sighting always has somewhere to send an alert besides the next camera.
  for (const stop of stops) {
    for (const { other, d } of nearest(stop, seeds)) {
      const have = seeds.filter((s) => edges.has(edgeKey(stop.id, s.id))).length;
      if (have >= 3 || d > 520) break;
      link(stop, other);
    }
  }

  return {
    nodes,
    edges: [...edges].map((key) => key.split("|")),
    route,
    pace: draft.pace || DEFAULT_PACE_KMH,
    placeholder: Boolean(draft.placeholder),
  };
}

export function adjacency(network) {
  const map = new Map(network.nodes.map((n) => [n.id, new Set()]));
  for (const [a, b] of network.edges) {
    map.get(a)?.add(b);
    map.get(b)?.add(a);
  }
  return map;
}

export function cameraLabel(node) {
  return `CAM ${node.id.replace(/^c/, "")}`;
}

/** Total length of a drawn piece, in metres. */
export function pieceLength(piece) {
  return piece.length < 2 ? 0 : measure(piece).at(-1);
}
