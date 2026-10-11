# API and Event Contracts

Status: Current unversioned surface documented; target `/api/v1` contract remains draft

This document records the implemented unversioned surface and the provider-neutral target contract. The stack is fixed by ADR 0002, but the target versioned contract has not been implemented or frozen.

## Implemented Model 1 API (current)

The unversioned implementation below includes Model 1 registry/onboarding/reporting plus a partial Model 2 observation, watchlist, alert, analytics, and journey slice. It is not the same as the target `/api/v1` contract later in this file, and neither surface is complete against the requirement ledger.

```
GET  /api/cameras                 list + filter (q, department, camera_type, anpr_viable, is_live)
GET  /api/cameras/export          filtered, department-scoped CSV/JSON registry download (?format=csv|json)
POST /api/cameras                 manual onboarding -- register a camera not in the sandbox catalogue
GET  /api/cameras/:id             single camera
GET  /api/cameras/:id/health-history bounded, department-scoped probe observation history (?limit=1..500)
PUT  /api/cameras/:id             operator field updates
POST /api/cameras/bulk            validated CSV create/update import
POST /api/sync                    re-run catalogue sync (Stage 1); 502 if the catalogue is unreachable, errors, rejects the sandbox sign-in (the detail names SANDBOX_ACCESS_EMAIL / SANDBOX_ACCESS_PASSWORD), or answers with anything but the expected JSON
POST /api/catalogue-sources       register a named, credentialed camera source -- see note below
GET  /api/catalogue-sources       list registered sources (super admin, no secrets)
GET  /api/catalogue-sources/:id   single source (super admin, no secrets)
PUT  /api/catalogue-sources/:id   partial update; omitted auth_secret leaves it unchanged
DELETE /api/catalogue-sources/:id 409 if any camera still references it -- deactivate instead
POST /api/catalogue-sources/:id/sync  read-only per-source sync, see note below; same 502 rule as /api/sync
POST /api/probe                   re-run stream probe (Stage 2; all, one via ?camera_id=, or only cameras lacking properties via ?missing=true, optionally &limit=N)
POST /api/geocode                 re-run geocoding (Stage 4; all or one via ?camera_id=, ?force=)
GET  /api/geocode/search          authenticated free-text place search used by the registry map picker (?q=)
POST /api/survey/capture          re-run frame capture (Stage 3; all or one via ?camera_id=)
GET  /api/survey/:id/frame        fetch the captured survey still for a camera
GET  /api/gap-analysis            report data as JSON (scope, capability, coverage, ageing, health) -- see note below
GET  /api/gap-analysis/export     HTML/PDF (?format=html|pdf)

POST /api/sightings                observation ingestion from the analytics worker; matches watchlist, creates a deduped Alert; 201, or 200 for a repeat of a stored client_ref -- see note below
GET  /api/sightings                search (?plate=, ?camera_id=, ?since=, ?until=)
GET  /api/sightings/:id/evidence   evidence crop for one sighting, JPEG; 404 if there is none, it has expired, or the stored path is outside the evidence folder
GET  /api/cameras/:id/sightings/export  one camera's sightings (?format=json|csv|html|pdf)
GET  /api/watchlist                list (?active=, ?plate=)
POST /api/watchlist                create one entry
PUT  /api/watchlist/:id            update
DELETE /api/watchlist/:id          delete
POST /api/watchlist/bulk           CSV import (always inserts; no update-by-key like cameras/bulk)
GET  /api/alerts                   list (?status=, ?camera_id=)
POST /api/alerts/suspicious        worker-token-only suspicious-person alert; no identity, watchlist, or journey link; event_time is required (422 without it)
POST /api/alerts/:id/acknowledge
POST /api/alerts/:id/resolve
POST /api/analytics/start          launch a worker subprocess for ?camera_id=, ?mode=vehicle|vehicle_finetuned|person|suspicious (default vehicle); workers prefer RTSP/TCP, read the camera's local relay path when MediaMTX is running (see the WebRTC relay below), use HLS as a bounded fallback/time anchor when available (never the sandbox's session-gated HLS host), and are also launched by the supervisor after an operator enables cameras.analytics_enabled (mode vehicle) or cameras.analytics_finetuned_enabled (mode vehicle_finetuned) in the current backend session; ?model= must name one of the server's own weights files and a stored stream URL must be http, https, rtsp or rtsps, otherwise 422 -- see note below
POST /api/analytics/stop           stop it (?camera_id=, ?mode=)
GET  /api/analytics/status         list running workers, all cameras/modes (or /status/:camera_id for one camera's modes); a running worker's row has `feed`: `relay` (it reads the camera's local relay path) or `direct` (its own connection to the source)
POST /api/analytics/counts         aggregate for one window of stream time from a non-ANPR worker (person mode); never writes to sightings
GET  /api/analytics/counts         list posted aggregates (?camera_id=)
GET  /api/vehicles/:plate/journey  ordered, camera-joined movement history for one plate (empty journey if never seen, not a 404)
GET  /api/logs/backend            SSE tail of the backend's own log (super admin only; URLs redacted)
GET  /api/logs/workers            SSE tail of the inference worker logs (super admin only; URLs redacted)

POST /api/investigate/recordings                        upload (multipart, operator clearance); normalises + hashes; dedups by content
GET  /api/investigate/recordings                         department-scoped list (?status=)
GET  /api/investigate/recordings/:id                     detail
DELETE /api/investigate/recordings/:id                   department admin / super admin; cascades runs/tracks, removes files
GET  /api/investigate/recordings/:id/media               Range-capable (206) playable file
POST /api/investigate/recordings/:id/runs                enqueue an ingest run ({"kind": "vehicle"|"person"}; an optional "model" must name one of the server's own weights files, otherwise 422)
GET  /api/investigate/recordings/:id/runs                list runs for a recording, newest first (lets a reloaded page recover in-progress state)
GET  /api/investigate/runs/:id                           status + progress (queue_position while queued)
POST /api/investigate/runs/:id/cancel
GET  /api/investigate/runs/:id/tracks                    never includes boxes/embedding (deferred columns)
GET  /api/investigate/runs/:id/tracks/:track_ref/boxes   fixed 10Hz timeline, normalised 0..1000
GET  /api/investigate/runs/:id/tracks/:track_ref/thumb   best-confidence crop, JPEG
POST /api/investigate/runs/:id/tracks/:track_ref/link    operator confirms track -> subject
POST /api/investigate/subjects                           create a person/vehicle of interest
POST /api/investigate/search/plate                       exact + pg_trgm fuzzy, department-scoped
POST /api/investigate/search/person                      multipart photo in; person tracks ranked by appearance similarity, department-scoped

POST /api/investigate/runs/:id/chunk                     worker-token only, seq-idempotent finalised-track batch
POST /api/investigate/runs/:id/heartbeat                 worker-token only, keeps a quiet run from looking stalled
POST /api/investigate/runs/:id/complete                  worker-token only, chunk-count reconciliation

GET  /api/analytics/telemetry/:camera_id   what the detector is seeing now (?mode=vehicle|person)
GET  /api/analytics/snapshot/:camera_id    latest annotated frame, boxes drawn (?mode=)
GET  /api/analytics/stream/:camera_id      continuous MJPEG detector view from worker snapshots (?mode=)
GET  /api/hls/:camera_id/:viewer/:filename same-origin HLS relay for browser playback -- see note below
POST /api/webrtc/:camera_id/whep           WHEP offer (?retry=1, ?focus=1) -- negotiates the local low-latency relay, see note below
DELETE /api/webrtc/:camera_id/whep/:session_id  WHEP session teardown

POST /api/auth/login                       create an HttpOnly browser session
POST /api/auth/logout                      revoke the current session
GET  /api/auth/me                          current identity, role, and department grants
GET  /api/auth/registration-options        public active-department list for registration
POST /api/registration-requests            public employee/department-admin access request
GET  /api/departments                      active departments visible to the current user
POST /api/admin/departments                create department (super admin)
GET  /api/admin/registration-requests      list requests within the current admin's authority
POST /api/admin/registration-requests/:id/approve
POST /api/admin/registration-requests/:id/reject
GET  /api/admin/users                      users within the current admin's authority
PUT  /api/admin/users/:id/status           enable/disable account
PUT  /api/admin/users/:id/grants/:department
DELETE /api/admin/users/:id/grants/:department
GET  /api/admin/audit-events               role-scoped, offset-paginated access/change audit (?limit=1..1000, ?offset>=0)
GET  /api/admin/audit-events/export        super-admin-only canonical NDJSON audit archive with SHA-256 response header
POST /api/admin/audit-events/archive       super-admin-only delivery of canonical NDJSON + detached SHA-256 to configured external retention mount

GET  /api/copilot/status                   whether the assistant is configured on this server
POST /api/copilot/chat                     conversational turn; streams Server-Sent Events
```

