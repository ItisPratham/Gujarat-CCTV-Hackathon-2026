# Sentinel analytics workers

This directory contains the heavy, separate Python environment for the live
analytics workers. It is intentionally separate from `backend/.venv`: the
backend starts a worker as a subprocess and receives observations or aggregate
counts over HTTP.

Use the backend's analytics endpoints for normal operation. They select the
registered stream source, force RTSP/TCP when RTSP is used, and keep worker
lifecycle, logs, and the bounded concurrency limit visible to the operator
console.

## Prerequisites

- The backend is running and its database migrations have been applied.
- The authorised sandbox catalogue URL is configured in `backend/.env`, and
  the desired camera has been synchronised into the registry.
- `WORKER_API_TOKEN` is configured in `backend/.env`; the backend passes it
  to subprocesses as `SENTINEL_WORKER_API_TOKEN` so ingestion cannot reuse a
  human browser session.
- Python 3.13 and `ffmpeg` are available on `PATH`.

Do not put catalogue URLs, stream URLs, tokens, or observed identifiers in
this README, commands copied into Git, or worker logs.

## macOS / Apple Silicon setup

Create the worker environment from the repository root:

```zsh
cd multi-object-tracking
python3.13 -m venv .venv
source .venv/bin/activate
python -m pip install --upgrade pip
python -m pip install torch torchvision ultralytics opencv-python numpy fast-alpr onnxruntime
```

The checked-in `requirements.txt` includes CUDA packages for NVIDIA/Windows
development. Do not install it unchanged on macOS. PyTorch automatically uses
Apple Metal (`mps`) when it is available; `onnxruntime` is the portable OCR
runtime for this setup.

Verify the environment:

```zsh
python -c "import torch; print(torch.__version__); print('MPS available:', torch.backends.mps.is_available())"
```

The first worker start can download the YOLO model weights, so it may take
longer than later starts.

### Vehicle weights

Weights (`*.pt`) are not in Git. The fine-tuned vehicle model is a file named
`yolo11x-veh5-<timestamp>_best.pt` in this directory. It has five classes
(car, motorcycle, bus, truck, auto_rickshaw) and was trained at 960 px. Share
the file through the team channel. The backend picks the newest one it finds
at startup, so restart it after adding a file.

There are two vehicle modes, chosen per camera, and a camera runs one or the
other:

- `vehicle` is what the console's ANPR switch turns on. Since 2026-10-11 it
  loads the fine-tuned file when one is present. Without the file it loads
  stock COCO `yolo11x.pt`, which has no auto-rickshaw class and which
  Ultralytics downloads on first use, and the backend logs one warning at
  startup saying so.
- `vehicle_finetuned` loads the fine-tuned file and fails with a
  missing-weights error without it. The `client/` console has its per-camera
  switch; from the API it is `mode=vehicle_finetuned` or the camera's
  `analytics_finetuned_enabled` flag (see `docs/api.md`).

On a machine that has the file, both modes load the same weights, so the two
can no longer be compared side by side by switching modes. To run stock
weights there, move the fine-tuned file out of this directory and restart the
backend, or start a worker with `?model=yolo11x.pt`. Offline Investigate
ingest was not changed and still defaults to stock `yolo11x.pt`.

Two things to know before relying on the fine-tuned weights:

- Night and infrared footage. The comparison write-up measured recall on real
  night CCTV at 0.334 for the fine-tuned model against 0.641 for stock, and
  recommends stock for night and IR feeds
  ([finetune/v11x_fintune_comparison.md](finetune/v11x_fintune_comparison.md),
  sections 5 and 6). Those numbers come from that write-up's own datasets,
  not from sandbox feeds.
- Speed. It is `yolo11x` at 960, the same cost as stock. On the owner's M1
  stock `yolo11x` at 960 measured 4.2 frames a second for the whole GPU, so
  three workers get about 1.4 each. One fine-tuned worker alone ran at 3.6
  frames a second end to end on a synthetic 720p stream on 2026-10-10.

The workers read class ids and names from whichever weights they load, so
either file works without a code change: the class filter, the `vehicle_type`
on a sighting, and the detector view's labels all come from the model's own
names. Telemetry files are named after the mode (`camera-<id>-vehicle.*`), not
the weights. Person and suspicious-activity workers keep their own models; do
not point them at the vehicle weights. The training setup is in
[finetune/](finetune/README.md).

## Start and monitor one ANPR worker

