# Requirements and Traceability Ledger

This file translates the official challenge material into testable implementation and submission requirements. It is the execution checklist and the evidence index for the final presentation.

Official sources are coded in [source-register.md](source-register.md). The status column must describe merged evidence on `main`.

## Status vocabulary

- `Not started` - no merged implementation or evidence.
- `In progress` - implementation exists but acceptance evidence is incomplete.
- `Blocked` - cannot proceed without an external input or unresolved decision.
- `Ready for review` - acceptance evidence exists and awaits teammate review.
- `Done` - reviewed evidence satisfies the stated acceptance check.
- `N/A` - deliberately excluded with an accepted ADR and official compliance justification.

## Priority vocabulary

- `Mandatory` - required by official material or necessary to demonstrate it.
- `Conditional` - required only if the team selects that official model.
- `Selected` - required by the team's proposed architecture, subject to ADR acceptance.
- `Bonus` - useful only after mandatory requirements work.
- `Administrative` - eligibility, dates, access, or submission operations.

## A. Programme and administrative requirements

| ID | Priority | Requirement | Acceptance check / evidence | Source | Status |
|---|---|---|---|---|---|
| `GOV-ADM-001` | Administrative | Complete registration and submit by 2026-09-07. | Registration owner and status recorded; final submission receipt retained outside Git. | `PS`, `FAQ` | Not started |
| `GOV-ADM-002` | Administrative | Confirm the correct participation category. Category 1 covers students, academic/research teams, and DPIIT-recognised startups; Category 2 covers other companies and enterprises. | Category and supporting eligibility document confirmed by a human. | `FAQ`, `PHASES` | Not started |
| `GOV-ADM-003` | Administrative | A DPIIT startup entering Category 1 must provide a valid recognition certificate. | Certificate validity confirmed; the document itself is not committed. | `FAQ` | Not started |
| `GOV-ADM-004` | Administrative | Confirm authenticated access to datasets, APIs, camera catalogue, feeds, announcements, and submission controls. | A teammate can access the portal and records the non-secret access status in `PROJECT_STATE.md`. | `FAQ`, `PORTAL` | Not started |
| `GOV-ADM-005` | Administrative | Treat the Grand Finale as a production round using real feeds at scale if selected among the six finalists. | Phase 2 readiness gaps captured in the scale plan; no claim that Phase 1 sandbox controls equal production controls. | `FAQ`, `PHASES` | Not started |

## B. Core problem and architecture requirements

| ID | Priority | Requirement | Acceptance check / evidence | Source | Status |
|---|---|---|---|---|---|
| `GOV-CORE-001` | Mandatory | Address fragmented CCTV estates across 26 government departments, including analog and IP sources, multiple vendors/VMS platforms, mixed storage and retention, and sites separated by up to roughly 1,000 km. | HLD threat/constraint section and at least two heterogeneous source types in the demo or protocol-compatible fixtures. | `PS`, `FAQ` | Not started |
| `GOV-CORE-002` | Mandatory | Maximise practical reuse of existing departmental infrastructure rather than requiring wholesale replacement. | Architecture shows source systems remaining operational and identifies non-invasive integration boundaries. | `PS` | Not started |
| `GOV-CORE-003` | Mandatory | Use an open, modular, scalable, secure, standards-based, vendor-neutral, technology-agnostic architecture. | HLD identifies open protocols, replaceable adapters, documented contracts, and no hard dependency on one camera/VMS vendor. | `PS`, `FAQ` | Not started |
| `GOV-CORE-004` | Mandatory | Avoid vendor lock-in and support integration, replacement, upgrade, and future expansion through documented APIs, open protocols, SDKs, and adapter-based frameworks. | Connector interface and API documentation exist; a second connector or fixture proves replacement without core changes. | `PS` | Not started |
| `GOV-CORE-005` | Mandatory | Use open-source technologies. Suggested stacks are guidance, not a restriction. | Dependency inventory and licences are documented; no unapproved proprietary runtime is required for the judged path. | `ABOUT`, `FAQ` | Not started |
| `GOV-CORE-006` | Mandatory | Cover overall architecture, integration, AI/video analytics, cybersecurity, deployment, infrastructure sizing, cost-benefit, department information needs, scalability, and future roadmap. | Each dimension has a named section in the HLD and an owner before submission. | `PS`, `FAQ` | Not started |
| `GOV-CORE-007` | Mandatory | Support authorised public-facing private CCTV viewing where feasible and permitted, without assuming automatic access. | HLD describes opt-in/onboarding, authorisation, tenancy, and privacy boundaries; implementation may remain a documented extension for Phase 1. | `PS`, `FAQ` | Not started |

