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
changes. Since 2026-10-11 a camera's analytics workers read the same relay
path as its viewers (see "Workers on the relay" below). Also since 2026-10-11
`client/` tries the relay first in its focused player and in every tile that
holds a preview slot. A strip tile it plays only while the pointer rests on it
stays on HLS (`client/README.md`).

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
  `max_concurrent_webrtc_relays` (`MAX_CONCURRENT_WEBRTC_RELAYS`, default 6),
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

## When a camera's source changes (2026-10-11)

Government mode and demo mode repoint a camera's `rtsp_url` and `hls_url`
while the backend is running. `_ensure_relay_running` in
`backend/app/pipeline/webrtc_relay.py` now restarts a relay whose camera
source changed, on the new source. Before commit `74376fd` (merged with
PR #5) a tile or worker that was already open stayed on the old source.
`backend/scripts/webrtc_relay_budget_test.py` covers the restart;
`webrtc_rtsp_down_test.py` and `analytics_shared_relay_test.py` also pass.
The project owner saw government mode play on the Live wall after the fix.
The mode relays run on their own ports (government 8566 RTSP, 8900 HLS;
demo 8567 RTSP, 8898 HLS), apart from this relay's 8554/9997. The
per-source RTSP-down cooldown merged in PR #6 (`e0e5f76`).

## Footage that government mode can play (2026-10-11)

`backend/scripts/government_feed_relay.py` copies each clip in
`/recorded-streams/` to its stream (`ffmpeg -stream_loop -1 -re -c copy`) and
never transcodes, so the stream has whatever encoding the file has. A clip
must be H.264 with no B-frames and a keyframe every 2 seconds.

- MediaMTX 1.21.2 closes a WebRTC reader of an H.264 stream that has B-frames
  ("WebRTC doesn't support H264 streams with B-frames"). The tile never plays
  over the relay and falls back to HLS.
- HLS segments are cut at keyframes. The clips as recorded had keyframes 3.6
  to 16.7 s apart, so segments came out about 10 s long instead of the 1 s the
  relay asks for, and a cold start took 18.8 to 31.9 s.

`multi-object-tracking/record_live_clips.py` encodes with
`-c:v libx264 -preset veryfast`, which gives both. A clip it wrote can be
fixed with:

```bash
ffmpeg -i in.mp4 -map 0:v:0 -an -c:v libx264 -preset medium -crf 18 -bf 0 \
  -force_key_frames "expr:if(isnan(prev_forced_t),1,gte(t,prev_forced_t+2))" \
  -forced-idr 1 -x264-params scenecut=0 -pix_fmt <the source's> \
  -fps_mode passthrough -movflags +faststart out.mp4
```

The keyframe rule counts seconds, not frames, so it gives 2 s at any frame
rate. `-fps_mode passthrough` keeps every frame with its own timestamp; `cam01`
and `cam03` have an uneven frame rate. CRF 18 is for the plates, since this
footage feeds ANPR, and it roughly doubles the file.

The eleven clips on the project owner's Mac (`cam01` to `cam10`, two for
`cam06`) were re-encoded in place on 2026-10-11 and each was checked with
ffprobe before it replaced the original: every frame decoded, no B pictures
(366 to 3,206 per clip before), `has_b_frames` 0, the same resolution, pixel
format and frame count, and a duration within 0.04 s. Keyframes are 2.0 s
apart in nine of them and 1.96 to 2.04 s in `cam01`. The `cam03` recording has
four stalls of 0.7 to 2.6 s with no frames; around them its keyframes are up
to 4.24 s apart, and 2.0 s elsewhere. The folder went from 695 MB to 1,304 MB.
In each sidecar only `bytes` changed. Ten were encoded with the keyframe rule
`expr:gte(t,n_forced*2)`, which gives the same result on a clip without
stalls; `cam03` needed the rule above.