Use a camera ID already present in the registry. A worker reads a live stream
for as long as it runs, so the backend enforces a bounded concurrency limit.
The default is **3 concurrent ANPR workers**; configure `MAX_CONCURRENT_VEHICLE_WORKERS`
in `backend/.env` to set a different bounded limit that your infrastructure can handle.
When enabled ANPR cameras exceed this limit, additional ones queue and start
automatically when a worker slot frees. Do not treat this as an unbounded setting.

To enable ANPR for a camera:
1. Use the authenticated Live view and toggle the ANPR switch for that camera
2. The toggle immediately enables the worker (or queues it if at capacity)
3. The backend supervisor handles concurrent start/stop and reconciles the persistent intent

Monitor a running worker's activity locally:

```zsh
tail -f worker_logs/camera-YOUR_CAMERA_ID-vehicle.log
```

If ANPR fails to start, the error appears in the UI and the enabled flag is
automatically reverted. Queued cameras show queue position and any reported failures.

The vehicle worker performs detection, tracking, and corroborated plate
reading. It reports only confirmed plates to `POST /api/sightings`; a matching
active watchlist entry can then create an alert.

### Stream transport and timestamp behaviour

**RTSP/TCP inference with HLS fallback:**

- The analytics supervisor prefers a registered RTSP endpoint and forces TCP
  through OpenCV's FFmpeg backend. This applies to catalogue and manually
  registered streams. A worker does no camera discovery of its own: `--url`
  is required, and the backend always passes it.
- When the backend's local MediaMTX is running, `--url` is the camera's relay
  path on this machine (`rtsp://127.0.0.1:<port>/<camera_id>`), not the
  source. The relay's ffmpeg is then the only connection to the source, and a
  viewer of the same camera reads the same path, so a camera that is watched
  and analysed costs one gateway stream. The loopback URL carries no
  credentials. Without MediaMTX, or when the relay cannot start, the worker
  reads the source itself as before. The slot rule and what happens when a
  relay dies are in [docs/webrtc-relay-testing.md](../docs/webrtc-relay-testing.md).
- When the same camera also has HLS, a failed RTSP open falls back to HLS, and
  the HLS media playlist's `EXT-X-PROGRAM-DATE-TIME` tag is the time anchor
  even while frames are decoded from RTSP.
- The backend does not pass that HLS URL for a sandbox camera whose HLS host
  needs the signed-in session. The session lives in the backend, so a worker
  could neither play that fallback nor read a date tag from it.

**Where a frame's time comes from:**

- Every time a worker reports is a frame's PTS mapped to UTC through one
  anchor per stream epoch. A new epoch starts on a reconnect and whenever PTS
  goes backwards (the sandbox's loop restarting).
- Through the relay a backwards step arrives as a reconnect. ffmpeg cannot
  copy a timestamp that goes backwards and would flatten it into a clock that
  stops, so the relay ends itself when its source steps back a second or
  more, the supervisor starts it again, and the worker reconnects into a new
  epoch. Measured on a synthetic source: new epoch 16.5 seconds after the
  step. A step back of under a second is flattened and costs at most that
  much time.
- If the playlist carries a date tag, that is the anchor, refreshed every 30
  seconds: `time_source` is `program_date_time`.
- If it does not (an RTSP source, a playlist the worker cannot fetch, a
  playlist without the tag), the first frame of the epoch is anchored to this
  machine's UTC clock, once, and every later time in the epoch is that reading
  plus the PTS delta: `time_source` is `epoch_wall_clock`. The clock is read
  once per epoch. Frame arrival time and `CAP_PROP_FPS` are never used. The
  cost is that times from two cameras line up only as well as the machine
  clock and the time each stream took to connect, a second or two. See
  [ADR 0005](../docs/decisions/0005-epoch-wall-clock-time-anchor.md).
- `time_source` is in the worker's telemetry, in its log (one
  `[feed] epoch N: time anchored from ...` line per epoch) and in every
  sighting, count and suspicious-alert payload. The backend accepts it but
  does not store it.
- Person and suspicious count windows are cut on stream time: a window closes
  once its frames span `--window-seconds` of PTS, or when the epoch changes.

**Drops, restarts and the log:**

- After a failed open or a dropped stream the reader waits 2, 4, 8, 16, then
  30 seconds between attempts. The wait starts from 2 seconds again only after
  a connection has held for 10 seconds.
- On a new epoch the workers reset the tracker, the plate votes and their
  per-track state (reported plates, alerted tracks, danger streaks). Track ids
  keep counting up, so an id is never reused within one worker.
