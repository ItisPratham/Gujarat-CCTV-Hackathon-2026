// Ported from frontend/app.js's api() helper -- same base path, same error
// shape (HTTP status + parsed `detail` when present), same content-type
// sniffing so a plain-text/PDF response doesn't get force-parsed as JSON.
export const API = "/api";

export async function api(path, opts = {}) {
  const resp = await fetch(API + path, opts);
  if (!resp.ok) {
    let detail = resp.statusText;
    try {
      const body = await resp.json();
      detail = JSON.stringify(body.detail ?? body);
    } catch (_) {
      // response wasn't JSON; keep statusText
    }
    throw new Error(`${resp.status}: ${detail}`);
  }
  const ct = resp.headers.get("content-type") || "";
  if (resp.status === 204) return null;
  return ct.includes("application/json") ? resp.json() : resp.text();
}

// The gateway's edge sends a malformed, duplicated Access-Control-Allow-Origin
// header (confirmed with `curl -v` against the raw stream URL) that every
// CORS-enforcing browser rejects outright -- so hls.js can never load
// `camera.hls_url` directly from here. The backend's /hls proxy (see
// app/routers/hls_proxy.py) relays the same playlist/segments same-origin,
// sidestepping the browser's CORS check entirely.
// `viewer` is an opaque per-player token. It scopes the backend's upstream
// connection so two players never share one gateway session (they would
// fight over its playback position), and changing it is how a stalled
// player asks for a genuinely fresh session on reconnect.
export function hlsProxyUrl(camera, viewer = "default") {
  return camera?.hls_url ? `${API}/hls/${camera.camera_id}/${viewer}/index.m3u8` : null;
}