The surface is authenticated and department-scoped according to ADR 0003, but still diverges from the target contract's resource names, error shape, pagination, and `/api/v1` base path. Login, registration submission/options, and static login assets are public. Health, OpenAPI/Swagger, application data, media relays, and administration require authentication. A live OpenAPI document is served at `/docs` and `/openapi.json` after login. Successful authenticated metadata `GET` calls and authentication/authorisation denials append an audit event using the route template only; query values and raw path parameters are never recorded. HLS/media and high-frequency telemetry *successful reads* are excluded from per-request read audit to avoid unbounded audit volume; their denials are retained. Database migration `202608311800` rejects application-role updates and deletes of `audit_events` (except the existing account-deletion foreign-key actor-reference cleanup), and migration `202610102000` adds a statement trigger that rejects `TRUNCATE` on that table; a database superuser can still bypass database controls. External archive delivery is implemented, but immutable retention exists only when `AUDIT_ARCHIVE_DIR` is an approved WORM/object-lock mount or service.

### Copilot (conversational assistant)

`POST /api/copilot/chat` takes `{"message": str, "transcript": [{"role": "user"|"assistant", "content": str}]}` and returns `text/event-stream`. The backend holds **no conversation state**: the transcript is replayed by the browser on each request (capped at 40 turns, 4000 characters per message), so a conversation ends with the page load. A `system` role is not accepted in `transcript` and is rejected with 422, so a client cannot inject instructions ahead of the server's own system prompt.

Each SSE frame is one JSON object: `{"type":"token","text":...}`, `{"type":"tool_start","tool":...,"arguments":{...}}`, `{"type":"tool_result","tool":...,"render":...,"result":{...}}`, `{"type":"error","message":...}`, `{"type":"done"}`. `render` is a hint (`summary`, `worker_list`, `camera_picker`, `navigate`) telling the client which component to draw; `navigate` carries an in-app path the client maps onto its own routes.

The assistant calls the same service layer as the routes above, under the caller's own `AuthContext`, so ADR 0003 scoping and clearance apply unchanged and no tool accepts a department or user parameter from the model. It can read cameras, sightings, journeys, workers, watchlist and alerts, and can start/stop analytics, add a watchlist entry, and acknowledge/resolve alerts — each subject to the same permission as the equivalent route. It cannot delete anything or administer cameras or users; those operations are absent from its tool registry rather than merely refused. Every invocation appends a `copilot.tool_invoked` audit event. Rate limit: 20 requests per minute per user; at most 8 tool iterations per turn. `GET /api/copilot/status` returns `{"available": bool, "model": str|null, "tool_count": int}`; when `OPENROUTER_API_KEY` is unset, `available` is `false` and `POST /api/copilot/chat` returns 503. Only the `client/` console has a panel for it. See [ADR 0004](decisions/0004-copilot-in-process-agent.md) (proposed).

`CameraOut` does not return RTSP/HLS/WebRTC values. It exposes `stream_available` for browser-safe HLS preview, `analytics_stream_available` for a worker-safe RTSP-or-HLS capability, and `webrtc_preview_available` when the backend can relay either source to authenticated WHEP. An authorised browser requests media through `/api/hls/...` or `/api/webrtc/...`; both routes recheck its department grant before resolving a private source endpoint. Camera creation may accept endpoint values from a super admin, but response serialization never echoes them. RTSP-only analytics can publish detector telemetry, but needs an authoritative source-time mapping before it can create timestamped sightings; the worker never substitutes frame-arrival time.

### Current access matrix

| Capability | Viewer grant | Operator grant | Department admin | Super admin | Worker token |
|---|---:|---:|---:|---:|---:|
| Read/export camera; read live/sighting/alert/analytics/journey/report data in granted department | Yes | Yes | Home department | All | No |
| Start/stop per-camera analytics; acknowledge/resolve alerts | No | Granted department | Home department | All | No |
| Edit camera metadata | No | No | Home department | All | No |
| Approve department users and set home clearance | No | No | Home department | All | No |
| Create departments, approve department admins, manage cross-department grants | No | No | No | Yes | No |
| Manage global watchlist and catalogue-wide operations | No | No | No | Yes | No |
| Post sightings/person-count aggregates | No | No | No | No | Yes |
| Read the console's live backend and worker log streams | No | No | No | Yes | No |

The registration password hash is transferred to the approved user and removed from the reviewed request. Disabled accounts have all sessions revoked. Department grants are evaluated on every request, so a grant or clearance change applies without requiring a new login.