## C. Mandatory Model 1 registry and GIS foundation

| ID | Priority | Requirement | Acceptance check / evidence | Source | Status |
|---|---|---|---|---|---|
| `GOV-M1-001` | Mandatory | Model 1 is compulsory and must be combined with at least one other model or a hybrid/custom architecture. Model 1 alone is not a complete submission. | Accepted ADR names the combined approach; presentation clearly justifies it. | `PS`, `FAQ` | Not started |
| `GOV-M1-002` | Mandatory | Maintain a central camera registry with location, department, camera type, ownership, connectivity status, storage details, and infrastructure metadata. | Schema, migration, sample dataset, validation, and API examples are merged. | `PS` | Ready for review — `backend/migrations/versions/202608282221_initial_schema.py`, `backend/app/models/camera.py`; 30 live cameras onboarded via `POST /api/sync` |
| `GOV-M1-003` | Mandatory | Support bulk import, manual entry, and API-based onboarding. | Demonstrate each path with validation errors and audit evidence. | `PS`, `FAQ` | Ready for review — API: `backend/app/pipeline/sync.py`; bulk CSV: `POST /api/cameras/bulk`; manual entry: `POST /api/cameras` (`backend/app/routers/cameras.py`) + `frontend/index.html`'s "Add camera" form with a Leaflet map location picker. All three validated live with valid/invalid/unknown-id rows. No audit-trail evidence (see `GOV-M1-007`). |
| `GOV-M1-004` | Mandatory | Provide an interactive GIS view with department, camera type, status, and coverage layers. | Demo filters and renders sample cameras and their health state on a map. | `PS` | In progress — `frontend/index.html`/`app.js` map renders geocoded cameras with department/ANPR-viability/live-status filters and an "unplaced" list; no camera-type map filter yet (camera_type is editable but not a map layer). |
| `GOV-M1-005` | Mandatory | Monitor camera health and maintenance status. | Health state, last-seen time, reason, and history are visible; offline transition is demonstrated. | `PS` | In progress — `is_live`, `transport_ok`, `last_successful_connect` tracked and re-runnable via `POST /api/probe`; no health-history table, so past transitions aren't retained (see `docs/model1-build-spec.md` §8, audit-log tables deliberately out of scope for this build). |
| `GOV-M1-006` | Mandatory | Provide gap-analysis reporting for uncovered zones and ageing infrastructure. | Produce at least one reproducible sample report from the registry dataset. | `PS` | Ready for review — `backend/app/services/gap_analysis.py`, `GET /api/gap-analysis`(`/export?format=html|pdf`); verified against the live 30-camera dataset (3 capability-viable, 10 geocoded, 11 health gaps at last probe). |
| `GOV-M1-007` | Mandatory | Provide role-based search, filtering, export, and metadata audit trails. | RBAC checks, filters, export format, and immutable audit entries are demonstrated with representative roles. | `PS`, `FAQ` | Not started — filtering exists (`GET /api/cameras`); no RBAC, no CSV/JSON export of the registry itself (only the gap-analysis report exports), no audit trail. Deliberately deferred per `docs/model1-build-spec.md` §8 ("Any authentication beyond a single hardcoded operator login", "Audit-log tables"). |
| `GOV-M1-008` | Mandatory | Treat Model 1 as metadata and asset visibility, not as the video integration solution itself. | Architecture separates registry/control-plane responsibilities from media processing. | `PS`, `FAQ` | Ready for review — `backend/` stores registry/derived metadata only (no video/recording); `sightings` table exists as a schema-only placeholder for the later ANPR stage. |

## D. Conditional integration-model requirements

Only the chosen model rows become implementation commitments. The team must still comply with the mandatory Model 1 and cross-model requirements above.

