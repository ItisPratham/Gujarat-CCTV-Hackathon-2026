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

/** Shortest signed turn from one bearing to another, in degrees. */
export function turnDeg(from, to) {
  return ((to - from + 540) % 360) - 180;
}

/**
 * How far along a measured polyline the point nearest to `target` lies,
 * looking only at or after `from` metres -- so stops projected in order can
 * never land behind one another on a route that doubles back.
 */
export function projectOnLine(line, cumulative, target, from = 0) {
  const k = Math.cos(target[1] * RAD);
  let best = from;
  let bestGap = Infinity;
  for (let i = 1; i < line.length; i += 1) {
    if (cumulative[i] < from) continue;
    const a = line[i - 1];
    const b = line[i];
    const ax = (a[0] - target[0]) * k;
    const ay = a[1] - target[1];
    const bx = (b[0] - target[0]) * k;
    const by = b[1] - target[1];
    const dx = bx - ax;
    const dy = by - ay;
    const span = dx * dx + dy * dy;
    let w = span === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / span));
    let along = cumulative[i - 1] + (cumulative[i] - cumulative[i - 1]) * w;
    if (along < from) {
      along = from;
      w = (from - cumulative[i - 1]) / (cumulative[i] - cumulative[i - 1] || 1);
    }
    const gap = Math.hypot(ax + dx * w, ay + dy * w);
    if (gap < bestGap) {
      bestGap = gap;
      best = along;
    }
  }
  return best;
}

/** The stretch of a measured polyline between two distances along it. */
export function sliceBetween(line, cumulative, from, to) {
  const start = pointAlong(line, cumulative, from);
  const end = pointAlong(line, cumulative, to);
  const middle = line.filter((_p, i) => cumulative[i] > from && cumulative[i] < to);
  return [start.point, ...middle, end.point];
}

/** Douglas-Peucker, in metres: drops the points a routed line does not need. */
export function simplify(line, toleranceM = 4) {
  if (line.length < 3) return line;
  const keep = new Array(line.length).fill(false);
  keep[0] = true;
  keep[line.length - 1] = true;
  const stack = [[0, line.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let worst = 0;
    let index = -1;
    const pair = [line[a], line[b]];
    const measured = [0, distanceM(line[a], line[b])];
    for (let i = a + 1; i < b; i += 1) {
      const along = projectOnLine(pair, measured, line[i]);
      const w = measured[1] ? along / measured[1] : 0;
      const foot = [pair[0][0] + (pair[1][0] - pair[0][0]) * w, pair[0][1] + (pair[1][1] - pair[0][1]) * w];
      const off = distanceM(line[i], foot);
      if (off > worst) {
        worst = off;
        index = i;
      }
    }
    if (worst > toleranceM) {
      keep[index] = true;
      stack.push([a, index], [index, b]);
    }
  }
  return line.filter((_p, i) => keep[i]);
}
