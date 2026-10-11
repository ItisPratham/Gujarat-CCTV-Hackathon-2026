# Handoff: camera-scale-50

- Branch: `main`, uncommitted
- Base commit: `7b93cca`
- Last updated: 2026-10-11
- Previous owner/agent: Claude Code session with the project owner
- Next owner/agent: unassigned

## Objective and requirement IDs

Find out why live video is slow to load, lags, and holds three to six cameras, why ANPR stops at three, and what it takes to cover about 50 cameras at the on-site round on 2026-10-12 and 2026-10-13. Touches `GOV-FUN-001`, `GOV-ING-004`, and `GOV-ING-012`.

Constraint from the project owner: the sandbox feed has to stay streamed. Nothing from it is stored locally, so no fix may cache or record segments.

## Completed

- Measurements on the owner's machine (Apple M1, 8 cores, 16 GB, 168 Mbps downlink).
- Timings of the sandbox gateway with this application out of the path, in a slow spell and in a healthy one.
- A source review of five layers (browser grid, backend media path, worker runtime, capture and transport, recorded evidence), with every finding re-checked against the code by a second reader.
- `backend/scripts/gateway_timing.py`, which repeats the gateway timings.
- Fixes for the live video path and the RTSP sign-in (see "Fixed on 2026-10-08"), reviewed by four independent readers whose findings were each re-checked, with the confirmed ones applied.

Not done: nobody has yet watched the wall play in a browser with the new player, and no ANPR code was changed.

## Changed files

- `backend/app/pipeline/catalogue.py` (`sandbox_rtsp_url`), with its callers in `routers/analytics.py`, `routers/webrtc.py`, and `pipeline/probe.py`
- `backend/app/routers/hls_proxy.py`
- `backend/app/pipeline/webrtc_relay.py` (ffmpeg log level)
- `frontend-v3/src/hooks/useHlsPlayer.js` and `client/src/hooks/useHlsPlayer.js` (identical)
- `frontend-v3/src/views/Live/LiveView.jsx` and `client/src/views/Live/LiveView.jsx`
- `backend/scripts/hls_proxy_path_test.py`, `backend/scripts/analytics_source_selection_test.py`
- `backend/scripts/gateway_timing.py` (new)
- Comments in `backend/app/config.py` and `backend/.env.example`
- `docs/handoffs/camera-scale-50.md` (this file), `docs/sandbox-access.md`, `docs/source-register.md`, `docs/api.md`, `docs/requirements.md`, `docs/model2-ui-build-spec.md`, `backend/README.md`, `PROJECT_STATE.md`

## Fixed on 2026-10-08

- Finding 7: the backend adds the sign-in pair when it hands a sandbox RTSP URL to a worker, the WHEP relay, or the probe. The stored URL stays bare. Survey capture is left out on purpose, so no still from the sandbox is written to disk.
- Finding 4, proxy side: the proxy waits 45 seconds per phase, passes segments through as they arrive, stops the gateway download when the player leaves, keeps a complete playlist and a 16-byte key in memory for 60 seconds, and returns its database connection before waiting. Every reply is `Cache-Control: no-store`.
- Finding 4, player side: one long wait per request, a 10-second forward buffer, no rebuild before the first segment, a longer stall allowance while a segment is on its way, and a rebuild with backoff after three decode failures in a row.
- Finding 5: the Preview limit defaults to 3 and is stored only when an operator picks one. The storage key changed, so the old auto-written 9 is ignored.

Still open from finding 4: the built console shares six browser connections between video and everything else.

## Added on 2026-10-10

The WHEP offer route remembers a failed RTSP relay for 120 seconds and answers later offers at once, and the `hls (fallback)` badge in the focused player is a button that asks for one real attempt. The contract is in [api.md](../api.md), under the WebRTC relay. Not committed.

- `backend/app/routers/webrtc.py`, `backend/scripts/webrtc_rtsp_down_test.py` (new, also in `.github/workflows/ci.yml` and `backend/README.md`)
- `frontend-v3/src/hooks/useWebRtcPlayer.js`, `frontend-v3/src/views/Live/FocusedPlayer.jsx`
- `docs/api.md` and this file

Not done: the three timed offers were not run over HTTP, because no backend was listening on port 8000 at 18:00 IST, and nobody has clicked the badge in a browser.

The findings below are kept as found.

## Findings

### Live video

1. The gateway's HLS host gives one client about 2 Mbps in total. In a healthy spell it delivered 1.9, 2.1, and 1.9 Mbps for one, three, and six cameras, so the total did not grow with the camera count. A camera needs 0.3 to 1.1 Mbps. That budget plays about three average cameras, or up to six low-bitrate ones, which matches three tiles on some runs and six on others.
2. The gateway also has bad spells. Forty minutes earlier the same host took 6 to 12 seconds to return its 8 KB sign-in page and 14 to 159 seconds per 6-second segment. That spell followed a 12-stream RTSP test from this machine, which may have caused it.
3. RTSP is a separate host and showed no such ceiling: six streams delivered 5.5 Mbps in total with the first byte in 2 to 3.5 seconds. It broke down between nine and twelve streams from one client.
4. Our player and proxy spend the HLS budget badly:
   - Every tile fills a 30-second buffer as fast as it can, so nine tiles opening together share 2 Mbps and each waits a long time for a first frame.
   - The player gives a segment 10 seconds to start and rebuilds a tile that has shown nothing for 12 seconds. A rebuilt tile gets a new viewer token, fetches the 7,200-line playlist and the key again, and restarts from segment 0.
   - The proxy allows the gateway 15 seconds between bytes and downloads a whole segment before passing any of it on (`backend/app/routers/hls_proxy.py:217`, `:245`). A request the player has given up on keeps downloading, and the retry starts a second copy.
   - Each waiting request holds a database connection (pool of 5 plus 10, `backend/app/db.py:8`), so the rest of the console slows down too.
   - The built console shares the browser's six connections per origin between segments, the detector MJPEG stream, and every poll.