| ID | Priority | Requirement | Acceptance check / evidence | Source | Status |
|---|---|---|---|---|---|
| `GOV-M2-001` | Conditional | Model 2 connects directly to departmental CCTV/VMS sources through RTSP, ONVIF, vendor SDKs, or APIs without an intermediate federation layer. | Accepted ADR explicitly selects Model 2 and connector design demonstrates direct source access. | `PS`, `FAQ` | Not started |
| `GOV-M2-002` | Conditional | Existing departmental VMS/storage systems continue to operate independently and are not disrupted. | Non-invasive architecture note, read-only access model, and failure isolation evidence. | `PS` | Not started |
| `GOV-M2-003` | Conditional | Aggregate authorised feeds into a unified interface with configurable multi-camera viewing. | Viewer demonstrates feeds from at least two different source systems or representative connectors. | `PS` | Not started |
| `GOV-M2-004` | Conditional | Generate selective metadata/analytics such as ANPR, event tags, camera indexing, searchable movement, and vehicle-of-interest alerts without requiring central storage of all video. | Searchable metadata dashboard and alert evidence; storage policy states what is and is not centralised. | `PS` | In progress — `docs/model2-build-spec.md`: ANPR metadata (`sightings`), watchlist alerts (`alerts`) are centralised; no video frame or clip is ever stored, only the derived plate/confidence/timestamp per confirmed detection. Searchable dashboard now has a frontend: `frontend-v2` Alerts view (filter by status/camera, acknowledge/resolve) and Journey view (search by plate). |
| `GOV-M2-005` | Conditional | Deliver a unified viewer, ANPR demo on live/recorded feeds, searchable dashboard, and proof that departmental systems remain unaffected. | Model 2 evidence pack links all four deliverables. | `PS` | In progress — unified viewer: `frontend-v2` Live view (all onboarded cameras, one console); ANPR demo on live feeds: `analytics_enabled` toggle in the Live view right panel starts/stops real ANPR against the sandbox; searchable dashboard: Alerts + Journey views. No formal "departmental systems remain unaffected" evidence pack yet (see `GOV-ING-011`). |
| `GOV-M3-001` | Conditional | Model 3 places a middleware/federation layer between departmental VMS products and downstream applications. | Accepted ADR and deployment diagram show no downstream component directly coupled to each VMS. | `PS`, `FAQ` | Not started |
| `GOV-M3-002` | Conditional | Provide adapter/plugin support for multiple VMS vendors and an extensible future-connector framework. | At least two adapters/fixtures conform to one tested interface; connector documentation exists. | `PS` | Not started |
| `GOV-M3-003` | Conditional | Exchange camera/event metadata, correlate events across systems, and expose unified workflows/alerts. | Federated event flow and cross-system correlation demo are reproducible. | `PS` | Not started |
| `GOV-M3-004` | Conditional | Deliver a working federation of at least two systems, unified event-correlation dashboard, adapter documentation, and sample federated analytics report. | Model 3 evidence pack links all deliverables. | `PS` | Not started |
| `GOV-M4-001` | Conditional | Model 4 provides a consolidated central VMS for monitoring, recording, storage, playback, and advanced analytics. | Accepted ADR, working prototype, and explicit operational scope. | `PS`, `FAQ` | Not started |
| `GOV-M4-002` | Conditional | Provide central ingestion, tiered hot/warm/cold storage, GPU analytics, redundancy, DR, encryption, network segmentation, and RBAC. | Component evidence plus capacity, security, and recovery documentation. | `PS` | Not started |
| `GOV-M4-003` | Conditional | Support ANPR, face recognition where authorised, counting, anomaly detection, statewide vehicle tracking, and authorised database integration readiness. | Claimed analytics are working and measured; unimplemented capabilities are clearly roadmap items. | `PS`, `FAQ` | Not started |
| `GOV-M4-004` | Conditional | Deliver a multi-department central VMS prototype, ANPR/multi-location tracking demo, approximately 80,000-camera load/scale report, DR design, and security architecture. | Model 4 evidence pack links all deliverables. | `PS` | Not started |
| `GOV-HYB-001` | Conditional | A hybrid/custom architecture must explain which model elements it combines and still meet functional, interoperability, security, scalability, analytics, and Model 1 requirements. | Presentation/HLD mapping from each chosen element to requirement IDs and evidence. | `PS`, `FAQ` | Not started |

## E. Feed integration, analytics, watchlists, alerts, and journeys