`GET /api/admin/audit-events` returns an object, not a bare event list:
`{"total": <visible-count>, "limit": <page-size>, "offset": <page-start>,
"events": [...]}`. `total` is calculated after the caller's role/department
scope is applied, so it does not disclose the number of hidden events.

`GET /api/admin/audit-events/export` is intentionally super-admin-only: it
returns the complete cross-department history as canonical oldest-first NDJSON,
with `X-Sentinel-Audit-Event-Count` and `X-Sentinel-Audit-SHA256` headers. It
sets `Cache-Control: no-store` and emits an `audit.exported` event *after* the
snapshot is materialised, so its digest/count describe the exact downloaded
archive. The operator must store the archive and digest in an approved external
immutable destination; download alone is not immutable retention.

`POST /api/admin/audit-events/archive` is also super-admin-only. It materialises
the same canonical oldest-first snapshot and its detached `<archive>.sha256`
file in `AUDIT_ARCHIVE_DIR`, using exclusive file creation so this process never
overwrites an existing archive. It returns only archive name, count, and digest,
then appends `audit.archive_delivered`. The directory must be outside the
repository and must be a platform-administered WORM/object-lock retention mount;
an ordinary writable folder, including a local test folder, is delivery testing
only and does not meet immutable-retention acceptance.

**Manual onboarding (`POST /api/cameras`).** camera_id and camera_number are assigned server-side, never supplied by the caller: camera_id is `manual-<n>`, guaranteed disjoint from any catalogue-sourced id so a later `POST /api/sync` can never collide with or silently overwrite a manually-registered row (Stage 1's disappeared-camera check also explicitly excludes `manual-*` ids for the same reason). `rtsp_url`/`hls_url`/`webrtc_url` are nullable on this table specifically to allow metadata-only registration -- a camera can be onboarded before its stream is wired up, and Stage 2/3 already skip cameras with no URL safely. Since 2026-10-11 an `rtsp_url` or `hls_url` that is given must start with `http://`, `https://`, `rtsp://` or `rtsps://`; anything else gets `422`. Blank and null are still accepted. `webrtc_url` is stored as given and is not checked.

**Registry field bounds and install date.** `POST /api/cameras` and `PUT /api/cameras/:id` answer `422` for a `latitude` outside -90..90, a `longitude` outside -180..180, or a `retention_days` below zero. `installed_on` is an optional install date, `YYYY-MM-DD` or null, on both requests and in `CameraOut` (migration `202610102000`). A date more than one day ahead of today in UTC gets `422`; the one day of slack is for an operator whose local date is ahead of UTC. The API enforces these bounds and the table has no CHECK constraint for them. Offline check: `backend/scripts/gap_analysis_validation_test.py`.

**Bulk onboarding (`POST /api/cameras/bulk`).** The upload must be UTF-8 CSV and
include a `camera_id` column. A known, nonblank `camera_id` updates the allowed
operator metadata fields. A blank `camera_id` creates a metadata-first camera
with a server-assigned `manual-<n>` id; such rows must include `name` and
`location_text`. A supplied unknown ID is rejected rather than becoming a new
catalogue-looking ID: leave it blank to create a manual record. Rows are
validated independently, so a partial import commits valid rows and returns
`total_rows`, `created`, `updated`, `failed`, and a per-row result. The current
endpoint is super-admin-only and records a `camera.bulk_updated` audit event
with those totals and the `created_ids` and `updated_ids` of the cameras it
touched. Each item in `results` has `row`, `camera_id`, `status` (`created`,
`updated` or `error`) and `errors`. `row` is the line of the uploaded CSV the
record is on, with the header as line 1; a record with a quoted line break
reports the line it ends on. `installed_on` is an accepted column. A row that
breaks a field bound fails with `<field>: <message>`, for example
`latitude: Input should be less than or equal to 90`.

**Registry search and export.** `GET /api/cameras` accepts case-insensitive
`q` matching camera ID, name, location text, or department, in addition to
`department`, `camera_type`, `anpr_viable`, and `is_live`. `GET
/api/cameras/export` accepts the same filters and returns only matching cameras
already visible to the caller under ADR 0003; it never exports RTSP/HLS/WebRTC
source endpoints. The export records a `camera_registry.exported` audit event
with the filter values, row count, and `format`. CSV is the default; set
`format=json` for a downloadable JSON array using the same public field
allowlist. The request itself also receives the central metadata-read audit event.
Both formats carry `installed_on` after `metadata_confidence`, as `YYYY-MM-DD`
or empty/null.

**Catalogue sync audit (`POST /api/sync`).** Every call appends a
`catalogue.synced` audit event with `target_type` `camera_registry`. On success
`details` is the sync result (`fetched`, `inserted`, `updated`, `disappeared`,
`properties_missing`). On a `502` the event has `result` `failure` and
`details` `{"error": "<exception class>"}`; the exception message is left out
because it can carry the upstream URL. `backend/scripts/smoke_test.py` asserts
the event for whichever outcome the sync had.

**Stream properties and where they come from.** `codec`, `width`, `height`, `fps` and `bitrate_kbps` are read from the catalogue entry when it carries them. `POST /api/sync` and the per-source sync store what the entry gives and leave the rest alone, so a sync never erases a stored value. Neither sync opens a stream. Both report `properties_missing`: how many cameras in that catalogue still have no codec, width, height or frame rate. The current sandbox catalogue carries only `id` and `name`, so there every camera's properties are derived: `POST /api/probe?missing=true` runs ffprobe only on the cameras that have a stream and lack properties. `limit=N` bounds one call, least recently probed first; each probe opens a stream for a few seconds. `CameraOut.properties_source` says which it was: `"catalogue"` when the entry carried at least one property (a probe then fills only the ones it left out, and a catalogue value is never overwritten by a measured one), `"probe"` when all were measured, `null` when none is known yet (migration `202610101900`). A probe that cannot connect records the failure and leaves stored properties as they were. Stream URLs for the sandbox are the catalogue's camera id placed in the path templates from the integrator's guide (`parse_gov_feed_catalogue` in `backend/app/pipeline/catalogue.py`); no camera id is written in code. Offline check: `backend/scripts/camera_properties_test.py`.

**Probe health history.** Each completed `POST /api/probe` writes an
append-only `camera_health_observations` row for every probed camera. It records
the UTC observation time, `healthy` or `offline` result, actual transport,
catalogue `is_live` value, and a redacted operator-readable failure reason when
the probe could not connect. The latest failure is also exposed as
`CameraOut.health_reason`; a later successful probe clears it while retaining
the history. `GET /api/cameras/{camera_id}/health-history` is viewer-scoped by
department and returns newest observations first.

**Maintenance work orders.** `GET /api/cameras/{camera_id}/maintenance-work-orders`
is viewer-scoped by department and returns current work-order state together
with its oldest-first, application-append-only lifecycle events. A super admin or the
camera's home-department admin may open one with `POST` and progress it with
`PATCH /api/cameras/{camera_id}/maintenance-work-orders/{work_order_id}`.
Valid states are `open`, `in_progress`, `resolved`, and `cancelled`; resolved
and cancelled records are immutable. Creation and each accepted update append
`camera_maintenance.created` or `camera_maintenance.updated` audit events.

**Gap-analysis report (`GET /api/gap-analysis`, `/api/gap-analysis/export`).**
The JSON has `generated_at`, `total_cameras`, `scope`, `capability_gaps`,
`coverage`, `ageing` and `health_gaps`. `scope` is `{all_departments,
departments, note}`: a super admin gets `all_departments: true` and
`departments: null`; anyone else gets the sorted list of departments whose
cameras were counted, and a `note` saying the report is limited to them. A
district listed as uncovered for a scoped viewer has no camera in those
departments; the report does not show them whether another department has
cameras there. `ageing` is `{threshold_years, ageing_cameras,
age_unknown_cameras}` with `threshold_years` fixed at 7. A camera whose
`installed_on` is seven or more years back is in `ageing_cameras`, oldest
first; a camera with no install date is in `age_unknown_cameras` and its age is
never guessed from its health. Each item carries `camera_id`, `camera_number`,
`name`, `location_text`, `department`, `installed_on` and `age_years`.
`health_gaps` (offline, stale, low resolution or bitrate) is unchanged.
Coverage assigns each geocoded camera to its nearest district centroid; it does
not test district boundaries. The HTML and PDF export carry a "Scope:" line and
four sections: capability gaps, coverage gaps, ageing infrastructure (with an
"Age unknown" list) and health gaps.

**Named catalogue sources (`/api/catalogue-sources`).** The original single-source sync above (`POST /api/sync`, against `settings.sandbox_catalogue_url`) is untouched -- it's the one thing GOV-ING-001 actually requires, so nothing here risks it. This is a separate, additive path for onboarding an arbitrary *second* named catalogue (e.g. a department's own feed) without touching that env-configured source. Registering a source and triggering its sync are both super-admin-only; `auth_secret` is accepted on create/update but never returned by any response, and the request is SSRF-hardened -- the hostname is resolved and a loopback/private/link-local address is rejected unless the source's own `allow_private_host` opts in (needed for local/test catalogues). Each source declares an `adapter` validated against a small registry (`app/pipeline/catalogue_sources.py`). Two exist: `sentinel_default`, whose entries carry their own RTSP, WebRTC and HLS URLs, and since 2026-10-10 `gov_feed` (migration `202610102100`), a bare JSON list of `{id, name}` entries with optional `codec`, `width`, `height`, `fps`, `bitrate_kbps`, `live` and `location` and no media URLs. For `gov_feed` the HLS URL is built as `{browser_base_url}/{id}/index.m3u8`, and `rtsp_url` and `webrtc_url` stay empty because a named source has no stream-host column, so its cameras are HLS-only. `POST` and `PUT /api/catalogue-sources` answer `422` for an unknown adapter and for `gov_feed` without an http(s) `browser_base_url`. Both adapters read catalogue JSON; neither is a vendor VMS connector, and stream transport is still RTSP and HLS only. Cameras synced from a source are namespaced `src{source.id}-{raw_id}` (two different customer catalogues could easily reuse the same small integers) and carry `source_id` for provenance (`NULL` means the original sync or manual onboarding, unchanged); the disappeared-camera check is scoped per source so one source's absence list can never mention another's. A source with cameras still attached can't be deleted (`409`, matching the "registry is durable" philosophy Stage 1 already follows) -- deactivate it instead. `POST /api/catalogue-sources/:id/sync` appends a `catalogue_source.synced` audit event with `target_type` `catalogue_source` and the source name as `target_id`: on success `details` is the sync result, and on a `502` the event has `result` `failure` and `details` `{"error": "<exception class>"}`. `backend/scripts/catalogue_two_sources_test.py` registers one source per adapter against a local stub serving the synthetic fixtures `backend/fixtures/catalogue_sentinel_default.json` and `catalogue_gov_feed.json`, syncs both, and checks that all four cameras come back from `GET /api/cameras` under two `source_id`s; it also checks the `422` and the failure audit event. It needs a running backend, contacts nothing outside the machine and opens no stream. Known defect: `PUT /api/catalogue-sources/:id` with an invalid `base_url` answers `500`, because the update route does not catch `InvalidSourceUrl` the way the create route does. The downgrade of migration `202610102100` fails on purpose while a `gov_feed` source exists.