5. Some limits are settings, not faults. The Preview limit defaults to 9 and is stored per origin. `client/` plays one focused camera plus three (`STRIP_LIVE_MAX`, `client/src/views/Live/LiveView.jsx:34`).
6. The link is not the limit: 168 Mbps down against about 1 Mbps per camera.

### ANPR

7. RTSP now needs the sign-in email and password as the URL's user and password. `backend/app/pipeline/catalogue.py:106` builds the URL without them, so workers, the WHEP relay, the probe, and the survey capture get `401`.
8. A worker posts a sighting only when it has an absolute time for the frame (`multi-object-tracking/observation_worker.py:371`). That time comes only from an HLS `EXT-X-PROGRAM-DATE-TIME` tag (`ProgramDateTimeAnchor.refresh`, `multi-object-tracking/camera_feeds.py:267`), which the current playlists do not carry. A worker that gets frames still reports nothing.
9. ANPR stops at three cameras because `max_concurrent_vehicle_workers` is 3 (`backend/app/config.py:62`). Cameras past the cap wait and nothing rotates them in.
10. Each vehicle worker runs `yolo11x.pt` at 960 on every frame (`backend/app/routers/analytics.py:155`, `multi-object-tracking/tracking_common.py:80`). This M1 gives that model 4.2 frames a second in total, so three workers get about 1.4 each from cameras that send 10 to 50. The GPU stays pinned and the browser draws video on the same GPU.
11. One Python process per camera costs about 0.9 GB of RAM plus GPU memory, so 16 GB holds four or five.
12. Video decode is cheap: about 15% of one core for a 1080p50 stream.

## What to check, against what, and how

Run the gateway checks with the video wall closed. `hls` signs in and takes the one session the gateway allows this IP.

| # | Question | Compare this | Against this | How | What a bad result means |
|---|---|---|---|---|---|
| 1 | Is the gateway's web host slow right now? | Time to fetch the sign-in page | TCP connect time on the same line | `backend/.venv/bin/python backend/scripts/gateway_timing.py web` | Seconds for the page with a 0.02 s connect is the gateway's own server. No change of ours helps until it recovers. Healthy is under 1 s. |
| 2 | How many HLS tiles can the gateway feed? | Time to fetch one segment, and total Mbps delivered | The segment's length (6 s), and the sum of the cameras' bitrates | `... gateway_timing.py hls 1 3 6` | A segment that takes longer than it plays cannot be shown without stalling. If the total stays near 2 Mbps as cameras are added, that is the budget: tiles that fit = budget / bitrate. |
| 3 | Is RTSP in better shape than HLS? | First byte and pace per stream | Check 2 at the same camera count | `... gateway_timing.py rtsp 1 3 6` | If RTSP keeps pace where HLS stalls, move live view onto RTSP (solution 3). The script stops at the first degraded step. |
| 4 | Is it our link? | Total Mbps from checks 2 and 3 | Downlink from `networkQuality -s` | Run both | Only if the downlink is close to what the cameras need. On 2026-10-08 it was 168 Mbps against 2. |
| 5 | Does our proxy add delay? | Time for a `/api/hls/.../*.ts` request in the browser | Check 2's segment time at the same tile count | DevTools, Network tab, filter `hls`, open the Timing pane | Much longer than check 2, or a long "queued" or "stalled" time, is the six-connection queue. A `502` means the gateway went 45 seconds without sending anything, or refused the session. |
| 6 | Are tiles being rebuilt? | Requests for `index.m3u8` per tile | One per tile | DevTools, filter `index.m3u8`; each rebuild has a new viewer token in the path. The tile also shows "reconnecting". | More than one every few minutes per tile means segments are failing outright; look at their status codes. |
| 7 | Is the gateway session being taken? | `502` and `503` on `/api/hls` arriving in waves about 10 s apart | Other sign-ins from the same public IP: a catalogue sync, the organisers' page in a tab, a teammate | Backend log or the Logs panel | Keep one signed-in machine per IP and do not sync while the wall is on screen. |
| 8 | Is the tile count just a setting? | Tiles that play | The Preview limit, and `localStorage.getItem('sentinel-live-stream-limit-v2')` on that origin (empty unless an operator picked one) | Browser console | Equal numbers mean a setting. `client/` with a camera focused plays four by design. |
| 9 | Is the console lag ours? | Response time of `/api/analytics/status` with the wall open | The same with the wall closed | DevTools | Seconds with the wall open is the connection queue or the database pool (solution 2). |
| 10 | Is ANPR starving the machine? | Wall smoothness and worker frame rate with ANPR on | The same wall with ANPR off; the camera's frame rate | Switch ANPR off everywhere and compare. Worker log line `End-to-end ... FPS`, or the detector view's fps. Activity Monitor, GPU history. | A worker far below the camera's rate with the GPU pinned is the detector (solution 7). |
| 11 | Can workers open a camera? | `401` in the worker or relay log | A clean `Connected over rtsp` line | `multi-object-tracking/worker_logs/camera-<id>-vehicle.log`, `webrtc-relay-<id>.log` (the relay logs fatal errors only) | The sign-in pair is missing or wrong in `backend/.env`. |
| 12 | Do sightings arrive? | Sightings after a vehicle passes | The worker log saying the track is unanchored; `time_anchored` in telemetry | Detector view and worker log | No time anchor (solution 6). |
| 13 | Is the venue different? | Checks 1 to 4 on the venue network | The 2026-10-08 tables in [sandbox-access.md](../sandbox-access.md) | First thing on 2026-10-12 | Set the tile limit and worker cap from that day's numbers, not from these. |

