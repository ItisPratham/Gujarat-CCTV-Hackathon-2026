// A small runnable check of the show timeline's false match.
//   node client/src/views/Wow/engine.check.mjs
//
// It builds a schedule from a made-up show (a synthetic plate, no footage) and
// a made-up network with one jump, and fails loudly if the false match stops
// behaving. No framework: plain asserts.

import assert from "node:assert/strict";
import { register } from "node:module";

// network.js imports a .json file without the import attribute Node wants, and
// the engine imports network.js. Let Node read it as JSON anyway.
register(
  "data:text/javascript," +
    encodeURIComponent(
      `export async function load(url, context, next) {
         return next(url, url.endsWith(".json") ? { ...context, importAttributes: { type: "json" } } : context);
       }`,
    ),
);
const { beatAt, buildSchedule, nearMissPlate, nodeStateAt, phaseAt } = await import("./engine.js");

// Three cameras with footage in a row: 1 -> 2 is a road, 2 -> 3 is a jump.
// c04 and c05 are camera 2's neighbours; c06 and c08 are only reached by the
// widened search; c07 is back along the road, behind the vehicle.
const nodes = [
  { id: "c01", stop: 1, lng: 72.54, lat: 23.0 },
  { id: "c02", stop: 2, lng: 72.542, lat: 23.0 },
  { id: "c03", stop: 3, lng: 72.547, lat: 23.0 },
  { id: "c04", lng: 72.5425, lat: 23.001, near: 1 },
  { id: "c05", lng: 72.544, lat: 23.0008, near: 1 },
  { id: "c06", lng: 72.5455, lat: 23.0005, near: 2 },
  { id: "c07", lng: 72.5395, lat: 23.0005, near: 0 },
  { id: "c08", lng: 72.5465, lat: 22.9985, near: 2 },
];
const network = {
  nodes,
  edges: [["c01", "c02"], ["c02", "c04"], ["c02", "c05"], ["c01", "c07"]],
  route: { legs: [{ jump: false, metres: 200, gap: 200 }, { jump: true, metres: null, gap: 520 }] },
  pace: 60,
};
const show = {
  plate: "XX00Y1234",
  stops: [1, 2, 3].map(() => ({ duration: 10, lock: { t: 5 } })),
};

const schedule = buildSchedule(show, network);
const jump = schedule.stops[1];
const next = schedule.stops[2];
const leg = schedule.legs[1];

// The old jump search was 7 s + three 2.7 s steps.
const footage = show.stops[1].duration - show.stops[1].lock.t + show.stops[2].lock.t;
const oldSeconds = footage + 7 + 2.7 * 3;
assert.ok(leg.seconds - oldSeconds >= 8, `jump leg only ${leg.seconds - oldSeconds} s longer`);
assert.ok(Math.abs(next.start - jump.end - leg.search) < 1e-9);

// The lost phase walks 0 -> 1 -> 2 -> 3 -> 4, in order, and ends at the next camera.
const beats = [];
for (let T = jump.end; T < next.start; T += 0.05) {
  const phase = phaseAt(schedule, T);
  if (phase.phase !== "lost") continue;
  const beat = beatAt(schedule, phase, T);
  if (beats.at(-1) !== beat) beats.push(beat);
}
assert.deepEqual(beats, [0, 1, 2, 3, 4]);

// The decoy: a widened camera that is not the next stop, nearest the last sighting,
// reading the watched plate with exactly one character changed.
assert.ok(jump.widened.includes(jump.decoyNodeId), "decoy is not in the widened search");
assert.notEqual(jump.decoyNodeId, next.nodeId);
assert.ok(!jump.alerted.includes(jump.decoyNodeId), "decoy is a neighbour, not in the widened search");
assert.equal(jump.decoyNodeId, "c06");
assert.equal(jump.decoyPlate.length, show.plate.length);
assert.equal([...jump.decoyPlate].filter((ch, i) => ch !== show.plate[i]).length, 1);
assert.equal(nearMissPlate("AB19"), "AB10");
assert.equal(nearMissPlate("AB1Z"), "AB1A");
assert.equal(nearMissPlate("AB1C"), "AB1D");

// Flagged and rejected, the decoy camera is still searching: never "spotted".
for (const T of [jump.decoyAt + 0.1, jump.rejectAt + 0.1, next.start - 0.1]) {
  assert.equal(nodeStateAt(schedule, jump.decoyNodeId, T), "armed");
}
assert.ok(jump.rejectAt > jump.decoyAt && next.start > jump.rejectAt);

// A pure function of the inputs: the same schedule twice.
const again = buildSchedule(show, network);
assert.equal(again.stops[1].decoyNodeId, jump.decoyNodeId);
assert.equal(again.stops[1].decoyPlate, jump.decoyPlate);

console.log(
  `ok: jump leg ${leg.seconds.toFixed(1)} s (was ${oldSeconds.toFixed(1)} s); lost beats ${beats.join("-")}; ` +
    `decoy ${jump.decoyNodeId} reads ${jump.decoyPlate} at +${(jump.decoyAt - jump.end).toFixed(1)} s, rejected at +${(jump.rejectAt - jump.end).toFixed(1)} s`,
);
