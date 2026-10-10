// The camera network the demo runs on: where cameras are, and which ones are
// neighbours. It is deliberately not the registry -- this proof of concept
// reads nothing from the backend. The seven "stop" cameras have footage; the
// rest are stand-ins that show how the neighbours of a sighting behave.
//
// Positions here are placeholders. Edit mode on the page (press E) lets them
// be dragged into place; the result lives in this browser's localStorage and
// can be exported as JSON.

import { bearingDeg, distanceM, offsetM } from "./geo.js";

const STORAGE_KEY = "wow-network-v1";
const LOCAL_FILE = "/wow/network.json";

// A placeholder corridor in Ahmedabad: seven cameras roughly 200 m apart.
const PLACEHOLDER_STOPS = [
  [72.5562, 23.0489],
  [72.5571, 23.0506],
  [72.5589, 23.0518],
  [72.5607, 23.0531],
  [72.5611, 23.055],
  [72.5628, 23.0563],
  [72.5647, 23.0571],
];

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

/** Stand-in cameras scattered either side of the route, a few per stop. */
export function scatterSeeds(stops, count = 28) {
  const random = seeded(20261012);
  const seeds = [];
  const taken = stops.map((s) => [s.lng, s.lat]);
  // Rounds push further from the road each time; a point that lands on top
  // of another camera is skipped, so keep going until the count is met.
  for (let round = 0; round < 12 && seeds.length < count; round += 1) {
    for (let i = 0; i < stops.length && seeds.length < count; i += 1) {
      const here = [stops[i].lng, stops[i].lat];
      const next = stops[Math.min(i + 1, stops.length - 1)];
      const prev = stops[Math.max(i - 1, 0)];
      const along = bearingDeg([prev.lng, prev.lat], [next.lng, next.lat]);
      const side = (round + i) % 2 === 0 ? 90 : -90;
      const bearing = along + side + (random() - 0.5) * 80;
      const reach = 110 + (round % 4) * 80 + random() * 70;
      const point = offsetM(here, bearing, reach);
      if (taken.some((other) => distanceM(other, point) < 70)) continue;
      taken.push(point);
      seeds.push({ lng: point[0], lat: point[1] });
    }
  }
  return seeds;
}

/**
 * Neighbour links: the route itself, then each stand-in to the cameras
 * nearest it. Kept sparse on purpose -- a camera with a dozen neighbours
 * would wake most of the network on every sighting, which is the opposite of
 * the point.
 */
export function autoConnect(nodes) {
  const edges = new Set();
  const key = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const stops = nodes.filter((n) => n.stop).sort((a, b) => a.stop - b.stop);
  for (let i = 1; i < stops.length; i += 1) edges.add(key(stops[i - 1].id, stops[i].id));

  const degree = new Map(nodes.map((n) => [n.id, 0]));
  for (const edge of edges) for (const id of edge.split("|")) degree.set(id, degree.get(id) + 1);

  for (const node of nodes.filter((n) => !n.stop)) {
    const ranked = nodes
      .filter((other) => other.id !== node.id)
      .map((other) => ({ other, d: distanceM([node.lng, node.lat], [other.lng, other.lat]) }))
      .sort((a, b) => a.d - b.d);
    let linked = 0;
    for (const { other, d } of ranked) {
      if (linked >= 2 || d > 420) break;
      const limit = other.stop ? 6 : 3;
      if (degree.get(other.id) >= limit) continue;
      const k = key(node.id, other.id);
      if (edges.has(k)) {
        linked += 1;
        continue;
      }
      edges.add(k);
      degree.set(node.id, degree.get(node.id) + 1);
      degree.set(other.id, degree.get(other.id) + 1);
      linked += 1;
    }
  }
  // Every camera with footage gets at least three stand-in neighbours, so a
  // sighting always has somewhere to send an alert besides the next stop.
  for (const stop of stops) {
    const linkedSeeds = () => nodes.filter((n) => !n.stop && edges.has(key(stop.id, n.id))).length;
    const nearest = nodes
      .filter((n) => !n.stop && !edges.has(key(stop.id, n.id)))
      .map((n) => ({ n, d: distanceM([stop.lng, stop.lat], [n.lng, n.lat]) }))
      .sort((a, b) => a.d - b.d);
    for (const { n, d } of nearest) {
      if (linkedSeeds() >= 3 || d > 520) break;
      edges.add(key(stop.id, n.id));
    }
  }
  return [...edges].map((edge) => edge.split("|"));
}

