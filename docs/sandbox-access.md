# Sandbox Access Runbook

Status: local access observations recorded 2026-08-28; security review updated 2026-08-30; sandbox access model replaced 2026-09-01 (see bottom section — the catalogue transport gap below is now resolved).

This is a redacted development runbook for the current sandbox. It records what a team member observed from a local network; it is not an official protocol specification or proof of portal entitlement. The official resource guide remains authoritative. See [source-register.md](source-register.md).

## Security boundary

Obtain the catalogue, dashboard, and per-camera endpoint values only through the approved team channel or participant portal. Never commit service hosts, RTSP/WebRTC/HLS URLs, token-bearing URLs, copied catalogue responses, or downloaded footage.

Set local values without Markdown brackets or link syntax:

```bash
export SENTINEL_CATALOGUE_URL='https://provided-outside-git.invalid/api/ingest'
export SENTINEL_BROWSER_BASE_URL='https://provided-outside-git.invalid'
```

The literal syntax is `https://host/path`, not `[https://host/path](https://host/path)`.

## Confirmed working checks

### Read redacted catalogue structure

This direct catalogue request succeeded without a bearer token during the 2026-08-28 check. It returned 30 camera entries at that time. This does not establish participant-portal access or guarantee that the policy will remain unchanged.

```bash
curl --fail-with-body --silent --show-error \
  "${SENTINEL_CATALOGUE_URL}" |
jq '{
  camera_count: (.cameras | length),
  camera_fields: (.cameras[0] | keys)
}'
```

Expected fields include camera identity/location, reported media properties, and `rtsp_url`, `webrtc_url`, and `hls_live_url`. Do not print or persist endpoint values in routine logs.

### Browser preview over HTTPS

The browser dashboard and per-camera page were reachable through HTTPS. Use the page below for operator preview, replacing `1` with the catalogue camera ID:

```text
${SENTINEL_BROWSER_BASE_URL}/camera/1
```

The camera page uses an HTTPS `/stream/<id>` browser fallback. This bounded request checks its response without saving media:

```bash
curl --silent --show-error \
  --dump-header - \
  --output /dev/null \
  --range 0-0 \
  --max-time 10 \
  "${SENTINEL_BROWSER_BASE_URL}/stream/1"
```

The observed response was `206 Partial Content` with `Content-Type: video/mp4` and `Accept-Ranges: bytes`.

### Resolve and verify the HLS playlist

The observed `hls_live_url` value for Camera 1 was a relative playlist path, not a complete URL. Resolve it against the public HTTPS browser base before use. This is a candidate fallback and is not yet confirmed as a worker-facing transport.

```bash
CAMERA_ID='1'

HLS_PATH="$(
  curl --fail-with-body --silent --show-error "${SENTINEL_CATALOGUE_URL}" |
  jq -er --arg camera_id "${CAMERA_ID}" \
    '.cameras[] | select(.id == $camera_id) | .hls_live_url'
)"

case "${HLS_PATH}" in
  http://*|https://*) HLS_URL="${HLS_PATH}" ;;
  *) HLS_URL="${SENTINEL_BROWSER_BASE_URL}${HLS_PATH}" ;;
esac

curl --silent --show-error \
  --range 0-1023 \
  --max-time 10 \
  "${HLS_URL}" |
head -n 1
```

Proceed only when the command prints `#EXTM3U`. A timeout, HTML response, empty response, or another content type is a failed HLS verification and must be surfaced as degraded health rather than silently replaced with a download path.

## Evidence boundary

Do not download or record sandbox footage. Routine diagnostics may inspect bounded response headers or an HLS manifest without persisting media, as shown above. Build repeatable decoder and failure tests with a synthetic or explicitly approved representative stream. Any exceptional frame capture requires separate human approval for its exact purpose and retention; this runbook does not grant it.

## Confirmed limitations

| Path | Result from the 2026-08-28 local check | Implication |
|---|---|---|
| RTSP endpoint from the catalogue | TCP connection timed out before RTSP negotiation or authentication. | Cannot yet use RTSP/TCP for inference from that network. |
| `webrtc_url` from the catalogue | HTTP connection timed out before SDP/WebRTC negotiation. | Cannot yet use low-latency WebRTC preview from that network. |
| `hls_live_url` from the catalogue | Camera 1 returned a relative playlist path; no successful manifest retrieval has been recorded yet. | Resolve it against the HTTPS browser base and verify `#EXTM3U` before any use. |
| HTTPS `/stream/<id>` with `curl -O` | The server returned an 8 MiB partial MP4 response, not the complete object. | Never use it as a media-download or analytics path. |
| `ffprobe` on that 8 MiB file | `moov atom not found`. | The partial MP4 lacks the index metadata and cannot yield reliable media properties. |