To split the three suspects, run them apart: checks 1 to 3 with the backend stopped (gateway alone), then the wall with ANPR off (wall alone), then ANPR with the wall closed (workers alone).

## Possible solutions

For live video, cheapest first:

1. Spend the HLS budget on fewer tiles. Done: the default is 3 and the forward buffer is 10 seconds. Still to do: start tiles one at a time, and give `frontend-v3` the strip cap and `usePolling` that `client/` already has. A still in tiles that are not playing would need frames written to disk, which the owner's constraint rules out unless they say otherwise.
2. Stop wasting the budget. Done, as listed under "Fixed on 2026-10-08". No segment is cached.
3. Take the wall off the HLS host. A local MediaMTX relay can read each camera once over RTSP and serve both the browser and the worker. RTSP showed no 2 Mbps ceiling. It needs MediaMTX installed. Built for the browser on 2026-10-10 with a budget of four streams (see "Solution 3, built on 2026-10-10"), and for workers on 2026-10-11 (see "Built on 2026-10-11").
4. Ask the organisers whether the 2 Mbps is a limit per client and whether the venue gateway is the same one.

For ANPR:

5. Add the sign-in email and password to the RTSP URL where the backend hands one out. Done for workers, the WHEP relay, and the probe.
6. Anchor a stream's first frame to the wall clock and take every later time from PTS, in `ProgramDateTimeAnchor.refresh`. Stop passing `--fallback-url` and `--timestamp-url` for the gated host in `_analytics_worker_source_args`. The two changes ship together and need the decision below.
7. Give vehicle workers a breadth profile: `yolo11n.pt` at 640 and a cap near 5 frames a second, then raise `MAX_CONCURRENT_VEHICLE_WORKERS` to 8 or 10 and start at most two workers per supervisor tick. Keep `_DEFAULT_MODEL` for Investigate separate, since the two share it today.
8. For 20 or more analysed cameras on one M1, one process has to read many cameras and batch frames through one model. The detector alone reached 103 frames a second in batches of 8. This is more than a day of work and was not started.

On the day: start the backend without `--reload`. A restart kills every worker and clears `analytics_enabled` on every camera (`backend/app/main.py:52`), and there is no bulk way to switch them back on. Keep workers and viewers together at six gateway streams or fewer, opened a few at a time; nine was the first step that failed.

## WebRTC through the relay, seen on 2026-10-10

The project owner started the backend with MediaMTX installed, signed in, focused a camera, and reported that the RTSP path works: the focused camera plays over WebRTC through our WHEP proxy. This is the first time that has been seen in a desktop browser in this repository. Not recorded: which camera, for how long, or whether an HEVC camera was tried.

## Solution 3, built on 2026-10-10: wall tiles on the relay

Built in `frontend-v3` and the backend. `client/` got the console side on 2026-10-11; see "Ported to `client/` on 2026-10-11" below.

- A wall tile that holds a player slot asks for the WebRTC relay first, as the focused player does, and plays HLS if the relay cannot serve it. The Preview limit, its default of 3, and viewport gating are unchanged.
- A tile moves to HLS by itself when the offer is refused or fails, when no frame has decoded 12 seconds after the answer, when decoded frames stop for 8 seconds, or when the connection drops. It stays on HLS until it is mounted again. The frame check counts `framesDecoded`, so an HEVC camera the browser cannot decode falls back without a list of camera ids. The check lives in `useWebRtcPlayer.js`, so the focused player has it too. It pauses while the tab is hidden.
- `MAX_CONCURRENT_WEBRTC_RELAYS` defaults to 6 since 2026-10-11 (4 on 2026-10-10, 2 before). One relay serves every viewer of its camera. At the cap a new camera takes the slot of the least recently offered relay that has no reader in MediaMTX. If every relay is watched, a tile's offer gets `503` and the tile plays HLS. The focused player sends `?focus=1` and takes the least recently offered relay instead; the tile that was on it falls back to HLS.
- Two relays start at a time.
- The offer route returns its database connection before it waits on the relay.
- A relay that is running with no stream when the start timeout ends is stopped. ffmpeg has a 15-second socket timeout on RTSP input. An offer made while MediaMTX is down fails at once, starts no ffmpeg, and leaves the RTSP-down switch alone. The supervisor starts MediaMTX again if it exits.
- Each playing tile shows its transport in a small chip: `webrtc`, `hls (fallback)`, or `hls (relay full)`.

Changed: `backend/app/pipeline/webrtc_relay.py`, `backend/app/routers/webrtc.py`, `backend/app/config.py`, `backend/scripts/webrtc_relay_budget_test.py` (new, in CI), `backend/scripts/webrtc_rtsp_down_test.py`, `backend/scripts/analytics_source_selection_test.py`, `frontend-v3/src/hooks/useWebRtcPlayer.js`, `frontend-v3/src/views/Live/CameraTile.jsx`, `frontend-v3/src/views/Live/FocusedPlayer.jsx`, `frontend-v3/src/style.css`, and the docs named in the commit.

Verified on this machine with synthetic sources only. No connection to the sandbox was opened, the backend was not started, and nothing was written to disk but logs and MediaMTX's config.

