// The road the vehicle is drawn along, and where it is on it at show time T.
//
// The route is one or more separate pieces of road. A camera belongs to the
// piece that passes closest to it. Where two consecutive cameras sit on
// different pieces there is no known road between them, and that leg is a
// jump: after the first camera the map follows a guess (the "ghost" road),
// the guess is withdrawn when the track is called lost, and the vehicle next
// appears at the second camera with nothing drawn in between.

import { bearingDeg, distanceM, measure, offsetM, pointAlong, projectOnLine, sliceBetween } from "./geo.js";

// The vehicle is drawn arriving from, and leaving towards, a little beyond
// the first and last cameras on each piece.
const LEAD_M = 90;
// How much road a camera actually sees, either side of where it stands. Past
// this the vehicle is out of every camera's view and its position is a guess.
const SIGHT_BEFORE_M = 55;
const SIGHT_AFTER_M = 40;
// The dotted estimate is pulled back over this long once the track is lost.
export const WITHDRAW_SECONDS = 1.1;

/** Which piece each camera is on, and how far along it. Cameras are in travel order, and so are pieces. */
function assignStops(cameras, pieces) {
  const stops = [];
  let piece = 0;
  let from = 0;
  for (const camera of cameras) {
    let best = null;
    for (let p = piece; p < pieces.length; p += 1) {
      const start = p === piece ? from : 0;
      const at = projectOnLine(pieces[p].line, pieces[p].cumulative, camera, start);
      const astray = distanceM(camera, pointAlong(pieces[p].line, pieces[p].cumulative, at).point);
      if (best === null || astray < best.astray - 1) best = { piece: p, at, astray };
    }
    stops.push(best);
    piece = best.piece;
    from = best.at + 1;
  }
  return stops;
}

/** A piece with room before its first camera and after its last, added where it was drawn too short. */
function withLeads(line, firstAt, lastAt) {
  let out = line;
  let shift = 0;
  if (firstAt < LEAD_M) {
    shift = LEAD_M - firstAt;
    out = [offsetM(out[0], bearingDeg(out[1], out[0]), shift), ...out];
  }
  const total = measure(line).at(-1);
  if (total - lastAt < LEAD_M) {
    out = [...out, offsetM(out.at(-1), bearingDeg(out.at(-2), out.at(-1)), LEAD_M - (total - lastAt))];
  }
  return { line: out, shift };
}

/** A made-up road onwards from a camera, for when no better guess was recorded. */
function inventGhost(from, heading) {
  const line = [from];
  let at = from;
  for (const [turn, metres] of [[18, 80], [-34, 110], [42, 90], [-12, 130], [28, 120]]) {
    at = offsetM(at, heading + turn, metres);
    line.push(at);
  }
  return line;
}

/**
 * The route measured and ready to animate.
 *
 * `stops[i]` says which piece camera i is on, where along it, and how far the
 * camera stands from the line (`astray`). `legs[i]` is the leg from camera i
 * to camera i + 1: its length along the road, or a jump when there is none.
 * `ghosts[i]` is the guessed road after camera i, for each jump.
 */
export function prepareRoute(draft) {
  const cameras = draft.cameras;
  const drawn = (draft.pieces || []).filter((piece) => piece.length >= 2);
  // Nothing drawn yet: straight lines through the cameras, as one piece.
  const lines = drawn.length > 0 ? drawn : [cameras];
  let pieces = lines.map((line) => ({ line, cumulative: measure(line) }));
  let stops = assignStops(cameras, pieces);

  pieces = pieces.map((piece, p) => {
    const mine = stops.filter((stop) => stop.piece === p);
    if (mine.length === 0) return { ...piece, drawn: piece.line, total: piece.cumulative.at(-1) };
    const { line, shift } = withLeads(piece.line, mine[0].at, mine.at(-1).at);
    for (const stop of mine) stop.at += shift;
    const cumulative = measure(line);
    return { line, drawn: piece.line, cumulative, total: cumulative.at(-1) };
  });

  const legs = stops.slice(1).map((next, i) => {
    const jump = next.piece !== stops[i].piece;
    return { jump, metres: jump ? null : next.at - stops[i].at, gap: distanceM(cameras[i], cameras[i + 1]) };
  });

  // What each camera sees, never reaching more than 40% into the gap to the
  // next camera on the same road: between two sightings there is always road
  // nobody is watching. A camera before a jump sees the vehicle up to where
  // it stands; what happens after that is the ghost's business.
  stops = stops.map((stop, i) => {
    const prev = stops[i - 1];
    const next = stops[i + 1];
    const gapBefore = prev && prev.piece === stop.piece ? stop.at - prev.at : Infinity;
    const gapAfter = next && next.piece === stop.piece ? next.at - stop.at : Infinity;
    return {
      ...stop,
      seenFrom: Math.max(0, stop.at - Math.min(SIGHT_BEFORE_M, gapBefore * 0.4)),
      seenTo: legs[i]?.jump ? stop.at : stop.at + Math.min(SIGHT_AFTER_M, gapAfter * 0.4),
    };
  });

  const ghosts = {};
  legs.forEach((leg, i) => {
    if (!leg.jump) return;
    const piece = pieces[stops[i].piece];
    const here = pointAlong(piece.line, piece.cumulative, stops[i].at);
    const recorded = draft.ghosts?.[i];
    const line = Array.isArray(recorded) && recorded.length >= 2 ? [here.point, ...recorded.slice(1)] : inventGhost(here.point, here.bearing);
    const cumulative = measure(line);
    ghosts[i] = { line, cumulative, total: cumulative.at(-1) };
  });

  return { pieces, stops, legs, ghosts };
}

function clamp01(value) {
  return Math.max(0, Math.min(1, value));
}