**Model 2 vertical slice (`sightings`/`watchlist`/`alerts`/`analytics`).** See `docs/model2-build-spec.md` for the full design: why `seen_at` is anchored to the HLS playlist's `EXT-X-PROGRAM-DATE-TIME` rather than wall-clock-at-processing, the `epoch_id` discontinuity counter, why a sighting is only reported once a track's plate is `confirmed` (not per accepted OCR read), and the alert dedup window. `POST /api/sightings` is meant to be called by `multi-object-tracking/observation_worker.py`, not by browser clients.

**Alert key and repeated sightings (`POST /api/sightings`).** Since 2026-10-11 the open-alert dedup key is `{plate}:{watchlist_entry_id}:{camera_id}`, with the normalised plate. It had no camera part before, so an open alert at one department's camera hid the same vehicle at another department's camera for the 15-minute window. Now each camera raises its own alert, and a repeat at the same camera inside the window raises none. The suspicious-alert key is unchanged. The request also takes an optional `client_ref` of 1 to 64 characters; the vehicle worker sends a new UUID with each sighting it builds. The first POST answers `201`. A later POST with a `client_ref` that is already stored answers `200` with the same `{sighting_id, matched, alert_id}` and creates neither a sighting nor an alert, even if the first alert has since been resolved. Without `client_ref` every POST creates a sighting, as before. The value is kept in `sightings.client_ref` under the unique index `uq_sightings_client_ref` (migration `202610111000`) and `SightingOut` does not return it. `backend/scripts/matching_policy_test.py` covers the per-camera key and the repeat. What the worker does when a POST fails, and what is still lost, is in [multi-object-tracking/README.md](../multi-object-tracking/README.md).