| Check | Result |
|---|---|
| `webrtc_relay_budget_test.py` (stubs, no network) | Passes. Each rule above fails the script when it is removed from the code (six mutations tried). |
| Four offers at once through the real route, real ffmpeg and a scratch MediaMTX on spare ports, sources `testsrc2` at 640x360 and 15 frames a second | MediaMTX ready in 0.09 s. Relays ready after 3.0, 3.0, 4.6, and 6.9 s, so two at a time. Paths: three H264, one H265. |
| Readers (ffmpeg RTSP clients) on the four paths, two on one of them | Attached in 0.2 s. Two readers on one path, one relay process. |
| A fifth camera at the cap with all four watched | `503` in 16 ms. All four relays still running. RTSP-down switch not set. |
| The same after one reader left (0.7 s to detach) | The fifth camera's relay was up in 3.1 s in that slot. The oldest relay, which was watched, stayed. |
| A `focus` offer with all four watched | Relay up in 3.8 s. The least recently offered relay was stopped. |
| A relay's ffmpeg killed | Replaced by the next offer in 4.0 s. |
| A source that stops sending with its socket open (source MediaMTX frozen with `SIGSTOP`) | ffmpeg with the relay's input arguments exited after 30.6 s. Without `-timeout` it was still running after 30 s. |
| MediaMTX killed | Offer answered `502` in 0.3 ms with no ffmpeg started. The supervisor step restarted it in 0.23 s and the next relay was ready 3.6 s after its offer. |
| The real `CameraTile` and `useWebRtcPlayer` in a desktop Chromium (the Vite dev server, a `fetch` shim sending WHEP to the scratch MediaMTX) | Four tiles played at once, three H.264 and one HEVC, chips `webrtc`, badges `connected`. The HEVC tile decoded 1,296 frames in about 86 seconds. A fifth tile given `503` showed `hls (relay full)`. |
| Fallback in that browser | Source killed: the tile showed `hls (fallback)` 11.8 s later. Relay frozen: 10.4 s. A tile mounted on a frozen relay (answer `201`, no frames): 12.3 s. The other tiles kept playing each time. Unmounting a tile removed its reader from MediaMTX. |
| The six offline scripts, backend `pytest`, `npm run lint` and `npm run build` in `frontend-v3/` | All pass, exit 0. |

Not verified:

- Nobody has watched sandbox cameras on the wall through the relay. The browser run above did not pass through our WHEP proxy or a signed-in console, and HLS after a fallback was not exercised because no backend was running.
- The browser pane reported the page as hidden. Frames decoded anyway. For the fallback timings the page's `document.hidden` was overridden to false, since the frame check pauses on a hidden tab.
- The sandbox cameras' keyframe interval is not known. The 12-second limit for a first frame is a guess from the 6-second HLS segments. If H.264 tiles turn to `hls (fallback)` about 12 seconds after a `201`, raise `FIRST_FRAME_TIMEOUT_MS` in `useWebRtcPlayer.js`.
- Whether the six HEVC cameras play over WebRTC in the presentation browser. This Chromium decoded a synthetic HEVC stream; the fallback is there if another browser does not.
- What the gateway does at its loop restart. If it closes the RTSP stream the relay ends, and the tile moves to HLS and stays there until it is mounted again.

Known limits, left as they are: the RTSP-down switch is still one flag for the whole backend, so a camera whose RTSP will not open (`cam25` on 2026-10-08) sends new tiles to HLS for two minutes; a relay nobody watches keeps reading the gateway for up to about 135 seconds and spends watch time; the backend cannot tell two operators' focused players apart.

## Ported to `client/` on 2026-10-11

`client/` now has the Live view behaviour that `frontend-v3` got on 2026-10-10: relay first with HLS fallback in the focused player and in every tile that holds a preview slot, the transport chip, the retry badge, the camera picker, and the return to `/live` for an unknown `/live/<id>`. `client/src/hooks/useWebRtcPlayer.js` is the same file as `frontend-v3`'s. Nothing in `frontend-v3/` or `backend/` changed.

It keeps its own stills, its strip cap of three, its layouts and its detector workbench. A strip tile played by resting the pointer on it stays on HLS, because a relay started for a glance would read the gateway for about two more minutes. `client/README.md` has the list. The preview limit default of 3, the slower telemetry poll with no worker, and `useHlsPlayer.js` were already the same in both consoles.

The focused player in `client/` had been HLS only since the console was imported (`efacc86`). Its comment said a source with no WebRTC cost a negotiation timeout before HLS. The relay and the RTSP-down memory above remove that cost, and the owner saw WebRTC play through the proxy on 2026-10-10, so the attempt is back.

Verified with synthetic sources only: a scratch MediaMTX 1.21.2 on spare ports, `testsrc2` at 640x360 and 25 frames a second published by ffmpeg, the Vite dev server on a spare port, and a `fetch` shim sending WHEP straight to MediaMTX. No backend, no relay processes, no sandbox connection. HLS requests were pointed at a closed port on purpose.

| Check | Result |
|---|---|
| Three tiles with a slot: two H.264, one HEVC | Offers answered `201` in about 26 ms. Chips `webrtc`, badges `connected`, 1,163 frames decoded in about 46 seconds. |
| A tile whose offer got `404`, one given `503`, one camera with no WebRTC flag | `hls (fallback)`, `hls (relay full)`, and `hls` with no offer sent. |
| A playing relay tile switched off | Its session was deleted and the tile showed a still taken from the relay video. |
| A strip tile with the pointer on it | HLS request 465 ms later, chip `hls`, no offer. |
| A publisher killed | The tile showed `hls (fallback)` 10.3 s later. The HEVC tile kept playing. |
| Focused player | Offer carried `?focus=1`, picture 0.4 s after focus. On a path with no stream the badge was the `hls (fallback)` button, and a click sent `?retry=1&focus=1` and came back to the button. |
| Focused player on a stream with a keyframe every 30 seconds, joined 2 seconds after one | Left the relay 12.0 s after the answer. |
| A 148-pixel strip tile with `hls (relay full)` and a `connected` badge | The chip shortens with an ellipsis and the badge stays inside the tile. |
| `npm run lint` and `npm run build` in `client/` | Exit 0. |

