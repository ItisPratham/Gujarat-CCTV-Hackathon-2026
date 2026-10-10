# ADR 0005: Anchor a stream epoch to the worker's clock when the feed gives no absolute time

Status: Proposed

Date: 2026-10-10

Owners: Team

## Context

A worker needs a UTC time for each frame it reports on. A sighting carries `seen_at`, a count window has a start and an end, and a suspicious alert has an `event_time`. The decoder gives only PTS, which counts from the start of the connection and says nothing about the time of day.

Until now the only source of absolute time was the `EXT-X-PROGRAM-DATE-TIME` tag in a camera's HLS playlist. The worker fetched the playlist, paired the tag with the current PTS, and took later times from PTS deltas. That stopped working on the sandbox for two reasons recorded in [the camera-scale handoff](../handoffs/camera-scale-50.md) (finding 8): the current playlists do not carry the tag, and the HLS host now serves playlists only to a signed-in session, which the backend holds and a worker does not.

The effect was that `seen_at` was always empty. A vehicle worker that confirmed a plate reported nothing. The suspicious worker posted alerts with no time and the backend stamped them with its own clock on receipt. Each worker also asked the gated host for a playlist every three seconds for as long as it ran.

`GOV-ING-004` requires PTS for video-derived timing and forbids frame-arrival wall time and reported FPS.

## Decision

When a feed gives no date tag, the worker reads its own UTC clock once, for the first frame of a stream epoch, and takes every later time in that epoch from that reading plus the PTS delta. A stream epoch is one unbroken run of PTS. A new one starts on a reconnect and whenever PTS goes backwards.

"No date tag" covers an RTSP source, a playlist the worker cannot fetch, and a playlist without the tag. If the tag is there it is still used, and refreshed every 30 seconds as before.

A wall-clock anchor is not replaced within its epoch. If the tag shows up later, the worker picks it up at the next epoch.

Every time derived this way is labelled. `time_source` is `program_date_time` or `epoch_wall_clock`, and it is in the worker's telemetry, in its log, and in the sighting, count and alert payloads. The backend accepts the field and does not store it, because storing it needs a column on three tables and no migration was made for this.

Two changes go with it. The backend no longer hands a worker the HLS URL of a sandbox camera whose HLS host needs the session, so the polling stops. `event_time` is now required on `POST /api/alerts/suspicious`, and the backend no longer falls back to its own clock.

This does not use frame-arrival time in the sense `GOV-ING-004` forbids. The clock is read once per epoch. The spacing between any two frames in an epoch comes from their PTS, so a burst of buffered frames, a stall, or a slow detector does not move any time.

## Consequences

Positive:

- a worker on an RTSP-only or tagless feed reports sightings, counts and alerts again;
- intervals inside an epoch are as exact as the stream's PTS;
- the worker no longer contacts the gated HLS host; and
- a reader of telemetry or the worker log can tell a derived time from one the feed supplied.

Negative:

- times from two cameras line up only as well as the machine clock and the time each stream took to connect. Opening a stream buffers packets before the first frame is decoded, so the first frame is about a second old when the clock is read. In a local probe of a 1080p HEVC stream it was about 1.4 seconds. Expect cross-camera order to be uncertain within a second or two;
- the time is when this machine saw the frame, not when the camera captured it. Gateway delay is included and cannot be measured from here;
- workers on different machines agree only if their clocks do, so each machine needs NTP;
- a camera anchored to a date tag and one anchored to the clock can disagree by the gap between the gateway's clock and ours, which a comment in `camera_feeds.py` records as several seconds on the sandbox;
- a stored sighting, count or alert does not say which anchor its time came from. Only telemetry and the worker log do; and
- if the one playlist fetch at the start of an epoch fails, that epoch uses the clock even when the tag exists.

## Alternatives considered

- Keep reporting nothing without a date tag. This is what the code did, and on the current sandbox it means no sighting is ever recorded.
- Stamp each frame with the time it arrived. `GOV-ING-004` forbids it, and it is wrong whenever frames arrive in bursts, which they do after every join and every stall.
- Let the backend stamp each report when it receives it. This is arrival time plus inference delay, and it was the suspicious-alert fallback this decision removes.
- Have the backend read the playlist's date tag with its session and pass it to the worker. The current playlists carry no tag, so there is nothing to pass. It would be worth doing if the tag returns.
- Read the sender's clock from RTSP (RTCP sender reports). OpenCV's capture does not expose it, so this needs a different reader, and nobody has checked whether the gateway's reports carry a real clock. Not tried.
- Add a `time_source` column to the three tables. Deferred: it needs a migration, and nothing reads the value from the database yet.

## Validation / revisit trigger

- `multi-object-tracking/camera_feeds_timing_test.py` checks, offline, that an epoch without a date tag takes one clock reading, that later times are that reading plus the PTS delta whenever the frames arrive, and that a new epoch anchors again.
- `multi-object-tracking/local_feed_test.py` checks the same against local RTSP streams, including one whose frames are unevenly spaced and one whose publisher is killed and restarted.
- `multi-object-tracking/worker_payload_test.py` checks that count windows are cut on PTS and that every sighting, count and alert carries `time_source`.
- `backend/tests/test_worker_event_time.py` checks that a suspicious alert without `event_time` gets `422`.
- Revisit if the gateway's playlists carry the date tag again, if journey reconstruction needs cameras ordered more finely than a second or two, or if `time_source` has to be queried from stored records.