The HTTPS fallback is suitable for a browser player, whose range requests can obtain the MP4 index and the portions needed for viewing. It is not an approved substitute for real-time worker ingestion. `GOV-ING-010` and `GOV-ING-015` prohibit a download-then-analyse design.

## Safe endpoint extraction for diagnostics

Use these only in a local terminal. Do not echo their values into shared logs or commit them to fixtures.

```bash
RTSP_URL="$(
  curl --fail-with-body --silent --show-error "${SENTINEL_CATALOGUE_URL}" |
  jq -er '.cameras[] | select(.id == "1") | .rtsp_url'
)"

WEBRTC_URL="$(
  curl --fail-with-body --silent --show-error "${SENTINEL_CATALOGUE_URL}" |
  jq -er '.cameras[] | select(.id == "1") | .webrtc_url'
)"
```

## Next required action

Obtain an authorised, reachable worker-facing transport: RTSP over TCP, verified WHEP/WebRTC, or HLS. The source owner must expose the required port or provide an HTTPS-native endpoint. Until then, use a local protocol-compatible synthetic stream for worker development and keep the official HTTPS path limited to browser-preview validation.

## WebRTC/WHEP browser preview (2026-08-31)

The two rows above are still true: the catalogue's own `webrtc_url` and raw RTSP both time out before protocol negotiation from this network. Rather than wait on that, the Live view's low-latency preview is served by a **local MediaMTX relay** instead: ffmpeg pulls the one transport that does work (the same `hls_live_url` the ANPR/person workers already consume directly) and republishes it into a locally-run MediaMTX instance over RTSP, which then serves real WHEP back out. See `docs/webrtc-relay-testing.md` for setup and verification, and `backend/app/pipeline/webrtc_relay.py`'s module docstring for the implementation.

This is not a substitute for the still-open catalogue transport gap above — it is a same-machine workaround. Everything MediaMTX exposes (its RTSP ingest, WHEP, and control API) is bound to `127.0.0.1` only, and the WebRTC *media* plane (unlike the SDP signaling, which the backend proxies and RBAC-gates the same as HLS) is never tunnelled through the backend — it flows directly between the viewing browser and MediaMTX's WebRTC listener. That is sufficient for this project's current same-machine dev/demo topology (backend, MediaMTX, and the browser all on one host) but would need a reachable host/IP and ICE/NAT handling to serve a browser on a different machine — a real limitation, not something this design solves.

## 2026-09-01 sandbox update — direct-media access now working

The source owner issued an updated integrator's guide and access credentials through the approved team channel. The catalogue transport gap recorded above (RTSP/WHEP timing out before negotiation) is resolved under this new model — it was a network/access-model issue on the old sandbox, not a protocol limitation on our side. Set local values the same way as above, without Markdown link syntax, and never commit them:

```bash
export SANDBOX_CATALOGUE_URL='https://provided-outside-git.invalid/cameras.json'
export SANDBOX_BROWSER_BASE_URL='https://provided-outside-git.invalid'
export SANDBOX_ACCESS_PASSWORD='provided-outside-git'
export SANDBOX_ACCESS_EMAIL='provided-outside-git'
export SANDBOX_STREAM_HOST='provided-outside-git'
```

**What changed:**