Not verified: the Live page in a signed-in console, the camera dialog and the `/live/<id>` redirect in a browser, WHEP through the backend proxy and the Vite proxy on port 5175, HLS playback after a fallback, and a wall of sandbox cameras.

One thing to know before a demo, in both consoles: the camera picker applies before demo mode. If a selection is stored, switching demo mode on shows only the demo cameras that are ticked. "Show all" brings the rest back.

## Built on 2026-10-11: fine-tuned weights for ANPR, and one gateway stream per camera

Two changes, committed on `main` after `d59af3d`. No connection to the sandbox was opened for either, and the backend on port 8000 was not started.

### ANPR loads the fine-tuned weights

Changed later the same day: `vehicle` is stock again and `vehicle_finetuned` is the mode that loads the fine-tuned file when present and stock otherwise. The `frontend-v3` ANPR switch now starts `vehicle_finetuned`. `docs/api.md` has the current mapping; the points below record what was built first.

- Live `vehicle` mode, which the console's ANPR switch turns on, loads the newest `multi-object-tracking/yolo11x-veh5-*_best.pt` when one is present and stock `yolo11x.pt` when none is. It reuses the resolver `vehicle_finetuned` already had. The backend logs which one at startup: an info line with the file name, or a warning that it fell back to stock.
- `vehicle_finetuned`, its column and the `client/` switch are unchanged. With the file present both modes load the same weights. Without it `vehicle_finetuned` still fails with missing weights and `vehicle` runs stock.
- Investigate ingest keeps stock `yolo11x.pt` as its default. It shared the live default table, so it now has its own (`investigate._INGEST_MODEL`). "ANPR" in the owner's request is the live switch, and changing ingest would make new runs differ from earlier ones.
- What a client may pass as `model` is as it was, on `/api/analytics/start` and on an ingest run.
- `client/` labelled `vehicle` as stock yolo11x with COCO classes. Its legend now lists auto-rickshaw for both modes and says the mode loads the fine-tuned file when present.

Checked by reading the code and by one run:

| Check | Result |
|---|---|
| `observation_worker.py` with the fine-tuned file on a synthetic 720p H.264 stream through a scratch MediaMTX, 40 seconds | Loaded. `Classes: {0: 'car', 1: 'motorcycle', 2: 'bus', 3: 'truck', 4: 'auto_rickshaw'}`. 145 frames at 3.6 frames a second end to end on MPS with FP16 at 960, one worker with the GPU to itself. Telemetry published as `camera-<id>-vehicle.status.json` and `.jpg`. |
| Class filter | `build_vehicle_maps` takes ids and names from the loaded weights. On Ultralytics' stock `bus.jpg` the fine-tuned model was filtered on ids 0 to 4 and stock on 2, 3, 5, 7, and both called the bus a bus. |
| `vehicle_type` on a sighting | The worker sends the model's own class name, so `auto_rickshaw` can now appear. The column and schema are free text. Not seen end to end: the synthetic stream has no vehicles. |
| Telemetry names and evidence crops | Both come from the mode and the track, not the weights, and are passed for `vehicle` as before. |
| `model_version` on a sighting, `model` in worker status | Now the fine-tuned file's name for `vehicle` on this machine. Nothing in the backend or consoles compares it to a fixed name. |
| `analytics_source_selection_test.py` | Covers `vehicle` with and without the file, and Investigate's default. |

Two cautions:

- On that one `bus.jpg` the fine-tuned model scored the bus 0.27 and stock 0.93. The worker's threshold is 0.30. It is one European image and proves nothing by itself, but the repository's own comparison found the fine-tuned model's recall on real night CCTV at 0.334 against 0.641 for stock and advises against it for night and IR feeds ([v11x_fintune_comparison.md](../../multi-object-tracking/finetune/v11x_fintune_comparison.md)). Nobody has compared the two on sandbox cameras, by day or by night. To go back, move the file out of `multi-object-tracking/` and restart the backend.
- The cost is the same as stock: `yolo11x` at 960, 4.2 frames a second for the whole GPU on this M1, so about 1.4 each for three workers. `imgsz`, stride and the worker cap were not changed.

`smoke_test.py` passes `model=yolo11n.pt` on its start call, which still overrides the default. `analytics_concurrency_smoke_test.py` passes no model and asserts none; its workers now load the fine-tuned file on this machine. Neither was run: both need a backend on port 8000, and the first opens the sandbox. `smoke_test.py` waits for `Connected:` in the worker log, and the worker has printed `Connected over rtsp:` since the reader work, so that check was already stale.

### A camera and its workers read one stream

- When MediaMTX is running, a worker for a camera with an RTSP source reads `rtsp://127.0.0.1:<port>/<camera_id>`, the relay path its viewers use. The backend starts the relay, waits for the path, then starts the worker. All four worker modes go through it.
- Without MediaMTX, or when the relay is not ready within the start timeout, or when every slot feeds another worker, the worker reads the source directly as before.
- Slot rule: a worker's relay takes one of the `MAX_CONCURRENT_WEBRTC_RELAYS` slots and is never stopped for a viewer, focused or not, or for being idle. A worker's new relay at the cap takes a viewer's. A direct worker stream takes a slot. Viewers of cameras without a worker share what is left: one slot with three ANPR cameras and the default cap of 4.
- The analytics supervisor restarts a relay that goes away under a worker: at once the first time, then 20, 40, 80 and up to 300 seconds after the last attempt if it keeps going within a minute.
- Worker starts run one at a time and share the two-at-a-time relay limit with viewers.
- `GET /api/analytics/status` shows `feed`: `relay` or `direct`.