function withIds(stopPoints, seedPoints) {
  const nodes = stopPoints.map((p, i) => ({ id: nodeId(i + 1), lng: p.lng, lat: p.lat, stop: i + 1 }));
  seedPoints.forEach((p, i) => nodes.push({ id: nodeId(stopPoints.length + i + 1), lng: p.lng, lat: p.lat }));
  return nodes;
}

export function buildDefaultNetwork(stopCount = 7) {
  const stops = PLACEHOLDER_STOPS.slice(0, stopCount).map(([lng, lat]) => ({ lng, lat }));
  const nodes = withIds(stops, scatterSeeds(stops));
  return { version: 1, placeholder: true, nodes, edges: autoConnect(nodes) };
}

/** Replace the stand-ins with a fresh scatter around the current stops. */
export function rescatter(network, count = 28) {
  const stops = network.nodes.filter((n) => n.stop).sort((a, b) => a.stop - b.stop);
  const nodes = withIds(stops, scatterSeeds(stops, count));
  return { ...network, placeholder: false, nodes, edges: autoConnect(nodes) };
}

export function nextNodeId(network) {
  const used = new Set(network.nodes.map((n) => n.id));
  let n = network.nodes.length + 1;
  while (used.has(nodeId(n))) n += 1;
  return nodeId(n);
}

export function isValidNetwork(value, stopCount) {
  if (!value || !Array.isArray(value.nodes) || !Array.isArray(value.edges)) return false;
  const ids = new Set();
  for (const node of value.nodes) {
    if (typeof node.id !== "string" || !Number.isFinite(node.lng) || !Number.isFinite(node.lat)) return false;
    ids.add(node.id);
  }
  const stops = value.nodes.filter((n) => n.stop).map((n) => n.stop).sort((a, b) => a - b);
  if (stops.length !== stopCount || stops.some((s, i) => s !== i + 1)) return false;
  return value.edges.every((e) => Array.isArray(e) && e.length === 2 && ids.has(e[0]) && ids.has(e[1]));
}

export function edgeKey(a, b) {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

/** True for a link between two consecutive stop cameras: the vehicle's own path. */
export function isRouteEdge(network, a, b) {
  const stopOf = new Map(network.nodes.filter((n) => n.stop).map((n) => [n.id, n.stop]));
  return stopOf.has(a) && stopOf.has(b) && Math.abs(stopOf.get(a) - stopOf.get(b)) === 1;
}

/**
 * One entry per link, and the route links always present: the demo is a
 * vehicle moving from each stop camera to the next, so those two must be
 * neighbours whatever else has been edited.
 */
export function normaliseNetwork(network) {
  const keys = new Set(network.edges.filter(([a, b]) => a !== b).map(([a, b]) => edgeKey(a, b)));
  const stops = network.nodes.filter((n) => n.stop).sort((a, b) => a.stop - b.stop);
  for (let i = 1; i < stops.length; i += 1) keys.add(edgeKey(stops[i - 1].id, stops[i].id));
  return { ...network, edges: [...keys].map((key) => key.split("|")) };
}

/** Saved in this browser first, then an optional local file, then the placeholder. */
export async function loadNetwork(stopCount) {
  try {
    const stored = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || "null");
    if (isValidNetwork(stored, stopCount)) return normaliseNetwork(stored);
  } catch {
    // unreadable storage is the same as none
  }
  try {
    const response = await fetch(LOCAL_FILE, { cache: "no-store" });
    if (response.ok && (response.headers.get("content-type") || "").includes("json")) {
      const fromFile = await response.json();
      if (isValidNetwork(fromFile, stopCount)) return normaliseNetwork(fromFile);
    }
  } catch {
    // no local file: fall through to the placeholder
  }
  return buildDefaultNetwork(stopCount);
}

export function saveNetwork(network) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...network, placeholder: false }));
  } catch {
    // storage full or blocked: the edit still applies for this session
  }
}

export function clearSavedNetwork() {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // nothing to clear
  }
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