- **Auth model.** The catalogue and HLS host now sit behind a password-gated session, not the old no-auth/bearer-header model. `POST {SANDBOX_ACCESS_PASSWORD}` to `{SANDBOX_BROWSER_BASE_URL}/auth/login` for a session cookie; reuse that cookie/client for the catalogue fetch and every HLS request. Implemented in `sandbox_login()` in `backend/app/pipeline/catalogue.py`; the HLS proxy (`backend/app/routers/hls_proxy.py`) logs in once per fresh upstream client. Update 2026-10-07: the sign-in form now also asks for a registered email. Its fields are `email` and `password`, read from the live page with one anonymous GET. With `SANDBOX_ACCESS_EMAIL` set the backend posts both; without it the backend posts the password alone, as before. The sandbox answers a rejected sign-in with HTTP 200 and the sign-in page again, so `sandbox_login()` looks for that page and raises. `POST /api/sync` and the HLS proxy then answer 502 and name the sign-in, where they used to report a non-JSON catalogue and an expired session. A real sign-in with the email first succeeded from this repository on 2026-10-08 (see that section below); before that the checks were offline (`backend/scripts/sandbox_login_test.py`).
- **HLS access rules seen 2026-10-07.** The gateway serves HLS only to a browser `User-Agent` (`403` "browser required" otherwise) and to one signed-in session per IP (`403` "one session per IP" on any other). The backend's HLS proxy therefore forwards the player's `User-Agent` and keeps a single upstream session for all players. A catalogue sync or a worker that signs in from the same IP takes that session; the proxy signs in again on the next player request. The playlists are complete lists (`#EXT-X-ENDLIST`, about 7,200 segments) with no `EXT-X-PROGRAM-DATE-TIME` tag, so HLS gives the workers no absolute timestamp to anchor sightings on.
- **Catalogue shape.** Each entry is now only `{"id": "cam01", "name": "..."}` — no per-camera media URLs, no reliable sequential `number` field. `camera_number` is derived from the id's own numeric suffix (`cam01` → `1`); RTSP and WHEP URLs are built from the fixed templates the guide documents, keyed on that id. See `parse_gov_feed_catalogue()` in `catalogue.py`.
- **RTSP/WHEP are unauthenticated and reachable.** (No longer true for RTSP since 2026-10-08; see that section below.) Served directly off a public IP (`SANDBOX_STREAM_HOST`), separate from the CDN/browser host — confirmed with a real, unauthenticated `ffprobe`/RTSP probe against multiple cameras (h264, 1920x1080 or 1280x720/960, 25-50 fps depending on camera). HLS stays on the password-gated CDN/browser host.
- **HLS segments are AES-128 encrypted**, confirmed live (`#EXT-X-KEY:METHOD=AES-128,URI="/enc.key"`). The key URI is an *absolute* path, which an HLS player resolves against the player's own page origin per spec, not the playlist's directory — it would never reach our authenticated proxy from a real browser. `hls_proxy.py` rewrites any absolute-path `URI="..."` attribute in the m3u8 to route through the same per-camera-viewer proxy path (`_rewrite_absolute_uris`), and resolves the rewritten request against the upstream's own scheme+host root rather than the camera's segment directory. Verified: the decrypted segment probes as valid H.264 with `ffprobe`, and real video renders in-browser for multiple cameras.
- **Streaming guidance from the guide** (worth keeping in mind for anything reading these streams directly, not just the proxy): force RTSP over TCP, drive timing from PTS rather than frame arrival time, reconnect with backoff, tolerate scene discontinuities at stream loop points, never assume a constant frame rate, and don't trust `CAP_PROP_FPS`.

**Current status:** all 30 cameras (`cam01`..`cam30`) synced via `POST /api/sync`, all report `stream_available` and `analytics_stream_available`. RTSP probe spot-checked across the full id range (`cam02`, `cam10`, `cam15`, `cam20`, `cam25`, `cam30`, plus `cam01`/`cam03`/`cam04`/`cam05`) — all reachable over real RTSP. HLS playback (including the AES-128 key fetch and decrypt) verified end-to-end in a real browser for multiple cameras. Live ANPR/analytics has not yet been enabled against this feed — that is a deliberate, separate decision (it processes real people and vehicles), pending explicit sign-off, not a technical blocker.

## 2026-10-08 check: RTSP needs the sign-in credentials

An `ffprobe` over RTSP/TCP against `cam01` to `cam30` with no credentials got `401 Unauthorized` at `DESCRIBE` on every camera. The WHEP relay log shows the same refusal for `cam01` on 2026-10-07, so the line above that calls RTSP and WHEP unauthenticated no longer holds.

