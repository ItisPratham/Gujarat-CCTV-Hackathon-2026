// The road the vehicle is drawn along, and where it is on it at show time T.

import { bearingDeg, distanceM, measure, offsetM } from "./geo.js";
import { getMapboxToken } from "../../lib/mapbox.js";

const CACHE_KEY = "wow-route-v2";
// The vehicle is drawn arriving from, and leaving towards, a little beyond
// the first and last cameras.
const LEAD_M = 110;

function straightRoute(points) {
  return { line: points, joints: points.map((_p, i) => i), source: "straight" };
}

/** One leg along the roads, or null when the routed answer makes no sense for it. */
async function routedLeg(a, b, token) {
  const pair = `${a[0].toFixed(5)},${a[1].toFixed(5)};${b[0].toFixed(5)},${b[1].toFixed(5)}`;
  const url =
    `https://api.mapbox.com/directions/v5/mapbox/driving/${pair}` +
    `?geometries=geojson&overview=full&access_token=${token}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(6000) });
  if (!response.ok) return null;
  const line = (await response.json()).routes?.[0]?.geometry?.coordinates;
  if (!Array.isArray(line) || line.length < 2) return null;
  // A camera placed off any road, or the wrong side of a one-way street,
  // comes back as a long detour or snapped somewhere else: draw that leg
  // straight instead.
  const direct = distanceM(a, b);
  const detour = measure(line).at(-1) > direct * 1.9 + 40;
  const snappedAway = distanceM(line[0], a) > 60 || distanceM(line.at(-1), b) > 60;
  return detour || snappedAway ? null : line;
}

/**
 * A line through the stop cameras that follows the roads where it can, from
 * Mapbox Directions, one leg at a time so a single awkward leg only costs
 * itself. Cached per set of positions. With no token or no network it is
 * straight segments throughout.
 *
 * `joints[i]` is the index in `line` of stop i.
 */
export async function loadRoute(stopPoints) {
  const key = stopPoints.map((p) => `${p[0].toFixed(5)},${p[1].toFixed(5)}`).join(";");
  try {
    const cached = JSON.parse(window.localStorage.getItem(CACHE_KEY) || "null");
    if (cached?.key === key && Array.isArray(cached.line) && Array.isArray(cached.joints)) {
      return { line: cached.line, joints: cached.joints, source: "roads" };
    }
  } catch {
    // unreadable cache: fetch again
  }
  const token = getMapboxToken();
  if (!token) return straightRoute(stopPoints);

  const legs = await Promise.all(
    stopPoints.slice(1).map((b, i) => routedLeg(stopPoints[i], b, token).catch(() => null)),
  );
  if (legs.every((leg) => leg === null)) return straightRoute(stopPoints);

  const line = [stopPoints[0]];
  const joints = [0];
  legs.forEach((leg, i) => {
    // Each leg ends exactly on its camera, so the vehicle passes the pin.
    if (leg) line.push(...leg.slice(1, -1));
    line.push(stopPoints[i + 1]);
    joints.push(line.length - 1);
  });
  try {
    window.localStorage.setItem(CACHE_KEY, JSON.stringify({ key, line, joints }));
  } catch {
    // the cache is a convenience
  }
  return { line, joints, source: "roads" };
}

/** The route with its lead-in and lead-out, measured, with each stop located on it. */
export function prepareRoute(route) {
  const inner = route.line;
  const first = offsetM(inner[0], bearingDeg(inner[1], inner[0]), LEAD_M);
  const last = offsetM(inner.at(-1), bearingDeg(inner.at(-2), inner.at(-1)), LEAD_M);
  const line = [first, ...inner, last];
  const cumulative = measure(line);
  return {
    line,
    cumulative,
    stopAt: route.joints.map((index) => cumulative[index + 1]),
    total: cumulative.at(-1),
    source: route.source,
  };
}

/** Metres along the prepared route at show time T. */
export function travelledAt(schedule, prepared, T) {
  const { stops } = schedule;
  const { stopAt, total } = prepared;
  const first = stops[0];
  if (T <= first.lock) {
    const w = Math.max(0, (T - first.start) / (first.lock - first.start));
    return stopAt[0] - LEAD_M * (1 - w) * 0.85;
  }
  for (let i = 0; i < stops.length - 1; i += 1) {
    if (T < stops[i + 1].lock) {
      const w = (T - stops[i].lock) / (stops[i + 1].lock - stops[i].lock);
      return stopAt[i] + (stopAt[i + 1] - stopAt[i]) * w;
    }
  }
  const last = stops.at(-1);
  const w = Math.min(1, (T - last.lock) / Math.max(0.1, last.end - last.lock + 2));
  return Math.min(total, stopAt.at(-1) + LEAD_M * 0.85 * w);
}