The relay's MediaMTX config now has `hlsAlwaysRemux: yes`. Without it MediaMTX
starts a camera's HLS muxer on the first request and holds that request until
a segment is complete. `hlsVariant: mpegts`, `hlsSegmentCount: 7` and
`hlsSegmentDuration: 1s` are unchanged: 1 s is a minimum and MediaMTX cuts at
the next keyframe, so segments are 2 s and the playlist holds 14 s. The
cost is memory, because seven segments per camera are now held whether or not
anyone is watching (88 MB resident with three clips; ten were not measured).

Measured on 2026-10-11 with the re-encoded clips. The scratch runs used the
relay's own config and publish command on unused ports, a second scratch
MediaMTX with the main relay's config, and Chromium as the WHEP reader. No
connection to the sandbox was opened.

| Check | Where | Result |
|---|---|---|
| First HLS playlist for a camera nobody had asked for, a minute after publishing | scratch, with `hlsAlwaysRemux` | 0.03 s, seven segments of 2.0 s |
| First HLS playlist, asked for as publishing starts | scratch, with `hlsAlwaysRemux` | 1.5 s, one segment of 2.0 s |
| First HLS playlist, first request for a camera | port 8900 after a real enable, without `hlsAlwaysRemux` | 2.7 s, one segment of 2.0 s |
| WebRTC reader stays attached | scratch, `cam09` and `cam01` | 3 min 27 s until the run was ended, across the clips' loop point |
| B-frame closes in the MediaMTX log at `info` | scratch, 87 s | none for `cam09` and `cam01`; 5 for a clip that still had B-frames, published as a control |
| WHEP offer through `POST /api/webrtc/<id>/whep` | running backend, government mode on | `201` in 1.5 s and 2.7 s; first decoded frame 3.9 s and 5.6 s after the page opened |
| WebRTC reader stays attached | running backend, `cam09` and `cam04` | 170 s at about 25 frames a second, until government mode was switched off and on from the console |
| Clip restarts after 180 s | scratch, RTSP reader on the relay | the stream stayed up, PTS kept rising, and no packet gap was longer than the clip's own frame gap |
| Main relay across the restart | scratch copy with the relay's ffmpeg command; five relays of the running backend | no "Non-monotonic DTS" warning; the five relays were still running after their sources restarted |

So a government-mode camera does not trip the relay's backwards-timestamp
stop (see "Timestamps and loop restarts" below) every three minutes: ffmpeg's
`-stream_loop` carries the timestamps on across the restart.

Not verified: `hlsAlwaysRemux` on the real relay on ports 8566 and 8900,
playback through `/api/hls`, a wall of ten tiles, and whether ANPR reads
plates as well on the re-encoded clips as on the originals.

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

### Workers on the relay

Until 2026-10-11 a camera that was watched and analysed opened the gateway
twice: the relay's ffmpeg for the viewer, and the worker's own RTSP
connection. Now a worker for a camera with an RTSP source reads that camera's
relay path, `rtsp://127.0.0.1:<MEDIAMTX_RTSP_PORT>/<camera_id>`, and a
viewer's WHEP session attaches to the same path. This covers every worker
mode. The gateway URL with the sign-in pair goes to the relay's ffmpeg only;
the worker's URL is loopback and has no credentials in it.

The slot rule, with `MAX_CONCURRENT_WEBRTC_RELAYS` (default 6) as the number
of gateway RTSP streams this backend holds:

- A relay that a worker reads takes one slot, the same slot its viewers use.
- Workers come first. A relay a worker reads is never stopped for anyone
  else: not when idle, not for a tile, not for the focused player. At the cap
  a worker's new relay takes the least recently offered relay that no worker
  reads, an unwatched one if there is one, and the tile or player on it falls
  back to HLS.
- Viewers of cameras without a worker share what the workers leave. With
  three ANPR cameras and the default cap that is one slot. Past it a tile and
  the focused player both get `503` and play HLS. Viewing an analysed camera
  never needs a slot of its own. Raise the cap with care if the wall needs
  more: on 2026-10-10 the gateway carried three RTSP streams cleanly and lost
  one of six.
- A worker reads the source directly, as every worker did before, when
  MediaMTX is not running, when its relay is not ready within the start
  timeout, or when every slot already feeds another worker. That direct
  stream takes a slot too, so viewers get one relay fewer. The total passes
  the cap only when more cameras are analysed at once than the cap, which the
  worker caps bound. A worker that starts direct stays direct until it is
  restarted. HLS-only cameras are not relayed for workers.