**Where a worker's times come from (`time_source`).** `seen_at` on `POST /api/sightings`, `window_start` and `window_end` on `POST /api/analytics/counts`, and `event_time` on `POST /api/alerts/suspicious` are always a frame's PTS mapped to UTC by the worker. The three payloads carry an optional `time_source` that says what the mapping is anchored to. `program_date_time` means the feed's own `EXT-X-PROGRAM-DATE-TIME` tag. `epoch_wall_clock` means the feed gave no absolute time, so the worker read its own UTC clock once for the first frame of the stream epoch and took every later time in that epoch from PTS deltas ([ADR 0005](decisions/0005-epoch-wall-clock-time-anchor.md)). The backend accepts the field and does not store it: `sightings`, `analytics_counts` and `alerts` have no column for it, and none was added. It is in the worker's telemetry (`GET /api/analytics/telemetry/:camera_id`, next to `time_anchored`) and in the worker log. A count window is cut on stream time: it closes once its frames span the window length in PTS, or when the stream epoch changes.

**Stored file paths (`evidence_path`, `thumb_path`).** Workers report these relative to `EVIDENCE_DIR` and `RECORDINGS_DIR` (`<camera_id>/track-<id>-<ms>.jpg`, `<sha256>/thumbs/track-<n>.jpg`). `POST /api/sightings` and `POST /api/investigate/runs/:id/chunk` answer `422` for an absolute path or one with a `..` segment. The two endpoints that serve these files resolve the stored path and answer `404` unless it is a file inside that folder (`file_inside` in `backend/app/security.py`), so a row written before the ingest check existed cannot be used to read another file. `journey_export_test.py` and `investigate_smoke_test.py` cover both.

`plate_confidence` on `POST /api/investigate/runs/:id/chunk` is the mean OCR confidence of the reads behind the reported plate (`plate_confirmed` if set, otherwise `plate_tentative`). It must be between 0 and 1, or null; anything else gets `422`, because the column is `NUMERIC(5,4)`. The ingest worker sends null when it has no such figure and never sends the vote score from `consensus()` (`multi-object-tracking/worker_payload_test.py`).

**Log streams (`GET /api/logs/backend`, `GET /api/logs/workers`).** These two Server-Sent Events streams feed the console's Logs panel: a short backlog on connect, then new lines as they are written. Only a super admin can open them. Any other signed-in account gets `403`, recorded in the audit trail as `api.access_denied`, and both consoles show the panel to super admins only. The lines are not split by department. They carry camera ids and worker output from every department and can carry plate reads, so the streams are restricted, not filtered. Before a line is buffered or sent, `redact_urls` in `backend/app/log_stream.py` replaces every URL in it with `<scheme>://<redacted>`. The backend also keeps `httpx` and `httpcore` at WARNING, so no upstream request URL is logged in the first place. The backend stream holds the `sentinel.*` loggers and any library that logs through the root logger; it does not hold uvicorn's access or server lines. Two limits: redaction only recognises `scheme://...`, so a bare `host:port` is not masked, and access is checked when a stream opens, not again while it stays open. Worker log files on disk and the backend's own terminal output are not redacted. `backend/scripts/logs_access_test.py` checks the 403, the audit decision and the redaction offline.

**Suspicious-activity alerts (`POST /api/alerts/suspicious`).** The separate
`suspicious` worker mode may post a purpose-trained classifier's confirmed
potentially-dangerous-person signal using only the worker token. The backend
creates an `alert_type: "suspicious"` alert, deduplicated per camera/track for
15 minutes. `event_time` is required and the backend never stamps an alert
with its own clock: a request without it gets `422`
(`backend/tests/test_worker_event_time.py`). Because this signal does not identify a person, it deliberately
does not create a sighting, watchlist match, or journey stop. It is a bonus
operator-assistance feature, not evidence of face recognition or an identity
claim; false-positive/accuracy evidence remains required before demo use.

**HLS proxy (`GET /api/hls/:camera_id/:viewer/:filename`).** Relays a camera's m3u8 playlists and segments through the backend for browser playback (`frontend-v3` Live view). Exists because the sandbox gateway's edge sends a duplicated `Access-Control-Allow-Origin` header that every CORS-enforcing browser rejects outright -- confirmed with `curl -v` against the raw stream URL, not a proxy artifact. Routing through this same-origin endpoint means the browser never evaluates that header.

`:viewer` is an opaque per-player token, in the path rather than the query so HLS's relative child-playlist and segment URLs inherit it automatically. It scopes which absolute-path URIs that player may request. All players share one upstream session: as seen on 2026-10-07 the gateway allows one session per IP and answers `403` "one session per IP" to media requests on any other, so a sign-in per player made the tiles evict each other. If the gateway refuses the shared session (`401`/`403`, or an empty playlist), the proxy drops it and signs in again on the next request, at most once every 10s. The gateway also answers `403` "browser required" to a non-browser `User-Agent`, so each upstream request carries the requesting player's own. The upstream session is closed once no player has asked for anything for 150s (GOV-ING-012). Segments are passed through as they arrive and are never held: a player that goes away ends the gateway download. A complete playlist (`#EXT-X-ENDLIST`) and a 16-byte key are kept in memory for 60s, the reuse time the gateway's own `Cache-Control` gives a playlist, so a tile that remounts does not fetch them again; a live playlist is never kept. Every reply carries `Cache-Control: no-store`. The proxy allows the gateway 45s per phase and returns its pooled database connection before waiting on it. An empty upstream playlist -- how this gateway signals an expired session -- is returned as `503` rather than passed through as a structurally-valid-but-empty playlist, so the client can tell "reconnect" apart from "fetched fine". A sandbox sign-in that fails or is rejected when the proxy opens an upstream client is returned as `502` ("Upstream sign-in failed: ..."); that client is closed and not cached, so the failure is not reported as an expired session (`backend/scripts/sandbox_login_test.py`). The camera's `hls_url` is read on every request, from the camera row the authorisation check loads, and is not remembered between requests: government mode and demo mode rewrite it while the backend runs, and until 2026-10-11 a camera that had been played before a switch kept streaming from its old address, which is a dead port after switching back. Kept playlists and keys are stored per upstream URL, so a changed address is never answered from the old one. `:filename` is caller-controlled, so it is confined to the authorised camera's own stream: a path that leaves the camera's directory, names another host, or asks for an absolute-path URI the proxy did not itself write into a playlist for that viewer gets `404` and is never fetched upstream (`backend/scripts/hls_proxy_path_test.py`). See `backend/app/routers/hls_proxy.py` and `docs/model2-ui-build-spec.md`.

