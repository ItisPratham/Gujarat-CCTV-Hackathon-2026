# Sandbox Access Runbook

Status: local access observations recorded 2026-08-28

This is a redacted development runbook for the current sandbox. It records what a team member observed from a local network; it is not an official protocol specification or proof of portal entitlement. The official resource guide remains authoritative. See [source-register.md](source-register.md).

## Security boundary

The public HTTPS catalogue and dashboard base URLs below are approved for this runbook. Obtain per-camera endpoint values only through the approved team channel or participant portal. Never commit RTSP, WebRTC, HLS, token-bearing URLs, copied catalogue responses, or downloaded footage.

Set local values without Markdown brackets or link syntax:

```bash
export SENTINEL_CATALOGUE_URL='https://provided-outside-git/api/ingest'
export SENTINEL_BROWSER_BASE_URL='https://provided-outside-git'
```

Current public values:

```bash
export SENTINEL_CATALOGUE_URL='https://live.corp8.cloud/api/ingest'
export SENTINEL_BROWSER_BASE_URL='https://live.corp8.cloud'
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

## Confirmed limitations

| Path | Result from the 2026-08-28 local check | Implication |
|---|---|---|
| RTSP endpoint from the catalogue | TCP connection timed out before RTSP negotiation or authentication. | Cannot yet use RTSP/TCP for inference from that network. |
| `webrtc_url` from the catalogue | HTTP connection timed out before SDP/WebRTC negotiation. | Cannot yet use low-latency WebRTC preview from that network. |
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
