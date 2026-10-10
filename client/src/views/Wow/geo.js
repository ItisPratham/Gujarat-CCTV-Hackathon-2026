// Small-area geometry for the hand-off demo. The network spans a couple of
// kilometres, so an equirectangular projection around a reference latitude is
// accurate to well under a metre -- no geodesy library needed.

const EARTH_M = 6371000;
const RAD = Math.PI / 180;

export function distanceM(a, b) {
  const x = (b[0] - a[0]) * RAD * Math.cos(((a[1] + b[1]) / 2) * RAD);
  const y = (b[1] - a[1]) * RAD;
  return Math.hypot(x, y) * EARTH_M;
}

/** Compass bearing in degrees from a to b ([lng, lat] pairs). */
export function bearingDeg(a, b) {
  const x = (b[0] - a[0]) * Math.cos(((a[1] + b[1]) / 2) * RAD);
  const y = b[1] - a[1];
  return (Math.atan2(x, y) / RAD + 360) % 360;
}

/** The point `metres` from `origin` along `bearing`. */
export function offsetM(origin, bearing, metres) {
  const d = metres / EARTH_M / RAD;
  return [
    origin[0] + (d * Math.sin(bearing * RAD)) / Math.cos(origin[1] * RAD),
    origin[1] + d * Math.cos(bearing * RAD),
  ];
}

/** Cumulative length at each vertex of a [lng, lat] polyline. */
export function measure(line) {
  const cumulative = [0];
  for (let i = 1; i < line.length; i += 1) {
    cumulative.push(cumulative[i - 1] + distanceM(line[i - 1], line[i]));
  }
  return cumulative;
}

/** Position and heading `d` metres along a measured polyline. */
export function pointAlong(line, cumulative, d) {
  const total = cumulative[cumulative.length - 1];
  const clamped = Math.max(0, Math.min(total, d));
  let i = 1;
  while (i < cumulative.length - 1 && cumulative[i] < clamped) i += 1;
  const span = cumulative[i] - cumulative[i - 1] || 1;
  const w = (clamped - cumulative[i - 1]) / span;
  const a = line[i - 1];
  const b = line[i];
  return {
    point: [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w],
    bearing: bearingDeg(a, b),
    segment: i,
  };
}

/** The polyline from its start up to `d` metres along it. */
export function sliceAlong(line, cumulative, d) {
  const { point, segment } = pointAlong(line, cumulative, d);
  return [...line.slice(0, segment), point];
}

/** Shortest signed turn from one bearing to another, in degrees. */
export function turnDeg(from, to) {
  return ((to - from + 540) % 360) - 180;
}