**WebRTC/WHEP relay (`POST /api/webrtc/:camera_id/whep`, `DELETE .../whep/:session_id`).** A local-only low-latency alternative to the HLS proxy above, tried first by the focused player (`FocusedPlayer.jsx`) and by each playing wall tile (`CameraTile.jsx`) in both consoles, and falling back to HLS on any failure. The browser never receives raw RTSP. An ffmpeg subprocess prefers the camera's RTSP endpoint with `-rtsp_transport tcp`, or uses HLS when RTSP is absent, and republishes it into locally-run MediaMTX; MediaMTX then serves real WHEP/WebRTC (`backend/app/pipeline/webrtc_relay.py`). Only the WHEP *signaling* (a plain-HTTP SDP offer/answer) is proxied and RBAC-gated here the same way HLS segments are; the negotiated media (RTP/ICE/DTLS) flows directly between the browser and MediaMTX afterward, which is why everything MediaMTX exposes is bound to `127.0.0.1` -- sufficient for this project's same-machine dev/demo topology, not for a separately-hosted one. RTSP-only cameras are available in the focused player but cannot fall back to HLS when negotiation fails. A camera whose source URL (RTSP when registered, otherwise HLS) has a scheme other than http, https, rtsp or rtsps gets `422` from the offer and no relay is started for it. `client/` uses this route since 2026-10-11, except for a strip tile it plays only while the pointer rests on it, which stays on HLS. See `docs/webrtc-relay-testing.md`.

Relays are a budget. `MAX_CONCURRENT_WEBRTC_RELAYS` (default 6) is how many cameras the backend reads for WebRTC at once, and one relay serves every viewer of its camera. When an offer needs a new relay at the cap, the backend stops the least recently offered relay that has no reader in MediaMTX. A relay offered in the last 15 seconds counts as watched, because its reader has not attached yet. If every relay is watched the route answers `503` ("WebRTC relay budget is full") and starts nothing, and the tile plays HLS. `?focus=1`, sent by the focused player, changes that one case: the offer takes the least recently offered relay even though it is watched, and the tile that was on it falls back to HLS. At most two offers start or wait for a relay at a time; the rest queue. The route returns its pooled database connection before any of this waiting.

Since 2026-10-11 a camera's analytics workers read the same relay. When MediaMTX is running, `POST /api/analytics/start` and the supervisor start the camera's relay, wait for its path, and then start the worker with `rtsp://127.0.0.1:<MEDIAMTX_RTSP_PORT>/<camera_id>` as its source, so a camera that is watched and analysed opens the gateway once and the worker's URL carries no credentials. A start can therefore take up to the relay start timeout longer than before, and worker starts run one at a time. A relay that a worker reads takes one slot and is never stopped for a tile or for the focused player. A worker's new relay at the cap takes the least recently offered relay that no worker reads. A worker reads the source directly, as before, when MediaMTX is not running, when the relay is not ready in time, or when every slot already feeds a worker; that stream takes a slot. The analytics supervisor restarts a relay that goes away under a worker, with backoff. The relay stops itself when its source's timestamps step back a second or more, because ffmpeg would otherwise flatten the step into a stopped clock; the worker then reconnects into a new stream epoch. The full rule and the measurements are in `docs/webrtc-relay-testing.md` ("Workers on the relay"); `backend/scripts/analytics_shared_relay_test.py` checks it offline.

The offer route remembers a failed RTSP relay. If the ffmpeg for an RTSP source exits, or its MediaMTX path is not ready within the start timeout (8 seconds by default), the route answers `502` as before and then answers every offer for an RTSP camera with the same `502` at once for 120 seconds, without starting ffmpeg. `?retry=1` ignores it and makes one real attempt; the `hls (fallback)` badge in `FocusedPlayer.jsx` is a button that sends it, and the player returns to HLS if the attempt fails. An RTSP relay that becomes ready clears the memory. It is one flag for the whole backend process, not one per camera, so a single dead camera turns WebRTC off for every RTSP camera for two minutes, and a backend restart clears it. Two failures do not set it: an offer that MediaMTX rejects once the relay is ready, which is the browser's side (an HEVC camera, for example), and a relay fed from HLS. A `503` for a full budget does not set it either. Nor does a stopped MediaMTX: that offer gets `502` ("mediamtx is not running") at once, with no ffmpeg started and so no gateway connection, and the relay supervisor starts MediaMTX again within 15 seconds if it had been running. A relay that is still running but has no stream when the start timeout ends is stopped, so the next offer starts a new one. `backend/scripts/webrtc_rtsp_down_test.py` and `backend/scripts/webrtc_relay_budget_test.py` check this offline.

**Detector telemetry (`/api/analytics/telemetry|snapshot|stream`).** Published by the worker itself as files beside its log (`multi-object-tracking/worker_telemetry.py`), read back by the backend. Exists because a worker previously reported only its end product -- a confirmed plate, or a person-count window -- so on a camera surveyed as unable to resolve plates it could run correctly for an hour and emit nothing at all, which is indistinguishable from being broken. `telemetry` carries rolling detection counts and stream health, and reports `stale: true` rather than presenting an old reading from a dead worker as live. `snapshot` returns the latest JPEG and `stream` pushes those snapshots as MJPEG. Both are detector views, explicitly not synced overlays: the worker decodes the stream by itself, even when it reads the same relay path as the player, and drops frames to keep up, so its frames are not the browser's frames.

**Vehicle weights and the fine-tuned mode.** The fine-tuned five-class weights (they add `auto_rickshaw`) are the newest `multi-object-tracking/yolo11x-veh5-*_best.pt` the backend finds at startup; the weights are not in Git. `vehicle_finetuned`, the mode behind `analytics_finetuned_enabled`, loads that file when it is present and stock `yolo11x.pt` when it is not, and the backend logs which at startup. Everything that offers no model choice starts this mode: the ANPR switch in `frontend-v3`, the registry's Continuous ANPR monitoring checkbox in both consoles, and the Copilot. `vehicle`, the mode behind `analytics_enabled`, runs the same ANPR worker and always loads stock `yolo11x.pt`; it is the Baseline option in the `client/` model dropdown, so the two options can be compared on a machine that has the file. (For part of 2026-10-11 `vehicle` loaded the fine-tuned file too; that made both options load the same weights and was undone the same day.) The mapping is read when the backend starts, so a running backend keeps the one it started with. A worker's `model` in `/api/analytics/status`, and `model_version` on its sightings, name the file it loaded. `?model=` on `/api/analytics/start` still overrides the default, but only with a name from the server's own list (next paragraph). Investigate ingest runs are not affected: without `model` they still use stock `yolo11x.pt`. The repository's own comparison found the fine-tuned weights better by day and worse on real night footage (recall 0.334 against 0.641, `multi-object-tracking/finetune/v11x_fintune_comparison.md`). A camera carries `analytics_finetuned_enabled` beside `analytics_enabled` (migration `202609141500`), both returned by `CameraOut` and settable through `PUT /api/cameras/:id`; the two are mutually exclusive per camera, so setting one clears the other. The mode has its own concurrency cap, `MAX_CONCURRENT_VEHICLE_FINETUNED_WORKERS`.