What the time check found. A plain `-c copy` relay hides a source whose timestamps go backwards, and does worse than hide it. With a source whose PTS stepped back 7.9 seconds every 8 seconds:

| Reader | What it saw |
|---|---|
| The workers' reader on the source directly | A step of -7867 ms and a new epoch at each restart, no reconnect. Five epochs in 26 seconds. |
| The same reader behind `ffmpeg -c copy` into MediaMTX | Every frame after the step 0.011 ms after the one before, `seen_at` stuck at one value, no new epoch. ffmpeg logged "Non-monotonic DTS ... changing to" 418 times. |

So a relayed worker would have stamped every sighting after a loop restart with the time of the restart and never reset its tracker. The relay now stops itself when its source steps back one second or more: its ffmpeg logs warnings to a pipe, the backend reads them, and only `[fatal]` lines are written to disk. The readers see a drop, the supervisor starts the relay again, and the worker reconnects into a new epoch. A smaller step back is still flattened and costs at most that much time. `-xerror` would do the same with one flag, but it ends ffmpeg on a step of one tick, and nothing here could show that sandbox streams never do that.

Verified with synthetic sources, a scratch MediaMTX as the gateway, the relay's MediaMTX on spare ports, real worker processes started by `analytics._start_worker`, and the supervisor's relay step on its 10-second tick:

| Check | Result |
|---|---|
| Start a vehicle worker | Relay ready and worker started in 2.3 s, `feed` `relay`. The worker's arguments held the loopback path and not the gateway's address. Connected 4.1 s later. |
| Upstream connections with the worker and an ffmpeg RTSP reader on the relay path | Gateway path: 1 reader. Relay path: 2 readers. |
| A person worker added on the same camera | `feed` `relay`. Gateway path still 1 reader, relay path 3. |
| Idle timeout set to 20 s, second reader gone, 40 s wait | Relay still running with the worker as its only reader. |
| Relay's ffmpeg killed | Restarted 4.8 s later (5.7 s on an earlier run). Worker reading again 16.0 s after the kill (16.9 s), after waits of 2, 4 and 8 s, in epoch 1 with tracker and plate votes reset. Gateway path back to 1 reader. |
| Worker stopped | Relay stopped 18.7 s later with the 20 s idle timeout, and the gateway path had no readers. |
| Source PTS stepped back once, 45 s in, through the relay | Relay ended at 44.6 s and logged one line. Restarted 5.5 s later. Worker in a new epoch 16.5 s after the relay ended, tracker reset. Relay still up 75 s later with its restart count cleared. |
| HEVC with B-frames, 640x360 at 25 | Relayed unchanged (`H265` track). Worker decoded it at 26 frames a second with `yolo11n`. |
| B-frame H.264 and HEVC through the relay for 17 s | No timestamp warning from ffmpeg. |
| Logs from all of the above | No stream URL in any worker, relay or MediaMTX log. |
| `analytics_shared_relay_test.py` (stubs, no network, in CI) | Passes. Eleven mutations of the rules each fail it. |
| The eight other offline scripts in `backend/README.md`, backend `pytest`, the three worker tests, `client/` lint and build | All pass, exit 0. |

Seen on the way: the B-frame HEVC stream stepped back 120 ms on the second frame after a join in one run of three, read directly with no relay. The reader started epoch 1 at once. It is harmless and it is not new.

Not verified:

- Anything against the sandbox. In particular whether its RTSP timestamps step back at a loop restart, whether real cameras trip the one-second rule when they should not, and how long a relay takes to be ready there. If a relay misses the 8-second start timeout the worker reads the gateway directly for that run.
- A browser on the shared path. The second reader was an ffmpeg RTSP client. A WHEP viewer and a worker on one path were not run together.
- The supervisor's reconcile and the HTTP start route with a database. The relay step and `_start_worker` were driven directly.
- `local_feed_test.py` was not rerun; the worker code did not change.

Known limits, left as they are:

- Recovery after a relay dies takes about 16 seconds, because the reader's second attempt lands just before the restarted path is ready.
- A WebRTC tile on a camera whose relay stops falls back to HLS and stays there until it is mounted again, as before. That now includes a relay stopped for a backwards timestamp.
- The owner raised `MAX_CONCURRENT_WEBRTC_RELAYS` to 6 on 2026-10-11, so three ANPR cameras leave three slots for viewing. Six RTSP streams is where the gateway lost one of six on 2026-10-10; drop back to 4 if tiles start falling back to HLS.
- A worker that started direct stays direct until it is restarted. HLS-only cameras are not shared.
- Pressing stop while a start is still waiting on its relay answers 404, and the worker then appears. The supervisor corrects it for vehicle modes; for person and suspicious, press stop again.
- A person or suspicious worker whose relay stays away for 180 seconds exits and is not started again, as with any other exit.

After restarting the backend, look at: the startup line naming the ANPR weights; `feed` in `/api/analytics/status` after switching ANPR on (`relay` expected); the worker log's `Model:` and `Classes:` lines; one `201` on `/api/webrtc/<id>/whep` for a camera that already has ANPR, answered quickly because its relay is up; and `webrtc-relay-<id>.log` for a "timestamps went backwards" line.

## Government mode: clips re-encoded, relay and proxy changed (2026-10-11)

Video loaded slowly in government mode because the clips in `/recorded-streams/` had B-frames and keyframes up to 16.7 s apart. MediaMTX closed every WebRTC reader, and HLS segments were about 10 s long. Three changes, with the numbers in [webrtc-relay-testing.md](../webrtc-relay-testing.md) under "Footage that government mode can play":