Starting and stopping:

- The backend starts the relay, waits for its path to be ready, and then
  starts the worker. Worker starts run one at a time, and relay starts share
  the two-at-a-time limit with viewers' offers, so a supervisor tick with
  three cameras to start does not open three gateway streams at once.
- Every 10 seconds the analytics supervisor checks the relays its workers
  read and starts a missing one again. The first restart is immediate. A relay
  that keeps going away within a minute is restarted 20, 40, 80 and up to 300
  seconds after the previous attempt. The worker's reader retries the path
  after 2, 4, 8, 16, then 30 seconds and finds it when it is back. If the path
  stays away for 180 seconds the worker exits; the supervisor starts vehicle
  workers again, and that start reads the source directly if the relay still
  cannot start. Person and suspicious workers are started by hand and stay
  stopped.
- Stopping the worker releases the relay. If nobody is watching, the relay
  supervisor stops it on its next 15-second pass once the idle timeout since
  the last viewer offer or relay start has passed.
- A backend restart stops MediaMTX and the relays on the way down and kills
  leftover workers on the way up, as before. Between the two a leftover worker
  finds no path and holds no gateway stream.

Timestamps and loop restarts. ffmpeg cannot copy a timestamp that goes
backwards. Measured on 2026-10-10 with a source whose PTS stepped back 7.9
seconds: a reader on the source saw the step and started a new epoch, while a
reader behind a plain `-c copy` relay saw frames 0.011 ms apart, a frozen
`seen_at`, and no new epoch. So the relay's ffmpeg now logs warnings to a pipe
the backend reads, and when the source steps back one second or more the
backend stops that relay. Every reader sees a drop. The worker reconnects into
a new epoch and resets its tracker, and a WebRTC tile on that camera falls
back to HLS. A step back of under a second is still flattened by ffmpeg and
costs at most that much time. Only ffmpeg's `[fatal]` lines are written to
`webrtc-relay-<id>.log`, with URLs redacted, because lower levels name the
input URL.

Not known: whether the sandbox gateway steps its RTSP timestamps back at a
loop restart, closes the stream, or carries on. The first two both end in a
new epoch; the third shows nothing to a relayed or a direct reader.

Offline check, no network, in CI:

```bash
backend/.venv/bin/python backend/scripts/analytics_shared_relay_test.py
```

`GET /api/analytics/status` shows `"feed": "relay"` or `"feed": "direct"` for
each running worker, and the backend log has one line when a worker falls
back to the source or a relay is restarted.

### The synthetic shared-relay check (2026-10-10 and 2026-10-11)

Run by hand with no sandbox connection and no backend on port 8000. A scratch
mediamtx stood in for the gateway. The relay's own mediamtx ran on spare ports
with the config from `_mediamtx_config()`. Workers were real
`observation_worker.py` processes started by `analytics._start_worker` with
settings and the camera lookup stubbed, and the supervisor's relay step ran on
its 10-second tick. The numbers are in `docs/handoffs/camera-scale-50.md`.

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
`frontend-v3/src/hooks/useWebRtcPlayer.js` and rebuild (`client/` has an
identical copy of the file under `client/src/hooks/`). If one camera that
cannot open turns every later tile to `hls (fallback)` with an instant `502`,
that is the RTSP-down memory in `docs/api.md`; it clears after two minutes or
with the focused player's badge.

The same steps work on `client/` at `http://localhost:5175`, where the WHEP
requests pass through the Vite proxy to the backend. Two things differ. The
chip is in the tile's top row beside the camera id. With a camera focused, the
strip starts at most three relay tiles about three seconds after the focused
player, and a strip tile played by resting the pointer on it sends no WHEP
request and reads `hls`.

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

On 2026-10-11 the browser part was repeated for `client/`: its `CameraTile`
and `FocusedPlayer` against a scratch mediamtx with `testsrc2` streams and the
same kind of `fetch` shim, with no relay processes and no backend. The numbers
are in the same handoff.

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