**What may reach a worker, ffmpeg or ffprobe.** Since 2026-10-11 the backend checks two inputs before it builds a command line. The first is `model`. It must be a weights file the server would pick by itself: one of the per-mode defaults, or stock `yolo11x.pt`. A path, a URL or any other name gets `422` with `model must be one of [...]` from `POST /api/analytics/start`, and the same message as a one-item `detail` list from `POST /api/investigate/recordings/:id/runs`. The supervisor and the Copilot tool start workers through the same check, and an ingest run that was stored earlier with another model is marked `failed` instead of started. The second is the camera URL. It must start with `http://`, `https://`, `rtsp://` or `rtsps://` (`require_stream_url` in `backend/app/security.py`). The host is not checked, because the local relay is a loopback address, and the error text never repeats the URL. Manual onboarding applies the rule when the camera is written. Every use applies it again, because rows also arrive by catalogue sync: a probe or survey capture of such a camera fails without starting ffprobe or ffmpeg, and analytics start and the WHEP offer answer `422`. One behaviour changed with this. A camera with a valid RTSP URL and a bad HLS URL used to start analytics without its HLS fallback, and now gets `422`. Known wrinkle: in that one case the backend has already started the camera's relay by the time it refuses (seen in the backend log on 2026-10-11 with a loopback source). `backend/scripts/worker_input_allowlist_test.py` covers both rules offline. No committed live suite asserts these `422` answers.

**Analytics intent and restart behaviour.** `analytics_enabled` is stored on the camera so the supervisor can reconcile the operator's current choice, but backend startup clears every enabled flag before the supervisor starts. This prevents an orphaned or unattended YOLO worker from restarting merely because the prior process stopped while a camera was focused. Vehicle analytics therefore auto-starts after an operator enables it in the current session, not from persisted intent across backend restarts.

**Investigate (`/api/investigate/*`).** Offline forensic search over uploaded recordings: upload → CFR-normalise (fixes VFR drift, unrotated-dimension boxes, and non-browser-playable codecs in one ffmpeg pass) → an ingest run tracks vehicles or people → search by plate, or by uploading a person photo. `tracks.boxes`/`embedding` are `deferred()` so a track list never drags a timeline along; fetch a timeline via its own `/boxes` endpoint, which returns a fixed-10Hz, 0..1000-normalised encoding regardless of source fps. Ingest results arrive as small worker-token-only chunks (`/chunk`, idempotent on `seq`) rather than one terminal document -- a 10-minute recording is tens of thousands of box samples, and constructing that as one payload would block the backend's single async process for seconds. Frame stride defaults to **1**, not higher, because TRACKTRACK (the tuned tracker) hard-gates association on IoU after the appearance term, so a strided run's larger inter-frame displacement can make fast-moving vehicles unmatchable regardless of ReID; get throughput from `imgsz`/model size instead. Run state (`queued|running|completed|completed_partial|failed|stalled|cancelled`) lives in Postgres, not an in-memory dict, and ingest workers are deliberately **not** registered in the live analytics workers' manifest -- doing so would mean a long ingest gets killed by `kill_orphans_from_previous_run` on every `uvicorn --reload`. The operator UI (`frontend-v3/src/views/Investigate/`) covers recordings/upload, ingest run management, plate search with a results grid, and clip playback with a frame-accurate canvas box overlay -- the console's first non-HLS video player, possible because a recorded file (unlike a live stream) has exact frame timing. See `docs/investigate-testing.md` for the full endpoint/RBAC table, manual test recipes, and `backend/scripts/investigate_smoke_test.py` for automated coverage (21/21 passing).

## Target `/api/v1` contract rules

- Base path: `/api/v1`.
- JSON field names: `snake_case`.
- IDs: opaque strings; UUIDs are recommended.
- Times exchanged between services: UTC ISO-8601 with timezone.
- Video events preserve source PTS in milliseconds plus a stream epoch/session identifier; PTS is monotonic only within that epoch.
- Pagination: cursor-based for event-scale collections.
- Errors use a stable `code`, human `message`, and optional `details` object.
- Sensitive URLs and credentials are never returned to unauthorised clients or logs.
- Contract changes require tests, this document, and an ADR if breaking.

## Core resources

### CameraSource - internal connector contract

`CameraSource` is the target shape of an internal, security-sensitive connector contract. No class with this name exists in the code. The catalogue parsers in `backend/app/pipeline/catalogue.py` return `CatalogueCamera` records (id, number, name, location label, codec, live flag, resolution, frame rate, bitrate and three endpoint URLs), and the sync writes those onto `cameras` rows. `source_system`, `catalogue_observed_at` and coordinates are not part of `CatalogueCamera`. Nothing of this shape is returned to browser clients.

```json
{
  "external_id": "source-owned-id",
  "source_system": "sentinel_sandbox",
  "catalogue_observed_at": "2026-08-28T10:00:00Z",
  "source_name": "source-provided camera name",
  "source_location_label": "source-provided human-readable location",
  "location": {"latitude": 23.2156, "longitude": 72.6369},
  "codec": "h264",
  "width": 1920,
  "height": 1080,
  "reported_fps": 25.0,
  "bitrate_bps": 2500000,
  "live": true,
  "endpoints": {
    "rtsp": "secret-or-opaque-reference",
    "whep": "secret-or-opaque-reference",
    "hls": "secret-or-opaque-reference"
  }
}
```

Rules:

- Refresh from the catalogue; do not construct URLs from a pattern. (Not met for the id-and-name catalogue format today: it carries no URLs, so they are built from the integrator guide's path templates, as described under "Stream properties and where they come from" above.)
- Preserve all available protocols and current source properties.
- Treat empty strings and zero-valued media properties as unknown until a successful stream probe supplies authoritative values.
- Preserve a source location label separately from registry coordinates. The observed catalogue supplies a location label, not latitude/longitude; enrich coordinates through an authorised registry workflow and do not silently invent them.
- Treat endpoint values as secrets when they contain credentials, tokens, private hosts, or other sensitive material.
- Select RTSP/TCP for inference, WHEP for low-latency preview, and HLS for compatible fallback/viewing use cases.
- A field named `webrtc_url` is not by itself proof that the endpoint implements WHEP; validate the endpoint protocol before treating it as a WHEP preview URL.
- Do not expose publish or gateway-control capabilities.

### Observed catalogue mapping

The following is a redacted, non-authoritative mapping observed in a team catalogue request on 2026-08-28. It documents the parser boundary only; URL values and catalogue host are intentionally not retained in Git.

| Catalogue field | CameraSource handling |
|---|---|
| `id` | `external_id` |
| `number`, `name` | Preserve as source provenance; use `name` for `source_name` when present. |
| `location` | Store as `source_location_label`; registry coordinates remain a separate enrichment step. |
| `codec`, `width`, `height`, `fps` | Preserve when non-empty/non-zero; otherwise mark as unknown. `fps` never drives video timing. |
| `bitrate_kbps` | Convert to `bitrate_bps` by multiplying by 1,000 when present. |
| `live` | Preserve as catalogue-reported state, not proof of successful capture. |
| `rtsp_url` | Store only as the sensitive RTSP endpoint reference; inference must force TCP. |
| `webrtc_url` | Store as a sensitive low-latency preview reference; verify whether it is WHEP before WHEP use. |
| `hls_live_url` | Store only as the sensitive HLS endpoint reference. |

### Camera

```json
{
  "id": "cam_opaque",
  "external_id": "source-owned-id",
  "source_system": "sentinel_sandbox",
  "department_id": "dept_opaque",
  "name": "Camera 12",
  "camera_type": "ip",
  "latitude": 23.2156,
  "longitude": 72.6369,
  "codec": "h264",
  "width": 1920,
  "height": 1080,
  "reported_fps": 25.0,
  "connectivity_status": "online",
  "health_reason": null,
  "last_seen_at": "2026-08-28T10:00:00Z",
  "storage": {"mode": "source_managed", "retention_days": null},
  "capabilities": ["rtsp", "hls", "whep"],
  "created_at": "2026-08-28T09:00:00Z",
  "updated_at": "2026-08-28T10:00:00Z"
}
```

`reported_fps` is metadata only and must not drive timing.

### Observation

The plate values below are synthetic contract examples, not observed vehicle identifiers.

```json
{
  "id": "obs_opaque",
  "camera_id": "cam_opaque",
  "analytic_type": "anpr",
  "model": {"name": "model-name", "version": "version"},
  "stream_epoch_id": "epoch_opaque",
  "discontinuity_sequence": 0,
  "source_pts_ms": 1234567,
  "event_time": "2026-08-28T10:00:01.250Z",
  "processed_at": "2026-08-28T10:00:02.100Z",
  "raw_value": "GJ 01 AB 1234",
  "normalised_value": "GJ01AB1234",
  "confidence": 0.94,
  "quality_flags": [],
  "bounding_box": {"x": 0.2, "y": 0.4, "width": 0.25, "height": 0.12},
  "evidence_ref": null,
  "trace_id": "trace_opaque"
}
```

### WatchlistEntry

```json
{
  "id": "wl_entry_opaque",
  "watchlist_id": "wl_opaque",
  "entity_type": "vehicle_plate",
  "raw_value": "GJ 01 AB 1234",
  "normalised_value": "GJ01AB1234",
  "reason_code": "stolen_vehicle",
  "severity": "high",
  "valid_from": "2026-08-01T00:00:00Z",
  "valid_until": null,
  "source": "synthetic_demo",
  "active": true,
  "metadata": {}
}
```

### Alert

```json
{
  "id": "alert_opaque",
  "observation_id": "obs_opaque",
  "watchlist_entry_id": "wl_entry_opaque",
  "camera_id": "cam_opaque",
  "event_time": "2026-08-28T10:00:01.250Z",
  "created_at": "2026-08-28T10:00:02.300Z",
  "match_confidence": 0.94,
  "severity": "high",
  "status": "open",
  "deduplication_key": "opaque-policy-derived-key",
  "assigned_to": null,
  "acknowledged_at": null,
  "resolved_at": null
}
```

## Initial endpoints

### Registry and health

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/cameras` | Search/filter cameras by department, type, status, and map bounds. |
| `POST` | `/cameras` | Manual onboarding. |
| `POST` | `/cameras/bulk` | Validated bulk onboarding. |
| `GET` | `/cameras/{camera_id}` | Camera metadata and current health. |
| `PATCH` | `/cameras/{camera_id}` | Authorised camera metadata update. |
| `GET` | `/cameras/{camera_id}/health-history` | Health transitions. |
| `GET`, `POST` | `/cameras/{camera_id}/maintenance-work-orders` | Viewer-scoped history; home-department/super-admin creation. |
| `PATCH` | `/cameras/{camera_id}/maintenance-work-orders/{work_order_id}` | Progress an open work order and append a lifecycle event. |
| `POST` | `/sources/sentinel/refresh` | Authorised read-only catalogue refresh. |
| `GET` | `/coverage/gaps` | Sample coverage/ageing gap report. |

### Watchlists and matching

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/watchlists` | List authorised watchlists. |
| `POST` | `/watchlists` | Create a representative watchlist. |
| `POST` | `/watchlists/{watchlist_id}/entries/bulk` | Bulk import with validation. |
| `GET` | `/watchlist-entries` | Search entries. |
| `PATCH` | `/watchlist-entries/{entry_id}` | Update/disable an entry with audit. |

### Observations, alerts, and journeys

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/observations` | Search by plate/entity, time, camera, department, confidence. |
| `GET` | `/alerts` | Alert queue/search. |
| `POST` | `/alerts/{alert_id}/acknowledge` | Authorised acknowledgement. |
| `POST` | `/alerts/{alert_id}/resolve` | Authorised resolution. |
| `GET` | `/vehicles/{normalised_plate}/journey` | Ordered, GIS-ready movement history. |
| `GET` | `/vehicles/{normalised_plate}/journey/export` | Reconciled report export. |

### Operations

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/health/live` | Process liveness. |
| `GET` | `/health/ready` | Dependency readiness. |
| `GET` | `/operations/summary` | Authorised catalogue/feed/inference/database/alert health. |
| `GET` | `/operations/cameras/{camera_id}/diagnostics` | Authorised, redacted diagnostic summary; exact source URL is reserved for the private support workflow. |

## Error shape

```json
{
  "error": {
    "code": "camera_source_unavailable",
    "message": "Camera source is temporarily unavailable.",
    "details": {"camera_id": "cam_opaque", "retryable": true},
    "trace_id": "trace_opaque"
  }
}
```

## Open contract decisions

- Final ID format.
- Production identity provider and MFA/session-hardening mechanism (the Phase 1 mechanism is fixed by ADR 0003).
- Event transport and delivery semantics.
- Stream epoch creation and source-PTS-to-UTC event-time anchoring.
- Evidence storage and signed-access policy.
- Plate normalisation rules for Indian registration formats.
- Alert deduplication window and policy dimensions.
- Journey pagination/export format.