- The eleven clips were re-encoded in place: no B-frames, a keyframe every 2 seconds, CRF 18. The originals are in the owner's zip, not in `/recorded-streams/`. The folder is ignored by Git, so this change exists only on the owner's Mac.
- `government_feed_relay.py` sets `hlsAlwaysRemux: yes`, so a camera's first HLS playlist no longer waits for a viewer to start the muxer.
- `hls_proxy.py` no longer remembers a camera's `hls_url`. It reads it from the camera row on each request, so a camera played before a mode switch follows the switch.

The two code changes were committed on the branch `gov-relay-fixes` (base `853fb3b`) and not straight on `main`: the backend on port 8000 was running with `--reload` and was in use, and editing a `.py` file under `backend/` in that checkout would have restarted it. For the same reason the real relay was only checked with its old config.

Not verified: `hlsAlwaysRemux` on the real relay, playback through `/api/hls` after a switch in a running backend, ten tiles at once, and ANPR on the re-encoded clips. `record_live_clips.py` still records with B-frames; the flags it needs are in the same section.

## Pre-submission checklist

The sandbox portal lists eight items to verify. A read of the code on 2026-10-10 found two met and six partly met; the six were fixed the same day. Nothing below was run against the sandbox, to save the account's watch time.

| # | Item | Now | Evidence |
|---|---|---|---|
| 1 | Every client forces RTSP over TCP | Met | Workers, probe, survey capture, the relay, and `gateway_timing.py` all set it. |
| 2 | No timing from `CAP_PROP_FPS` or frame arrival time | Met | Every worker time is a PTS offset from one anchor per stream epoch ([ADR 0005](../decisions/0005-epoch-wall-clock-time-anchor.md), proposed). Windows are cut on PTS, ingest uses each frame's PTS, and a suspicious alert must carry its time. |
| 3 | Inter-frame gaps do not crash or stall | Met | The reader waits through a gap; a 10-second PTS jump is tested. |
| 4 | Reconnect with backoff, tested by restarting a feed | Met locally | 2, 4, 8, 16, 30 second waits after a failed open or a drop. `local_feed_test.py` kills and restarts a local publisher and sees `reconnects 0 -> 2`. |
| 5 | Decoder warnings on join are logged, not fatal | Met locally | A mid-GOP HEVC join logs three decoder lines and keeps reading. A failed open logs no endpoint. |
| 6 | Camera list and properties from `/api/ingest` | Met | Every property the catalogue carries is read and wins; the rest are derived by probe and marked with `properties_source`. |
| 7 | Mixed H.264 / H.265 and mixed resolutions | Met locally | H.264 and HEVC at 960x576, 1920x1080, and 2560x1440 decode at the right size. |
| 8 | Sane across a scene discontinuity | Met locally | On a new epoch the tracker, plate votes, and per-track sets reset in all three workers. |

"Met locally" means proven on synthetic streams through a local MediaMTX, not on the sandbox. To rerun (about 90 seconds, needs `mediamtx` and `ffmpeg`): `multi-object-tracking/.venv/bin/python multi-object-tracking/local_feed_test.py --worker`.

What an operator will notice: sandbox workers report sightings and alerts again, tagged `epoch_wall_clock`; there is a pause of at least 2 seconds after any drop; a reconnect resets tracks, so a vehicle can be reported once per epoch; workers now require `--url`.

Still open: whether the sandbox's loop restart makes PTS go backwards (through the relay that now ends the relay and the worker reconnects, see "Built on 2026-10-11"); an HLS source that drops mid-stream still writes `tcp://host:port` to the worker log file (the Logs panel redacts it); cameras with no stored properties need one `POST /api/probe?missing=true` pass.

## Verification performed