- A sighting the backend did not answer is sent again. The vehicle worker
  keeps it in a pending list after a network error, a `5xx` or a `401`, and
  drops it after any other `4xx`. The list holds at most 200 sightings, each
  is sent at most 20 times, and after a failure the worker waits 2 seconds,
  doubling up to 60, before it sends anything. Each sighting carries a
  `client_ref` (a UUID), so one the backend had stored before the answer was
  lost comes back as `200` with the stored row and is not stored twice. A
  track counts as reported only once the backend has answered.
- The suspicious worker marks a track alerted only when the backend has taken
  the alert, and waits 5 seconds after a failed POST before it posts another.
- Two things are still lost. The pending list is in memory, so sightings
  waiting in it go when the worker exits or is restarted. Person and
  suspicious count windows are posted once, and a window whose POST fails is
  not sent again; that needs an idempotency key on `POST /api/analytics/counts`
  first.
- libav's decoder errors, such as the missing-reference lines an HEVC stream
  produces when it is joined in the middle of a GOP, go to the worker log and
  are not fatal. OpenCV's own log is kept at warnings. While a stream is being
  opened, anything written to stderr is held and printed with its URLs
  replaced by `<scheme>://<redacted>`, because a failed open is where libav
  names the endpoint. One gap remains: an HLS stream that loses its connection
  between segments can still print `tcp://host:port` to the log file. The
  Logs panel redacts it; the file on disk does not.

**Browser playback:**

- A browser cannot play raw RTSP. The focused Live player asks the authenticated
  backend for WHEP/WebRTC; FFmpeg pulls RTSP over TCP (or HLS if RTSP is absent),
  republishes it into local MediaMTX, and MediaMTX serves WebRTC to the browser.
  A worker on the same camera reads that same MediaMTX path.
- Grid tiles and the focused player's fallback remain HLS-based. An RTSP-only
  camera is therefore focusable but has no grid playback or HLS fallback if
  WebRTC negotiation fails.

**Live-state semantics:**

- The tile's "live" flag reflects the catalogue's `is_live` metadata and stored
  URL availability, **not** whether the player has actually buffered media.
- The UI displays `connected` only after the HLS player buffers a fragment.
- `Reconnecting` means the relay is retrying a failed or expired session.

### Stopping ANPR

Use the authenticated Live view's ANPR toggle to disable the worker.
Disabled workers do not queue; you can re-enable them anytime to start immediately
(if capacity is available) or queue them if at the limit.

## Person-counting worker

The optional person mode records periodic aggregate counts. It does not
identify people, create sightings, match watchlists, or create alerts.

Select Person mode in the authenticated Live view. The same role boundary
applies: a viewer may inspect status and detector output, while an operator
grant is required to start or stop the worker.

## Tests

Run these from the repository root. The first three use no stream, model or
backend.

```zsh
multi-object-tracking/.venv/bin/python multi-object-tracking/camera_feeds_timing_test.py
multi-object-tracking/.venv/bin/python multi-object-tracking/camera_feeds_transport_test.py
multi-object-tracking/.venv/bin/python multi-object-tracking/worker_payload_test.py
multi-object-tracking/.venv/bin/python multi-object-tracking/local_feed_test.py
```

`local_feed_test.py` needs `mediamtx` and `ffmpeg` on `PATH` and takes about a
minute, so it is not a CI check. It publishes test patterns into a scratch
MediaMTX on `127.0.0.1` and reads them back with the workers' reader: H.264
and HEVC at three resolutions, an unevenly spaced stream, a join in the middle
of a GOP, a killed and restarted publisher, and a recording whose frame times
must follow PTS. Add `--worker` to also run the vehicle worker for twelve
seconds on one of the streams. It contacts no camera.

## Common failures

- **Worker not found:** create this directory's `.venv`; the backend resolves
  the worker interpreter from `multi-object-tracking/.venv`.
- **Catalogue unavailable:** confirm the authorised `SANDBOX_CATALOGUE_URL`
  in `backend/.env`, restart the backend, and re-run the registry sync.
- **`MPS available: False`:** the worker will run on CPU and may not keep up
  with a live feed. Do not compensate by opening multiple workers.
- **No sightings or alerts:** the worker may be healthy but have no confirmed
  readable plate yet. Check its log and telemetry before treating this as a
  failure. `time_source` in the telemetry says what its times are anchored to.
- **Live tile says reconnecting:** the catalogue's `live` flag and a stored
  HLS URL are not proof of current browser playback. The Live view labels an
  active tile `connected` only after it buffers a media fragment; reconnecting
  means the relay is retrying a failed or expired stream session.

For the event semantics, timestamp anchoring, and known limitations, see
[`docs/model2-build-spec.md`](../docs/model2-build-spec.md).