/** How far down the ghost road the estimate has got, pulled back in once the track is lost. */
function ghostReach(stop, ghost, T) {
  const ran = Math.min(ghost.total, stop.speed * (Math.min(T, stop.lostAt) - stop.lock));
  if (T < stop.lostAt) return ran;
  const w = clamp01((T - stop.lostAt) / WITHDRAW_SECONDS);
  const kept = Math.min(ran, SIGHT_AFTER_M);
  return ran - (ran - kept) * (w * w * (3 - 2 * w));
}

/**
 * Where the vehicle is at show time T, and how sure anyone is.
 *
 * mode is "hidden" (not seen yet), "seen" (in a camera's view), "inferred"
 * (between cameras, position estimated) or "lost" (overdue at every alerted
 * camera; `origin` is where it was last seen).
 */
export function vehicleAt(schedule, route, T) {
  const { stops } = schedule;
  let k = -1;
  stops.forEach((stop, i) => {
    if (T >= stop.lock) k = i;
  });
  const place = (pieceIndex, d, mode) => {
    const piece = route.pieces[pieceIndex];
    const at = pointAlong(piece.line, piece.cumulative, Math.max(0, Math.min(piece.total, d)));
    return { mode, piece: pieceIndex, d, point: at.point, bearing: at.bearing };
  };
  const seenBy = (i, d) => d >= route.stops[i].seenFrom && d <= route.stops[i].seenTo;

  // Coming up to camera i: unknown to the system until that camera sees it.
  const approaching = (i, fallback) => {
    const here = route.stops[i];
    const from = Math.max(0, here.at - LEAD_M * 0.85);
    const w = clamp01((T - stops[i].start) / (stops[i].lock - stops[i].start));
    const d = here.at - (here.at - from) * (1 - w);
    if (T < stops[i].start || d < here.seenFrom) return fallback;
    return place(here.piece, d, "seen");
  };

  if (k === -1) return approaching(0, { mode: "hidden", piece: route.stops[0].piece, d: 0, point: null });

  const here = route.stops[k];
  const speed = stops[k].speed;
  const next = stops[k + 1];
  if (!next) {
    const d = Math.min(route.pieces[here.piece].total, here.at + speed * (T - stops[k].lock));
    return place(here.piece, d, seenBy(k, d) ? "seen" : "inferred");
  }

  if (!stops[k].jump) {
    const there = route.stops[k + 1];
    const w = (T - stops[k].lock) / (next.lock - stops[k].lock);
    const d = here.at + (there.at - here.at) * w;
    return place(here.piece, d, seenBy(k, d) || seenBy(k + 1, d) ? "seen" : "inferred");
  }

  // A jump. Until the track is called lost the estimate runs on down the
  // ghost road; after that there is only the place it was last seen, until
  // the camera that finds it has it in view.
  const ghost = route.ghosts[k];
  if (T < stops[k].lostAt) {
    const g = ghostReach(stops[k], ghost, T);
    const at = pointAlong(ghost.line, ghost.cumulative, g);
    return { mode: g <= SIGHT_AFTER_M ? "seen" : "inferred", piece: here.piece, ghost: k, d: g, point: at.point, bearing: at.bearing };
  }
  const origin = ghost.line[0];
  return approaching(k + 1, { mode: "lost", piece: here.piece, d: here.at, point: origin, origin });
}

/** The trail so far, as lines: solid where a camera saw the vehicle, dotted where it is inferred. */
export function trailAt(schedule, route, T) {
  const { stops } = schedule;
  const now = vehicleAt(schedule, route, T);
  const seen = [];
  const inferred = [];

  route.pieces.forEach((piece, p) => {
    const mine = route.stops.map((stop, i) => ({ ...stop, i })).filter((stop) => stop.piece === p);
    if (mine.length === 0) return;
    const first = mine[0];
    // Nothing is known on this piece until its first camera has the vehicle in view.
    const onThis = now.piece === p && now.ghost === undefined && (now.mode === "seen" || now.mode === "inferred");
    const started = T >= stops[first.i].lock || (onThis && now.d >= first.seenFrom);
    if (!started) return;
    // Off this piece, what stays is everything up to where its last camera
    // lost sight of the vehicle.
    const reach = onThis ? now.d : mine.at(-1).seenTo;

    let cursor = first.seenFrom;
    for (const stop of mine) {
      if (reach <= cursor) break;
      if (stop.seenFrom > cursor) {
        inferred.push(sliceBetween(piece.line, piece.cumulative, cursor, Math.min(stop.seenFrom, reach)));
        cursor = stop.seenFrom;
      }
      if (reach > cursor) {
        seen.push(sliceBetween(piece.line, piece.cumulative, cursor, Math.min(stop.seenTo, reach)));
        cursor = stop.seenTo;
      }
    }
    if (reach > cursor) inferred.push(sliceBetween(piece.line, piece.cumulative, cursor, reach));
  });

  // The guess after a jump: drawn while it is believed, withdrawn once the
  // track is lost, gone for good when the vehicle turns up somewhere else.
  for (const [key, ghost] of Object.entries(route.ghosts)) {
    const k = Number(key);
    const stop = stops[k];
    const next = stops[k + 1];
    if (T < stop.lock || (next && T >= next.start)) continue;
    const g = ghostReach(stop, ghost, T);
    if (g <= 0.5) continue;
    seen.push(sliceBetween(ghost.line, ghost.cumulative, 0, Math.min(g, SIGHT_AFTER_M)));
    if (g > SIGHT_AFTER_M) inferred.push(sliceBetween(ghost.line, ghost.cumulative, SIGHT_AFTER_M, g));
  }

  return { seen, inferred, now };
}