| Command | Result |
|---|---|
| `networkQuality -s` | Downlink 168 Mbps, uplink 177 Mbps. |
| `ffprobe -rtsp_transport tcp` against `cam01` to `cam30`, metadata only, no credentials | All 30 answered `401 Unauthorized` at `DESCRIBE`. |
| Same, with the sign-in email and password as the RTSP user and password | 29 of 30 opened; `cam25` timed out. 23 H.264, 6 HEVC, 960x576 to 2560x1440, 10 to 50 frames a second. |
| `ffmpeg -c copy` to a discarded pipe, 1, 3, 6, 9, then 12 cameras at once, 8 seconds each | 0.2 to 2.0 Mbps per camera. First byte in 2 to 3.5 seconds up to six streams, 5.5 Mbps in total at six. At nine, two failed. At twelve, five opened and throughput fell to 0.6 Mbps. Minutes later one stream alone took 15 seconds. |
| Sandbox sign-in page, anonymous, during the slow spell | First byte after 5.6, 11.6, and 6.0 seconds. Connect and TLS under 0.05 seconds. |
| HLS straight from the gateway during the slow spell, 1, 3, 6, then 9 cameras | Sign-in 16.5 seconds. A 6-second segment took a median of 31, 14, 100, and 159 seconds. |
| `gateway_timing.py web`, healthy spell | Page in 0.1 to 2.8 seconds, connect 0.02 seconds. |
| `gateway_timing.py hls 1`, then `hls 3 6`, healthy spell | Sign-in 0.2 seconds. One camera: segment in 1.1 seconds, 1.9 Mbps. Three: 4.0 seconds, 2.1 Mbps. Six: 14.2 seconds, 1.9 Mbps, too slow to play. |
| `gateway_timing.py rtsp 1`, healthy spell | First byte 3.3 seconds, 0.27 Mbps, faster than real time. |
| `hls_proxy_path_test.py`, `sandbox_login_test.py`, `analytics_source_selection_test.py`, `logs_access_test.py`, backend `pytest` | All pass. |
| `npm run lint` and `npm run build` in `frontend-v3/` and `client/` | Exit 0. |
| `POST /api/probe` for `cam01`, `cam02`, `cam06` on the running backend | `transport_ok` is `rtsp` for each. The camera API response carries no RTSP URL. |
| One camera fetched through the running proxy, twice, as two viewers | First playlist in 3.6 to 17 seconds, the second viewer's in 12 to 17 ms. Key in 10 ms the second time. Segment first byte before the download finished, chunked. All replies `no-store`. |
| Four segments at once through the proxy on a slow spell | 33 to 42 seconds each, all `200`. `/api/auth/me` answered in 13 to 17 ms meanwhile. |
| `webrtc_rtsp_down_test.py`, the four scripts above, and backend `pytest`, 2026-10-10 | All pass. `npm run lint` and `npm run build` in `frontend-v3/` exit 0. |
| Three offers for `cam01` through the route code in one Python process, 2026-10-10 about 18:05 IST. No HTTP server, no sign-in, MediaMTX not running. | 5.1 seconds, under 1 millisecond, then 4.1 seconds with `retry`. All three `502`. The slow two each started ffmpeg against the gateway. The log does not say why they failed: either the gateway refused them, or it accepted them and ffmpeg found no MediaMTX to publish to. |
| `ffprobe`, metadata only, `cam01` with the sign-in pair, 2026-10-10 18:07 IST | Opened in 3.8 seconds, H.264. RTSP was accepting this camera again. |
| `ffmpeg -f null` decode of a synthetic 1080p50 H.264 clip at 4 Mbps | Software decode about 15% of one core in real time, VideoToolbox about 3%. |
| Ultralytics `predict` on one 1080p frame, MPS, FP16 | `yolo11x.pt` at 960: 4.2 frames a second, process RSS about 0.9 GB. `yolo11x.pt` at 640: 7.4. `yolo11n.pt` at 640: 38.9 one at a time, 103 in batches of 8. |

The detector figures are for the detector alone on a noise frame; tracking, plate reading, and JPEG encoding come on top. The decode figure is for synthetic content. All gateway figures come from one afternoon on a gateway shared with other teams.

## Current failure or blocker

On 2026-10-10 the gateway's RTSP host answered `401` to the same sign-in pair that worked on 2026-10-08 ([sandbox-access.md](../sandbox-access.md)). The likely cause is the account's watch-time cooldown. Solution 3 was built later the same day, after RTSP was accepting streams again, and is proven on synthetic streams only. During a cooldown workers and the relay cannot open a camera, and the wall stays on HLS.

At 18:07 IST the same day one metadata probe of `cam01` with the same pair opened. Only that camera was tried, once. Rerun `gateway_timing.py rtsp 1` before treating RTSP as back.

Finding 8 is addressed by the epoch anchor in ADR 0005, which is proposed and not yet accepted, and has not been run against the sandbox. Finding 1 bounds the HLS video wall whatever the code does; the relay path is the way round it.

## Next smallest action

Sign in to the console in Chrome on the backend's machine, open the Live view, and follow "Checking the wall in a browser" in [webrtc-relay-testing.md](../webrtc-relay-testing.md): three tiles should read `webrtc` with one `201` each on `/api/webrtc/<id>/whep` and no `/api/hls/` requests. Keep it short, since every playing tile spends watch time. Then decide the time anchor (solution 6).

## Decisions made

- RTSP credentials are added when a URL is used and are never stored, so the registry, exports, and API responses keep the bare URL.
- The proxy keeps a complete playlist and a 16-byte key in memory for 60 seconds, the reuse time the gateway's own header gives a playlist. Segments are never kept and every reply is `no-store`. This is the reading of "streamed, not stored" used here; the owner has not been asked about the playlist and key specifically.
- Survey capture does not get the credentials, so it writes no sandbox still.
- The relay's ffmpeg logs at `fatal`, since a lower level writes the input URL with its credentials to a log file.

Left as it was after review: when the gateway drops the session, the old upstream client is closed 50 seconds later even if a segment is still coming through it. That costs one refetched segment per tile after a session change.

## Decisions still open

- Whether a worker may anchor a stream's first frame to the wall clock. `GOV-ING-004` forbids frame-arrival time and HLD section 6.1 says the worker never invents a time, so this needs an ADR.
- Whether a smaller detector is acceptable for live ANPR. Plate crops come from the full frame, so OCR resolution does not change, but confirmation needs about nine analysed frames of a tracked vehicle (`min_track_len: 3` plus plate votes) and low frame rates starve it.
- Which console runs the demo, and from which origin.
- Whether tiles that are not playing may show a still. It means frames written to disk (the worker snapshot file already is one).
- Whether a second machine runs extra workers against this backend.

## Local state to recreate

MediaMTX 1.21.2 is installed on this M1 since 2026-10-10, so the next backend start runs it and the focused player and the wall tiles in `frontend-v3` try WebRTC first. While RTSP answers `401` the first attempt fails after 2 to 4 seconds and falls back to HLS; later attempts fail at once for two minutes (see "Added on 2026-10-10"). An earlier version of this note said that setting `MEDIAMTX_BIN` to a missing name skips the attempt. It does not. Until the relay work later that day the relay's ffmpeg started whether or not MediaMTX was running; now an offer fails at once when MediaMTX is down. The player tries WebRTC for any camera with a stream URL. The registry holds the 30 synced sandbox cameras that `gateway_timing.py` reads.

## Evidence

The tables above and in [sandbox-access.md](../sandbox-access.md). Nothing from the sandbox was saved to disk.