The project owner confirmed that RTSP takes the same pair as the web sign-in. With `SANDBOX_ACCESS_EMAIL` and `SANDBOX_ACCESS_PASSWORD` percent-encoded as the URL's user and password, the streams open. The stored `rtsp_url` stays bare; `sandbox_rtsp_url()` in `backend/app/pipeline/catalogue.py` adds the pair when the backend hands a URL to a worker, the WHEP relay, or the probe. `POST /api/probe` returned `rtsp` for `cam01`, `cam02`, and `cam06` afterwards. Survey capture is left without it, so it stores no still from the sandbox.

Stream properties read the same day (metadata only, nothing saved):

- 29 of 30 cameras answered; `cam25` timed out after 25 seconds.
- 23 are H.264 and 6 are HEVC (`cam06`, `cam12`, `cam17`, `cam18`, `cam22`, `cam26`).
- Sizes run from 960x576 to 2560x1440, most at 1920x1080. Frame rates run from 10 to 50 a second.
- Bitrate over 8-second samples was 0.2 to 2.0 Mbps per camera.

How the gateway behaved under parallel pulls from one client, stream copy only, 8 seconds each:

| Streams at once | Opened | Time to first byte, median / worst | Note |
|---:|---:|---|---|
| 1 | 1 | 3.5 s | |
| 3 | 3 | 2.4 s / 3.5 s | |
| 6 | 6 | 2.2 s / 3.4 s | |
| 9 | 7 | 3.2 s / 12.2 s | Two failed with RTP sequence errors. |
| 12 | 5 | 2.6 s / 4.6 s | Total throughput fell from 5.5 to 0.6 Mbps; the five that opened ended early. |

In the minutes after the 12-stream step a single stream took 15 seconds to its first byte, another failed alone, and six different cameras needed a median of 12.6 seconds. The local downlink measured 168 Mbps, so the link was not the limit. The 12-stream step may itself have added to the slowdown; keep one client under about eight streams and open them a few at a time.

The web host that serves sign-in, the catalogue, and HLS was slow on its own account the same afternoon. Three anonymous requests for the 8 KB sign-in page took 5.6, 11.6, and 6.0 seconds to the first byte, while the connection and TLS handshake took under 0.05 seconds. A sign-in `POST` timed out at 40 seconds.

HLS was then timed straight from that host with the project's `sandbox_login()` and a browser `User-Agent`, bypassing our proxy. Each step fetched the playlist, the key, and the first two segments of each camera, counted the bytes, and discarded them. Sign-in took 16.5 seconds.

| Cameras at once | Playlist, median | Segment first byte, median | One 6-second segment, median | Time to a first frame, median |
|---:|---:|---:|---:|---:|
| 1 | 21.6 s | 11.6 s | 30.8 s | 52.6 s |
| 3 | 0.5 s | 2.4 s | 13.5 s | 11.3 s |
| 6 | 24.3 s | 10.7 s | 100 s | 131 s |
| 9 | 29.1 s | 16.2 s | 159 s | 194 s |

A segment has to arrive in under 6 seconds for a tile to play without stalling, and none of the four steps managed that. Across each step the host delivered between 0.1 and 0.8 Mbps in total, while one camera needs 0.3 to 1.1 Mbps. Every request returned `200`; nothing was refused.

Playlist shape, same run: one media playlist with no master (so no `BANDWIDTH`), 7,200 segments of 6 seconds with `TARGETDURATION` 8, `EXT-X-ENDLIST`, an AES-128 key, no date tag, 211 KB, served over HTTP/1.1. The host marks the playlist `Cache-Control: public, max-age=60` and each segment `public, max-age=604800`.

This run followed the RTSP steps above by a few minutes and may share their slowdown, so repeat it at a quiet hour and again on the venue network before fixing any numbers.

About forty minutes later the same host was healthy, and `backend/scripts/gateway_timing.py` gave:

| Cameras at once | Playlist, median | One 6-second segment, median | Time to a first frame, median | Delivered in total |
|---:|---:|---:|---:|---:|
| 1 | 0.6 s | 1.1 s | 2.0 s | 1.9 Mbps |
| 3 | 1.4 s | 4.0 s | 5.6 s | 2.1 Mbps |
| 6 | 4.5 s | 14.2 s | 19.5 s | 1.9 Mbps |

Sign-in took 0.2 seconds and the sign-in page 0.1 to 2.8 seconds. The total stayed near 2 Mbps whatever the camera count, which reads as a budget per client: three average cameras play, six do not. Whether it is a set limit is not known.

What follows from it:

- Done the same day: the credentials are added at use time, the proxy waits longer, streams segments, and keeps a complete playlist and its key for 60 seconds, and the player holds a 10-second buffer with three tiles by default. Every proxy reply is `Cache-Control: no-store`.
- A worker still reports no sighting on this feed, because the playlists carry no `EXT-X-PROGRAM-DATE-TIME` tag to anchor time on.
- The relay's ffmpeg now logs at `fatal`, because below that it writes its input URL, credentials included, to `worker_logs/webrtc-relay-<id>.log` when an open fails.

Details and the other measurements are in [handoffs/camera-scale-50.md](handoffs/camera-scale-50.md).

## 2026-10-10 check: RTSP refuses the sign-in pair

Between about 17:30 and 18:00 every RTSP `DESCRIBE` answered `401 Unauthorized`, with and without the pair from `backend/.env` that opened 29 of 30 cameras on 2026-10-08. Tried: `ffprobe` on three cameras, the relay through `ensure_relay_running`, a hand-written `DESCRIBE` with Basic auth (the only scheme the server offers), and `backend/scripts/gateway_timing.py rtsp 1` three times. `backend/.env` was last changed on 2026-10-07 and the web host was healthy (sign-in page in 0.08 to 1.4 seconds), so the change is on the gateway side. The web sign-in was not tested, because it would have taken the running backend's HLS session.

Later the same day the project owner found the likely cause on the sandbox portal, which showed: "watch time limit reached, please wait for your cooldown, then watch again". The gateway appears to meter watch time per account and refuse streams during a cooldown, so the `401` is probably that quota and not a changed password. The portal does not state the limit or the length of the cooldown. Two things follow:

- Watch time is a budget. Every open tile, every worker, and every timing run with `gateway_timing.py` spends it, so do not leave the wall or workers running before the presentation slot.
- A `401` on RTSP no longer means the credentials are wrong. Check the portal for the cooldown message first.

At 18:07 the same pair opened `cam01` again (one metadata probe), which fits a cooldown that had run out.

While a cooldown lasts, ANPR workers and the WHEP relay cannot open a sandbox camera and live video stays on HLS. Rerun `gateway_timing.py rtsp 1` after the cooldown; if it still answers `401`, ask the organisers for the current RTSP credentials.

MediaMTX 1.21.2 was installed the same day (`brew install mediamtx`). With a synthetic source and no gateway, the config from `_mediamtx_config()` loaded unchanged, a path was ready in 0.2 seconds, two readers attached at once, and a desktop Chromium played WebRTC from MediaMTX's own page for 80 seconds (2,011 frames at 1280x720) without the drop seen in the earlier headless run. That did not go through our WHEP proxy or `useWebRtcPlayer`.

### 2026-10-10 evening: both paths timed again

Run by the project owner with `backend/scripts/gateway_timing.py`, wall closed, after the cooldown had ended.

| Path | Cameras at once | Result |
|---|---:|---|
| HLS | 1 | A 6-second segment in 3.6 s, first frame in 6.6 s, 0.58 Mbps delivered. Plays. |
| HLS | 3 | A segment in 15.6 s, first frame in 19.9 s, 0.80 Mbps delivered. Stalls. |
| HLS | 6 | A segment in 87 s (worst 149.5 s), first frame in 108 s, 0.40 Mbps delivered. Stalls. |
| RTSP | 1 | First byte 3.5 s, 0.3 Mbps, faster than real time. |
| RTSP | 3 | First byte 3.2 s, 2.4 Mbps in total, faster than real time. |
| RTSP | 6 | Five of six delivered, first byte 5.0 s, 9.8 Mbps in total. The script stopped here. |

HLS gave less than on 2026-10-08 (0.4 to 0.8 Mbps in total against about 2), enough for one tile. RTSP carried three streams cleanly and lost one of six. For live video RTSP is the better path, with four streams as a sensible ceiling for one client.

## 2026-10-11 observation: the gateway replays June 2026 footage

A `cam02` frame read from the gateway at 12:36 IST on 2026-10-11 carried a burned-in clock of 14-06-2026 05:01:34, and the clock advanced in real time. Our 2026-09-01 recording of `cam02` shows 13-06-2026 20:59:57 to 21:02:56. So the sandbox gateway replays June 2026 footage, and our pipeline treats it as a live feed. No image is committed.
