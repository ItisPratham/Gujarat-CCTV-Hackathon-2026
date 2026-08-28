# API and Event Contracts

Status: Draft for checkpoint C1

This document defines provider-neutral contracts so people and agents can work independently without inventing incompatible schemas. Exact framework syntax will be generated after the stack decision.

## Contract rules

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

`CameraSource` is an internal, security-sensitive contract created from the current `/api/ingest` catalogue. It is not returned unchanged to ordinary browser clients.

```json
{
  "external_id": "source-owned-id",
  "source_system": "sentinel_sandbox",
  "catalogue_observed_at": "2026-08-28T10:00:00Z",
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

- Refresh from the catalogue; do not construct URLs from a pattern.
- Preserve all available protocols and current source properties.
- Treat endpoint values as secrets when they contain credentials, tokens, private hosts, or other sensitive material.
- Select RTSP/TCP for inference, WHEP for low-latency preview, and HLS for compatible fallback/viewing use cases.
- Do not expose publish or gateway-control capabilities.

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
| `PATCH` | `/cameras/{camera_id}` | Authorised metadata/maintenance update. |
| `GET` | `/cameras/{camera_id}/health-history` | Health transitions. |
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
- Authentication and authorisation mechanism.
- Event transport and delivery semantics.
- Stream epoch creation and source-PTS-to-UTC event-time anchoring.
- Evidence storage and signed-access policy.
- Plate normalisation rules for Indian registration formats.
- Alert deduplication window and policy dimensions.
- Journey pagination/export format.
