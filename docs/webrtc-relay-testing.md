# WebRTC/WHEP relay: manual testing reference

The Live view's low-latency preview path. A browser cannot render raw RTSP,
so an ffmpeg subprocess pulls the registered RTSP endpoint over TCP and
republishes it into a locally-run **MediaMTX** instance, which serves real
WHEP/WebRTC to the browser. When a camera has no RTSP endpoint, the relay can
pull its HLS endpoint instead. Raw source URLs remain server-side.

The official catalogue's RTSP endpoints timed out on the network used for the
2026-08-31 test (see `docs/sandbox-access.md`), so the existing end-to-end WHEP
evidence exercised the HLS input fallback. The RTSP-to-WHEP selection and TCP
arguments have offline coverage; a real RTSP-sourced relay run remains open.

`FocusedPlayer.jsx` tries WebRTC first for the camera an operator has
focused; a one-shot negotiation failure falls back to the existing HLS
player, unchanged. Since 2026-10-10 each playing wall tile in `frontend-v3`
does the same (see "Wall tiles and the relay budget" below). Analytics has a
separate worker concurrency budget and does not start or stop when focus
changes. `client/` is left alone: its focused player dropped WebRTC on
purpose and its tiles have their own poster logic.

## Setup

A local `mediamtx` binary is required (not bundled, not a Python
dependency):

```bash
brew install mediamtx     # macOS; see https://mediamtx.org for other platforms
which mediamtx             # confirm it's on PATH -- the backend spawns it by name
```

If it's missing, the backend logs a warning at startup and continues without
it. Cameras with HLS still fall back to HLS; an RTSP-only camera has no browser
fallback because browsers cannot render RTSP directly (see `main.py`'s
lifespan `try`/`except` around `webrtc_relay.ensure_mediamtx_running()`).

`ffmpeg` is already a dependency of this backend (normalisation, capture) --
nothing extra needed there.

## What starts, and when

- **mediamtx**: started once, at backend startup (`ensure_mediamtx_running`
  in `app/pipeline/webrtc_relay.py`), config generated to
  `multi-object-tracking/worker_logs/mediamtx.yml`. RTSP ingest, WHEP, and
  its control API are all bound to `127.0.0.1` only.
- **a per-camera ffmpeg relay**: started on demand, the first time a browser
  POSTs a WHEP offer for that camera (`ensure_relay_running`). Capped at
  `max_concurrent_webrtc_relays` (`MAX_CONCURRENT_WEBRTC_RELAYS`, default 4),
  shared by the focused camera and the wall tiles; idle relays are reaped
  after `webrtc_relay_idle_timeout_seconds` (default 120s). Nothing starts
  while mediamtx is not running.
- **the supervisor** (every 15s): reaps idle relays, drops handles whose
  ffmpeg has exited, and starts mediamtx again if the one it started has
  exited.
- Both are torn down cleanly on backend shutdown (a relay's only purpose is
  serving an in-progress browser preview) and any orphan left by a crashed
  previous run is killed at the next startup, via the module's own
  manifest (`multi-object-tracking/worker_logs/webrtc_manifest.json`) --
  same pattern as `analytics.py` and `investigate.py`, deliberately not
  merged with either.

## Endpoints and who can call them

