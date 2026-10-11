// Dev-server only: lets the route-drawing page at /live/wow/draw record what
// is drawn straight to client/public/wow/network.json, so the demo page (and
// anyone reading the repo folder) picks it up without a copy-and-paste step.
//
// It writes one fixed file, accepts only a small JSON body of the expected
// shape, and exists only while `vite` is serving: a production build has no
// such endpoint and the drawing page falls back to the browser's storage.

import fs from "node:fs";
import path from "node:path";

const ENDPOINT = "/__wow/network";
const MAX_BYTES = 256 * 1024;

function isPoint(value) {
  return Array.isArray(value) && value.length === 2 && value.every(Number.isFinite);
}

function isDraft(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    Array.isArray(value.cameras) &&
    value.cameras.length <= 32 &&
    value.cameras.every((camera) => camera === null || isPoint(camera)) &&
    Array.isArray(value.pieces) &&
    value.pieces.length <= 16 &&
    value.pieces.every((piece) => Array.isArray(piece) && piece.length <= 2000 && piece.every(isPoint))
  );
}

// `dir` is where public/wow lives; defaults to the serving app's own public/wow.
// frontend-v3 passes client's, so both consoles write the one network.json.
export default function wowRecorder({ dir } = {}) {
  return {
    name: "wow-recorder",
    apply: "serve",
    configureServer(server) {
      const target = path.resolve(dir ?? path.join(server.config.root, "public", "wow"), "network.json");
      server.middlewares.use(ENDPOINT, (request, response) => {
        const reply = (status, body) => {
          response.statusCode = status;
          response.setHeader("Content-Type", "application/json");
          response.end(JSON.stringify(body));
        };
        if (request.method !== "POST") return reply(405, { error: "POST only" });
        let size = 0;
        const chunks = [];
        request.on("data", (chunk) => {
          size += chunk.length;
          if (size > MAX_BYTES) request.destroy();
          else chunks.push(chunk);
        });
        request.on("end", () => {
          try {
            const draft = JSON.parse(Buffer.concat(chunks).toString("utf8"));
            if (!isDraft(draft)) return reply(422, { error: "not a route draft" });
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, `${JSON.stringify(draft, null, 2)}\n`);
            return reply(200, { saved: "client/public/wow/network.json" });
          } catch {
            return reply(400, { error: "unreadable JSON" });
          }
        });
        return undefined;
      });
    },
  };
}