| ID | Priority | Requirement | Acceptance check / evidence | Source | Status |
|---|---|---|---|---|---|
| `GOV-FUN-001` | Mandatory | Onboard approximately 50 geographically distributed heterogeneous sandbox cameras onto one integrated platform. | Automated onboarding report shows discovered, attempted, healthy, degraded, and failed counts without hard-coded IDs. | `PS`, `FAQ` | In progress — `GET /api/gap-analysis` reports discovered/probed/healthy/failed counts across the 30 catalogue cameras; count is catalogue-driven, never hard-coded. |
| `GOV-FUN-002` | Mandatory | Provide centralised live or recorded viewing of onboarded feeds. | Operator can select an authorised camera and view its supported preview path; failure state is usable. | `PS`, `FAQ` | Ready for review — `frontend-v2` Live view: grid of every onboarded camera, click-to-focus large player, cap-9 concurrent players with viewport-driven mount/unmount; verified live against the sandbox (readyState/currentTime confirmed on real footage). Cameras with no `hls_url` (manual entries) show an explicit "no stream URL" placeholder rather than a silent failure. No recorded/past-footage playback (out of scope, see `docs/model2-ui-build-spec.md`). |
| `GOV-FUN-003` | Mandatory | Continuously process feeds with AI-powered analytics. | At least the required ANPR path runs on a live-simulated feed and emits timestamped observations. | `PS`, `FAQ` | Ready for review — `multi-object-tracking/observation_worker.py` (YOLO11+ByteTrack+fast-alpr) → `POST /api/sightings`; verified live against camera 21: real plate `RJ19GF3861`, correctly PTS-anchored `seen_at` (see `docs/model2-build-spec.md`). |
| `GOV-FUN-004` | Mandatory | Maintain a searchable representative watchlist for stolen/blacklisted vehicles and other permitted entities of interest. | CRUD/import/search are demonstrated with synthetic data and validation. | `PS` | Ready for review — `backend/app/routers/watchlist.py`: CRUD, bulk CSV import, `?active=`/`?plate=` search; validated live (create/update/delete, bad-severity rejection). |
| `GOV-FUN-005` | Mandatory | Correlate live analytics observations with watchlist records continuously. | Deterministic matching tests cover normalisation, confidence threshold, ambiguous match, and no-match cases. | `PS` | In progress — `POST /api/sightings` normalises and matches on every ingested sighting (verified: match, no-match, and dedup cases via live + direct API calls). Gaps: no confidence-threshold gate before matching (matches at any OCR confidence), no automated test suite yet. |
| `GOV-FUN-006` | Mandatory | Generate automated real-time alerts when a match is detected. | Alert contains observation, watchlist reference, camera, location, event/source time, confidence, status, and evidence reference. | `PS` | In progress — `alerts` table carries sighting/watchlist/camera refs, event_time, confidence, status; camera location is a join away via `cameras`. Gap: no evidence reference (bounding box / frame image) linked to a sighting or alert. |
| `GOV-FUN-007` | Mandatory | Avoid alert storms and retain an auditable alert lifecycle. | Deduplication window, idempotency, acknowledge/resolve actions, actor, and audit history are tested. | Derived to make `GOV-FUN-006` operational | In progress — 15-minute open-alert dedup window (verified live), acknowledge/resolve endpoints. Gaps: no actor recorded (no auth system yet, same deliberate deferral as Model 1's RBAC gap) and no state-transition history, only current status + two timestamps. |
| `GOV-FUN-008` | Mandatory | Given a designated vehicle registration number during evaluation, identify and trace it across cameras. | Evaluator-provided plate can be entered without redeployment; matching observations are returned across multiple cameras. | `PS`, `FAQ` | In progress — `GET /api/sightings?plate=` searches any plate across all cameras at runtime, no redeployment or code change needed. Gap: results are a flat list, not yet an ordered per-vehicle journey (see `GOV-FUN-009`). |
| `GOV-FUN-009` | Mandatory | Present a complete timestamped, location-wise movement history and route on GIS. | Ordered journey shows camera, coordinates, source timestamp, confidence, and evidence; map and tabular export agree. | `PS`, `FAQ` | In progress — `GET /api/vehicles/{plate}/journey` (ordered by `seen_at`) + `frontend-v2` Journey view: timeline table and numbered route map agree on the same ordered stops, plus CSV export. Stops with no geocoded camera location are counted and shown, never silently dropped (`unplaced_stops`). Gap: no evidence reference (frame image) per stop, same gap as `GOV-FUN-006`. |
| `GOV-FUN-010` | Mandatory | Provide searchable event and vehicle-movement records. | Search by plate, time range, camera, department, and alert status returns stable, paginated results. | `PS` | In progress — `GET /api/sightings` supports plate/camera/time-range; `GET /api/alerts` supports status/camera. Gap: no single search across department (would need a join) or combined sightings+alert-status filter. |
| `GOV-FUN-011` | Mandatory | Create and use representative datasets where production government databases are unavailable. | Seed procedure generates synthetic watchlist and camera metadata with no real personal data. | `PS` | In progress — watchlist CRUD/bulk-import supports fully synthetic entries. **Caveat**: the one entry seeded during verification (`RJ19GF3861`, marked `stolen_vehicle`) is a real plate observed live on camera 21, tagged with a fictitious reason for demo purposes only, per the reviewed build plan's "use a real observed plate, don't fabricate one" directive -- this is a demo artifact, not a claim about that vehicle, but it should be cleared or clearly relabelled before any recording/submission goes out. |
| `GOV-FUN-012` | Mandatory | Be integration-ready for authorised systems such as VAHAN, SARTHI, eGujCop/CCTNS, AFIS, and NAFIS, while recognising that Phase 1 may use representative data. | HLD defines secured adapter boundaries, data minimisation, audit, and failure handling; no claim of live access without evidence. | `PS`, `FAQ` | Not started |
| `GOV-FUN-013` | Bonus | Additional reliable analytics may include person/vehicle/object detection, intrusion, counting, anomaly detection, or face recognition where lawful and authorised. | Each claimed analytic has measurable evidence and does not weaken mandatory ANPR performance. | `PS`, `FAQ` | In progress — vehicle detection/tracking (YOLO11+ByteTrack, `VEHICLE_CLASSES`) and person counting (`person_observation_worker.py`, windowed unique-track + peak counts) both run and now publish measurable evidence: rolling counts and annotated frames via `/api/analytics/telemetry|snapshot`, shown in the Live view's detector panel. Verified live 2026-08-30 on camera 1 — 33 unique vehicle tracks, 6 concurrent, boxes drawn and labelled. Person counting shares the same concurrency cap as ANPR and is manual-start only, so it cannot displace continuous ANPR. No intrusion, anomaly, or face recognition. |

## F. Official sandbox protocol and resilience requirements

| ID | Priority | Requirement | Acceptance check / evidence | Source | Status |
|---|---|---|---|---|---|
| `GOV-ING-001` | Mandatory | Discover current camera IDs, locations, codecs, live status, properties, and URLs from `/api/ingest`; the catalogue is the contract. | No sandbox camera IDs or endpoint patterns are required in code; catalogue contract fixture and parser tests exist. | `RES` | Not started |
| `GOV-ING-002` | Mandatory | Support RTSP for inference, WebRTC/WHEP for low-latency browser preview, and HLS for dashboards/restricted networks as applicable. | Protocol choice is explicit; unsupported paths fail clearly; HLS fallback is documented. | `RES` | In progress — RTSP (port 8554) is blocked on this network, confirmed by repeated probes (see Open decisions in `PROJECT_STATE.md`); HLS is the path actually in use, both for the ANPR/person workers (`multi-object-tracking/camera_feeds.py`) and the browser dashboard (`frontend-v2` Live view, via `backend/app/routers/hls_proxy.py`). WebRTC/WHEP (`webrtc_url` is catalogued per camera) has not been attempted. |
| `GOV-ING-003` | Mandatory | Force RTSP over TCP. | Client configuration test/log evidence shows TCP transport; UDP is not the default. | `RES` | Not started |
| `GOV-ING-004` | Mandatory | Use presentation timestamps (PTS) for video-derived timing, never frame-arrival wall time or reported FPS. | Timing unit tests include fast initial GOP replay and variable frame intervals. | `RES` | Not started |
| `GOV-ING-005` | Mandatory | Do not assume constant frame rate; tolerate inter-frame gaps. | Gap/variable-interval fixture does not crash, stall, or create impossible velocities. | `RES` | Not started |
| `GOV-ING-006` | Mandatory | Reconnect automatically with exponential backoff, starting around 2 seconds and capped around 30 seconds. | Feed restart test demonstrates bounded retries, recovery, and no tight loop. | `RES` | In progress — three layers now back off rather than tight-loop: the ML workers reconnect on stream drop (`multi-object-tracking/camera_feeds.py`, dozens of reconnects per run in the logs); the browser player detects a stalled feed and rebuilds against a fresh gateway session with 2s→30s backoff (`frontend-v2/src/hooks/useHlsPlayer.js`); and the analytics supervisor backs off 10s→300s on a worker that dies soon after launch, instead of respawning it every tick (`backend/app/routers/analytics.py`, verified during a live gateway outage on 2026-08-30). Gap: no automated feed-restart test — all three were exercised against real sandbox failures, not a reproducible fixture. |
| `GOV-ING-007` | Mandatory | Treat expected join-time H.264/H.265 decoder warnings as non-fatal until a usable keyframe arrives. Messages such as `Error constructing the frame RPS` or `Could not find ref with POC` may self-correct. | Test/log policy distinguishes recoverable join warnings from terminal failures and still enforces a bounded startup deadline. | `RES` | Not started |
| `GOV-ING-008` | Mandatory | Support mixed H.264/H.265 streams, resolutions, frame rates, and bitrates. | Matrix test covers both codecs and at least two resolutions; batching normalises inputs safely. | `RES` | Not started |
| `GOV-ING-009` | Mandatory | Recover state safely across hard scene discontinuities when a simulated feed loops. | Tracker/re-identification reset policy is tested at a synthetic discontinuity. | `RES` | Not started |
| `GOV-ING-010` | Mandatory | Consume live streams; do not depend on downloading footage copies. The `/stream/<id>` browser fallback serves range requests and a plain `curl`/`wget` may produce a misleading partial file. | Demo and tests use live/protocol-compatible capture; no media-download dependency or “download then analyse” fallback exists. | `RES` | Not started |
| `GOV-ING-011` | Mandatory | Treat the gateway as consume-only: do not publish streams or call control APIs. | Connector exposes read-only capabilities and integration tests do not make mutating gateway calls. | `RES` | Not started |
| `GOV-ING-012` | Mandatory | Pace load and connect only to cameras actively processed. Each connected client receives its own stream copy, so duplicate consumers directly increase gateway and network load. | Worker scheduler enforces configured concurrency, reuses an internal capture where appropriate, releases inactive captures, and reports active-client bandwidth. | `RES` | In progress — worker side: `max_concurrent_analytics_workers` caps concurrent ANPR/person workers (`backend/app/config.py`, `backend/app/routers/analytics.py`'s supervisor). Browser side: the Live view caps concurrent `hls.js` players at 9, mounting/unmounting them as tiles enter/leave the viewport (`IntersectionObserver`, verified live by scrolling). Gap: no active-client bandwidth reporting on either side. |
| `GOV-ING-013` | Mandatory | Diagnose feed issues with camera ID, exact URL, client/version, UTC timestamp, client error, and catalogue live status. Exact URLs may be shared only through the approved private support channel; repository evidence and ordinary logs must redact sensitive URL material. | Private support-bundle procedure preserves the exact URL while public/test evidence proves redaction. | `RES` | Not started |
| `GOV-ING-014` | Mandatory | Treat the sandbox as simulated-live, repeatable footage rather than production CCTV: roughly 12 hours per source camera from 30+ cameras across five departments may be exposed as approximately 50 live-simulated feeds. | Test plan distinguishes source dataset facts from current catalogue size and never assumes the count is fixed. | `FAQ`, `RES` | Not started |
| `GOV-ING-015` | Mandatory | Preserve the sandbox's real-time transport semantics: one second of video takes one second to arrive, PTS is monotonic within a stream epoch, and clients cannot seek, byte-range fetch a complete recording, or run ahead of real time. | Protocol-compatible test verifies real-time pacing, rejects seek/download assumptions, and starts a new stream epoch when reconnect/loop discontinuity makes prior timing state unsafe. | `RES` | Not started |

## G. Security, privacy, reliability, and operability

| ID | Priority | Requirement | Acceptance check / evidence | Source | Status |
|---|---|---|---|---|---|
| `GOV-NFR-001` | Mandatory | Enforce department-aware role-based access control and least privilege. | Authorisation tests cover viewer, operator, investigator, maintainer, and administrator boundaries or the accepted role set. | `PS`, `FAQ` | Not started |
| `GOV-NFR-002` | Mandatory | Protect feeds, watchlists, observations, credentials, and alert data in transit and at rest. | TLS/deployment design, secret handling, storage encryption, and log-redaction checks are documented. | `PS` | Not started |
| `GOV-NFR-003` | Mandatory | Maintain auditable access and change history. | Security-relevant reads/actions and metadata changes record actor, time, action, target, and result. | `PS`, `FAQ` | Not started |
| `GOV-NFR-004` | Mandatory | Segment camera/media networks from public and operator-facing services. | Deployment diagram defines trust zones and controlled ingress/egress. | `PS` | Not started |
| `GOV-NFR-005` | Mandatory | Apply data minimisation, purpose limitation, and configurable retention to sensitive records and evidence. | Data inventory and retention table exist; synthetic data is the default for development. | Derived from official privacy/security expectations | Not started |
| `GOV-NFR-006` | Mandatory | Provide health checks, monitoring, structured logs, and failure visibility. | Readiness/liveness checks and dashboard/log examples cover catalogue, feeds, inference, database, and alert delivery. | `PS`, `FAQ` | Not started |
| `GOV-NFR-007` | Mandatory | Support high availability, backup, and disaster recovery in the statewide design. | HLD defines RPO/RTO assumptions, replication, backups, failover, and restore testing; Phase 1 scope is explicit. | `PS`, `FAQ` | Not started |
| `TEAM-NFR-001` | Selected | Target alert visibility within 5 seconds of a usable matching observation in the Phase 1 demo. | Measured p50/p95 from a repeatable test; threshold may be revised by accepted ADR. | Team proposal | Not started |
| `TEAM-NFR-002` | Selected | Make all services reproducible from a clean clone with pinned dependencies and one documented local startup path. | A teammate succeeds on a second machine using only repository instructions and approved secrets. | Team proposal | Not started |

## H. Scaling and statewide rollout requirements

| ID | Priority | Requirement | Acceptance check / evidence | Source | Status |
|---|---|---|---|---|---|
| `GOV-SCALE-001` | Mandatory | Present a credible secure path to approximately 80,000 cameras. | Numbers-backed scale document states workload assumptions and identifies what is built versus proposed. | `PS`, `FAQ` | Not started |
| `GOV-SCALE-002` | Mandatory | Size central, regional, and edge compute, including GPU/accelerator requirements. | Capacity model covers streams per worker/GPU, regional partitioning, headroom, and failure domains. | `PS`, `FAQ` | Not started |
| `GOV-SCALE-003` | Mandatory | Estimate network bandwidth and provide low-bandwidth strategies. | Model covers bitrate ranges, concurrent streams, metadata-first processing, selective retrieval, and degraded links. | `PS`, `FAQ` | Not started |
| `GOV-SCALE-004` | Mandatory | Define hot, warm, and cold storage assumptions based on retention. | Storage calculator states codec/bitrate, retention, replication, evidence-clip policy, and monthly growth. | `PS`, `FAQ` | Not started |
| `GOV-SCALE-005` | Mandatory | Define load balancing, horizontal scaling, monitoring, logging, and health checks. | Deployment architecture identifies partition keys, autoscaling signals, backpressure, and observability. | `PS`, `FAQ` | Not started |
| `GOV-SCALE-006` | Mandatory | Define high availability, backup, disaster recovery, and cybersecurity controls. | Failure scenarios and recovery objectives are documented and tied to components. | `PS`, `FAQ` | Not started |
| `GOV-SCALE-007` | Mandatory | Provide phased statewide rollout and estimated implementation/operational costs. | Rollout waves, dependencies, staffing, major cost drivers, and ranges are documented. | `PS`, `FAQ` | Not started |

## I. Submission deliverables

| ID | Priority | Requirement | Acceptance check / evidence | Source | Status |
|---|---|---|---|---|---|
| `GOV-SUB-001` | Mandatory | Submit a Solution Presentation in PPT or PDF. | Final file opens correctly and covers model justification, objectives, innovations, architecture/workflow, analytics, watchlist alerts, stack, security, interoperability, scale, deployment, and operational impact. | `PS`, `FAQ` | Not started |
| `GOV-SUB-002` | Mandatory | Submit a Technical Proposal / HLD. | HLD covers component interactions, heterogeneous integration, dispersed stream processing, analytics, watchlists, alerts, deployment, performance, security, scale, and department prerequisites. | `PS`, `FAQ` | Not started |
| `GOV-SUB-003` | Mandatory | Submit a 2-3 minute own-feed screen recording of functioning software. | Video shows feed onboarding/processing, analytics, watchlist correlation, and automatic alert visualisation on a real backend. | `PS`, `FAQ` | Not started |
| `GOV-SUB-004` | Mandatory | Mock-ups, animations, simulated interfaces, or concept-only videos are not acceptable demonstrations. | Demo script includes failure-safe live checks and no pre-rendered UI masquerading as the system. | `PS`, `FAQ` | Not started |
| `GOV-SUB-005` | Mandatory | Demonstrate onboarding, viewing, and analytics on government-provided feed(s). | Screen recording and run log show the official feed path and analytics output. | `PS`, `FAQ` | Not started |
| `GOV-SUB-006` | Mandatory | Submit an output report showing detected vehicles/plates with timestamps for the government-feed demo. | Machine-readable export and human-readable report agree with stored observations. | `PS`, `FAQ` | Not started |
| `GOV-SUB-007` | Mandatory | Share final artifacts through accepted accessible links. | Unlisted YouTube and/or viewer-enabled Drive/OneDrive links are checked in a signed-out/private session. | `PS`, `FAQ` | Not started |
| `GOV-SUB-008` | Optional | Provide a hosted platform URL with test credentials and/or a GitHub/GitLab repository link. | Access is time-bounded, least-privilege, tested, and documented without committing credentials. | `PS`, `FAQ` | Not started |
| `GOV-SUB-009` | Mandatory | Keep every document, video, report, link, credential, and technical claim complete, accessible, and mutually consistent. | Final submission audit passes using a single manifest and two-person review. | `PS`, `FAQ` | Not started |

## J. Evaluation and bonus alignment

| ID | Priority | Requirement | Acceptance check / evidence | Source | Status |
|---|---|---|---|---|---|
| `GOV-EVAL-001` | Mandatory | Pass the government-feed onboarding and analytics test case. | Checkpoint C6 evidence pack. | `PS`, `FAQ` | Not started |
| `GOV-EVAL-002` | Mandatory | Present a clear problem understanding, model choice, and justification. | Presentation review rubric passes. | `PS`, `FAQ` | Not started |
| `GOV-EVAL-003` | Mandatory | Demonstrate technically sound, feasible, secure, interoperable architecture. | HLD review rubric passes with no unresolved critical risk. | `PS`, `FAQ` | Not started |
| `GOV-EVAL-004` | Mandatory | Demonstrate mature working software on own and government feeds. | Both demo scripts pass twice from a clean deployment. | `PS`, `FAQ` | Not started |
| `GOV-EVAL-005` | Mandatory | Produce useful analytics, timestamps, and output reports. | Accuracy/error analysis and report reconciliation are included. | `PS`, `FAQ` | Not started |
| `GOV-EVAL-006` | Mandatory | Show approximately 80,000-camera scalability and PoC readiness. | Scale/cost plan and on-site runbook are review-ready. | `PS`, `FAQ` | Not started |
| `GOV-EVAL-007` | Mandatory | Submit a complete and consistent package. | `GOV-SUB-009` is Done. | `PS`, `FAQ` | Not started |
| `GOV-BONUS-001` | Bonus | Demonstrate advanced cross-camera correlation beyond basic ordered plate observations. | Measurable multi-camera identity or route improvement without compromising mandatory flow. | `PS`, `FAQ` | Not started |
| `GOV-BONUS-002` | Bonus | Demonstrate valuable edge processing or low-connectivity operation. | Controlled degraded-network demo and resource measurements. | `PS`, `FAQ` | Not started |
| `GOV-BONUS-003` | Bonus | Demonstrate enhanced security, privacy, auditability, dashboards, alerts, health monitoring, or integration-ready APIs. | Feature is functional and evidence-backed. Bonus work never substitutes for a mandatory gap. | `PS`, `FAQ` | Not started |

## Traceability rules

For every completed requirement, replace the status and add evidence links in this format:

```text
Code: src/path/file.py:line
Test: tests/path/test_file.py::test_name
Demo: artifacts/public/checkpoint-c4/README.md
Docs: docs/architecture.md#section
PR: #123
```

Evidence must be reproducible and must not contain credentials, private feed URLs, personal data, or unauthorised footage.