| Endpoint | Auth | Notes |
|---|---|---|
| `POST /api/webrtc/{camera_id}/whep` | viewer clearance | body: raw SDP offer, `Content-Type: application/sdp`. Spawns/confirms the relay, waits for mediamtx to report the path ready, forwards the offer. Returns the SDP answer plus a `Location` pointing back through this same proxy (never mediamtx's raw address) -- `201`. `503` when the relay budget is full, `502` for any other failure. `?focus=1` marks the focused player, `?retry=1` ignores the RTSP-down memory (see `docs/api.md`). |
| `DELETE /api/webrtc/{camera_id}/whep/{session_id}` | viewer clearance | proper WHEP session termination; idempotent (unknown/expired `session_id` still returns `204`). |

No audit event on either -- routine stream viewing isn't audited today
either (`hls_proxy.py` has none), so this stays consistent with that
existing precedent.

## Wall tiles and the relay budget

The gateway's RTSP host carried three streams cleanly on 2026-10-10 and lost
one of six, while its HLS host carried one (`docs/sandbox-access.md`). So the
wall plays through the relay and treats four RTSP streams as the ceiling for
one client.

- One relay per camera. The focused player and a tile of the same camera read
  the same mediamtx path.
- At the cap, a new camera takes the slot of the least recently offered relay
  that has no reader in mediamtx's API. A relay offered in the last 15s counts
  as watched, because its reader has not attached yet.
- If every relay is watched, a tile's offer gets `503` and the tile plays HLS.
  The focused player's offer (`?focus=1`) takes the least recently offered
  relay instead, and the tile that was on it falls back to HLS. The backend
  cannot tell two operators' focused players apart, so with more than four
  focused cameras across browsers they take relays from each other.
- Two offers start or wait for a relay at a time, so a wall does not open
  every gateway stream in the same instant. With four tiles the last one
  waits for the first two.
- A tile falls back to HLS by itself when the offer fails, when no frame has
  decoded 12s after the answer, when decoded frames stop for 8s, or when the
  connection drops. It stays on HLS until it is mounted again. An HEVC camera
  in a browser that cannot decode it over WebRTC goes this way with no list of
  camera ids.
- A relay whose ffmpeg has died is replaced by the next offer. One that is
  running with no stream after the start timeout is stopped. ffmpeg has a 15s
  socket timeout on RTSP input, so a source that goes silent ends the relay
  about 30s later.
- A relay nobody watches keeps reading the gateway until the idle timeout
  (up to about 135s), and that spends the account's watch time. Close the
  Live view when the wall is not needed.

Offline check, no network, in CI:

```bash
backend/.venv/bin/python backend/scripts/webrtc_relay_budget_test.py
```

### Checking the wall in a browser

Needs the backend running with `mediamtx` installed, the gateway out of its
cooldown, and Chrome on the same machine. Every playing tile spends watch
time, so keep it short.

1. Sign in, open Live, leave the Preview limit at 3, and open DevTools on the
   Network tab with the filter `whep`.
2. A relay tile: one `POST /api/webrtc/<id>/whep` answered `201` after about 3
   to 8 seconds, then no `/api/hls/` requests for that camera. The chip in the
   tile's top left corner reads `webrtc` and the badge goes from `connecting`
   to `connected` once a frame has decoded. Three tiles should show two POSTs
   finishing first and the third after them.
3. An HLS fallback tile: the POST is answered `502` (or it is `201` and the
   tile gives up about 12 seconds later), then `/api/hls/<id>/.../index.m3u8`
   and `.ts` requests begin. The chip reads `hls (fallback)`. Expect this for
   a camera whose RTSP will not open and possibly for the six HEVC cameras.
4. A tile refused at the cap: set the Preview limit to 6. Four tiles play as
   in step 2. The other two get `503` at once with the detail "WebRTC relay
   budget is full", their chips read `hls (relay full)`, and they load over
   HLS. The four `webrtc` tiles must keep playing.
5. Focus priority: with four `webrtc` tiles playing, open a camera that is not
   one of them from the address bar (`/live/<id>`). Its POST carries
   `?focus=1` and is answered `201`, and the focused player's chip reads
   `webrtc`.
6. Readers, if wanted: `curl -s http://127.0.0.1:9997/v3/paths/list` lists
   one path per relay with a `webRTCSession` reader for each watching player.

If H.264 tiles that play fine when focused turn to `hls (fallback)` about 12
seconds after a `201`, the cameras' keyframes are further apart than the
limit allows: raise `FIRST_FRAME_TIMEOUT_MS` in
`frontend-v3/src/hooks/useWebRtcPlayer.js` and rebuild. If one camera that
cannot open turns every later tile to `hls (fallback)` with an instant `502`,
that is the RTSP-down memory in `docs/api.md`; it clears after two minutes or
with the focused player's badge.

### The synthetic multi-relay check (2026-10-10)

Run once by hand with no sandbox connection; the numbers are in
`docs/handoffs/camera-scale-50.md`. A scratch mediamtx stood in for the
gateway with `testsrc2` streams published by ffmpeg (H.264 and one HEVC). The
relay's own mediamtx ran on spare ports with the config from
`_mediamtx_config()`, started by `ensure_mediamtx_running()` with the log
directory pointed at a scratch folder, and the relays were started by the real
offer route with the authorisation lookup stubbed. Readers were ffmpeg RTSP
clients, then real `CameraTile` components served by the Vite dev server in a
desktop Chromium, with a `fetch` shim sending the WHEP offer straight to the
scratch mediamtx. That browser run did not pass through the backend's WHEP
proxy, and HLS playback after a fallback was not exercised because no backend
was running.

## Automated check: `backend/scripts/webrtc_relay_smoke_test.py`

Runs the HLS-input fallback chain end to end without depending on the sandbox
at all -- it builds a synthetic HLS source and registers/cleans up a scratch
camera itself:

```bash
cd backend
../.venv/bin/python scripts/webrtc_relay_smoke_test.py
```

SKIPs the whole suite (not a failure) if `mediamtx`, `ffmpeg`, or Playwright
aren't available. Reaching `"connected"` at least once is a pass; whether
the connection then holds is reported for information only, not asserted --
see "Known limitation" below for why.

## Verifying the relay mechanism directly (no browser, no backend)

Useful for isolating "is mediamtx/ffmpeg working at all" from "is the
backend proxy working":

```bash
mediamtx multi-object-tracking/worker_logs/mediamtx.yml &

# Any RTSP source works for this check -- a synthetic pattern avoids
# depending on the sandbox being up.
ffmpeg -re -f lavfi -i testsrc=size=640x480:rate=25 -c:v libx264 \
  -f rtsp -rtsp_transport tcp rtsp://127.0.0.1:8554/testcam &

sleep 2
curl -s http://127.0.0.1:9997/v3/paths/get/testcam | jq .ready
# -> true
```

## Debugging a single negotiation by hand

For poking at one failure rather than running the whole suite above -- the
WHEP offer must be a real, complete SDP (ICE ufrag/pwd, DTLS fingerprint),
so this still has to go through a real browser context, e.g. with
Playwright:

```python
# in a page already logged in (cookie jar carries the session)
result = page.evaluate("""
  async (camera_id) => {
    const pc = new RTCPeerConnection();
    pc.addTransceiver("video", { direction: "recvonly" });
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await new Promise((resolve) => {
      if (pc.iceGatheringState === "complete") return resolve();
      pc.addEventListener("icegatheringstatechange", () => {
        if (pc.iceGatheringState === "complete") resolve();
      });
      setTimeout(resolve, 4000);
    });
    const resp = await fetch(`/api/webrtc/${camera_id}/whep`, {
      method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/sdp" },
      body: pc.localDescription.sdp,
    });
    const location = resp.headers.get("location");
    await pc.setRemoteDescription({ type: "answer", sdp: await resp.text() });
    return { status: resp.status, location, connectionState: pc.connectionState };
  }
""", camera_id)
```

This is exactly what `webrtc_relay_smoke_test.py` above automates end to
end. Confirm with mediamtx's own API that a session shows up and disappears
cleanly:

```bash
curl -s http://127.0.0.1:9997/v3/paths/get/<camera_id> | jq '.readers'
```

**Open item, not yet resolved:** driving this same check through the actual
`frontend-v3` Live view under headless Chromium (Playwright, in this
project's own sandboxed shell tool) reproduced `connectionState` reaching
`"connected"` -- with `ontrack` firing and real media briefly flowing -- and
then dropping to `"disconnected"` roughly 1-2s later, consistently, across
repeated runs. The ICE candidates involved are UDP-only host candidates in
both cases (Chromium does not offer a TCP host candidate from page script,
so toggling mediamtx's `webrtcLocalTCPAddress` had no effect on this). This
looks like a loopback-UDP restriction specific to that headless/sandboxed
execution environment rather than a defect in the relay or proxy -- the
protocol exchange itself (offer, answer, ICE, DTLS) is demonstrably correct,
it is the *sustained* UDP flow that drops. `useWebRtcPlayer.js` now treats a
sustained `"disconnected"` (past a short grace period, in case it
self-recovers) the same as `"failed"` and falls back to HLS, so this
environment's flakiness degrades gracefully rather than freezing the
preview -- confirmed by observing the transport chip switch to
`"hls (fallback)"` after the grace window. On 2026-10-10 the drop did not
reproduce in a desktop browser: the project owner saw the focused camera play
through this proxy, and four synthetic tiles played for over a minute in a
desktop Chromium. A wall of sandbox cameras on the relay has still not been
watched.

## Known limitation: the media plane is not proxied

The backend proxies and RBAC-gates only the WHEP *signaling* (the SDP
offer/answer, plain HTTP). The actual media -- RTP over ICE/DTLS/SRTP --
flows **directly** between the viewing browser and mediamtx's WebRTC
listener once negotiation finishes; it cannot be tunnelled through the
backend's HTTP proxy. Binding that listener to `127.0.0.1` is correct and
sufficient for this project's current same-machine dev/demo topology
(backend, mediamtx, and the browser all on one host). It would need a
reachable host/IP and ICE/NAT handling to serve a browser on a separate
machine -- a real constraint to design around in a future deployment, not
something this relay solves.
