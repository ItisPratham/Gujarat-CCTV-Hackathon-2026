# Project State

Last updated: 2026-08-31 (RBAC, onboarding, CSV/JSON export, health/maintenance-history verification, database-enforced audit-row immutability, digest-verifiable audit export, and same-host Python 3.13 clean-clone rehearsal; GIS controls and named catalogue-source onboarding merged)

This is the smallest canonical snapshot of the project. Update it in any PR that changes priorities, architecture status, milestone status, or known risks. It should describe merged reality on `main`, not unmerged aspirations.

## Status

- Phase: Model 1 core implementation, the Model 2 vertical slice, department-scoped demo RBAC, the operator-console redesign, and an offline forensic-search feature (Investigate, vehicle/Phase 1) are merged; mandatory checkpoints remain incomplete. Registry/onboarding/GIS/reporting basics and authenticated React operator flows exist on `main`, with a slide-ready Model 1 + Model 2 evidence map; requirement-ledger gaps remain the source of truth.
- Repository branch: `main`
- Application code: `backend/` (FastAPI + Postgres/PostGIS), `frontend-v2/` (React 19 + Vite authenticated operator console — the only served UI), `frontend/` (unserved vanilla migration reference), and `multi-object-tracking/` (YOLO11+ByteTrack+fast-alpr ANPR worker + person-counting worker + offline recording-ingest worker, own `.venv` — a teammate's existing code, now wired to the registry via worker-authenticated `POST /api/sightings`, `POST /api/analytics/counts`, and the `/api/investigate/runs/*` chunk/heartbeat/complete callbacks)
- Demo status: runnable instructions and authenticated general/RBAC smoke scripts exist. On 2026-08-31 the general non-ML API suite passed 11/11 executed checks, including deterministic offline-health and maintenance-work-order lifecycle verification, CSV manual-camera creation/update/error handling, server-enforced search/type filtering, safe CSV/JSON export/audit, and gap-analysis JSON/HTML/PDF; catalogue sync skipped on an upstream 502. The RBAC suite passed its synthetic role/grant/audit workflow including viewer read-only and home-department-admin maintenance controls, direct database-audit update/delete rejection, and digest verification of the super-admin audit archive. A same-host clean clone on Python 3.13 passed migration, synthetic fixture, locked frontend install/lint/build, RBAC, and the 11/11 non-ML suite. A committed fixture seeds five safe metadata-only cameras and two clearly synthetic watchlist values without external access; its redacted gap report is recorded in `artifacts/public/checkpoint-c3/gap-analysis-synthetic-2026-08-31.md`. Candidate evidence is also recorded in `artifacts/public/checkpoint-c3/synthetic-fixture-2026-08-31.md`, `artifacts/public/checkpoint-c3/audit-immutability-2026-08-31.md`, `artifacts/public/checkpoint-c3/audit-export-2026-08-31.md`, `artifacts/public/checkpoint-c3/clean-clone-2026-08-31.md`, and linked C3 artifacts. A teammate second-machine review, redacted browser evidence, placement in external immutable audit retention, and live/ML evidence remain outstanding.
- Official submission deadline: 2026-09-07
- Grand Finale dates: 2026-09-10 to 2026-09-11

## Current objective

Close the remaining mandatory Model 1 and reliability gaps and reproduce the non-ML application from a clean clone. The next smallest Model 1 work is placement of the digest-verifiable audit archive in an approved immutable retention destination and redacted browser evidence for the GIS controls.

## Architecture status

Accepted for Phase 1: Model 1 + Model 2 using an adapter boundary, a metadata-first modular monolith, and independent media/analytics workers. This decision does not waive incomplete mandatory requirements.

Decision records: [ADR 0001](docs/decisions/0001-proposed-integration-shape.md), [ADR 0002](docs/decisions/0002-phase-1-implementation-stack.md), and [ADR 0003](docs/decisions/0003-department-rbac.md).

## Open decisions

| Decision | Owner | Due | Status |
|---|---|---:|---|
| Confirm participant eligibility category and registration status | Team | 2026-08-28 | Open |
| Accept or revise the proposed integration shape | Team | 2026-08-29 | Resolved: ADR 0001 accepted 2026-08-30. |
| Select implementation stack and lock versions | Team | 2026-08-29 | Resolved for the application stack in ADR 0002. Remaining gap: native/demo-machine versions and the ML environment are not fully locked. |
| Confirm access to the authenticated sandbox catalogue and feeds | Team | 2026-08-29 | Partial: prior local runs reported an unauthenticated 30-entry catalogue, blocked RTSP from that network, and variable HLS success. No redacted access/probe artifact is merged, and participant-portal access remains unconfirmed. |
| Select ANPR baseline and representative watchlist schema | Team | 2026-08-29 | Resolved: YOLO11 + ByteTrack + fast-alpr (`multi-object-tracking/`), `watchlist_entries` table (flat, no separate `watchlists` grouping — see `docs/model2-build-spec.md`). Reproducible ML locking remains open. |
| Assign the three work lanes and reviewers | Team | 2026-08-29 | Open |
| Select repository/source-code licence before publication | Team | 2026-08-30 | Open |

## Progress

| Area | State | Evidence |
|---|---|---|
| Requirements ledger | Ready for review | `docs/requirements.md` |
| Architecture decision | Ready for review | `docs/architecture.md`, ADR 0001, ADR 0002 |
| Cross-agent context protocol | Ready for review | `docs/context-management.md` |
| Camera registry and GIS | In progress | `docs/model1-build-spec.md`, `backend/`, `frontend-v2/` — manual, catalogue, and CSV create/update onboarding; text/type filtering; department-scoped CSV/JSON export; health-oriented GIS markers and opt-in indicative coverage rings; probe-derived health history and application-append-only maintenance work-order history; committed safe synthetic data; state-change/export/read/denial audit; a database trigger rejecting application-role audit updates/deletes; and a super-admin SHA-256-verifiable NDJSON archive exist. Missing GIS browser evidence and placement in external immutable audit retention. |
| Named catalogue-source onboarding (`GOV-CORE-004`) | In progress | A second, additive onboarding path alongside the original single-source sync (untouched): a super admin registers a named, credentialed catalogue source (`POST /api/catalogue-sources`), SSRF-hardened and adapter-validated, and triggers a read-only per-source sync with clear camera provenance (`source_id`, `src{id}-{raw_id}` ids). Backend + an Admin-panel UI section (`frontend-v2/src/views/Admin/AdminView.jsx`) both verified end to end 2026-08-31 (secret never returned, private-host rejection/override, insert-then-update idempotency, disappeared-camera detection, delete-blocked-with-cameras vs deactivate, legacy `/api/sync` unaffected). Only one adapter (`sentinel_default`) exists so far; a genuinely different catalogue schema would need a new registered adapter. |
| Stream ingestion | In progress | `multi-object-tracking/camera_feeds.py`; several `GOV-ING-*` fixture/reliability checks remain incomplete |
| ANPR and observations | In progress | Worker and ingestion code exist; evidence reference, accuracy limits, deterministic timing fixtures, and reproducible ML lock remain gaps |
| Watchlist matching and alerts | In progress | CRUD, matching, dedup, and operator-authorised/audited acknowledge/resolve exist; confidence policy and evidence references remain gaps |
| Cross-camera journey | In progress | Route map, timeline, and CSV exist; evidence links, department search, ambiguity handling, and reconciliation evidence remain gaps |
| Dashboard / operator console | In progress | `frontend-v2/` implements the merged authenticated main/admin redesign with role-aware controls; current RBAC API verification passes, but redacted browser evidence, a fresh post-Investigate lint/build record, and teammate reproduction remain open |
| Investigate (offline recorded-footage search) | In progress | Phase 1 (vehicle) end to end: upload → CFR-normalise → vehicle ingest → plate search (exact + fuzzy), department-scoped, audited, with an operator UI (`frontend-v2/src/views/Investigate/`) built against the redesign's certainty/token system — recordings list/upload, ingest run management, plate search results grid, and clip playback with a frame-accurate bounding-box overlay. `backend/scripts/investigate_smoke_test.py` 21/21 passing 2026-08-30; frontend walked manually end-to-end against real uploaded footage, no Playwright coverage yet. Person/embedding search, "more like this", and subject-linking UI (Phase 2) are not built — see `docs/investigate-testing.md` and `docs/api.md`'s Investigate section. |
| Scale, security, and cost narrative | Not started | - |
| Submission package | Not started | - |

Allowed states: `Not started`, `In progress`, `Blocked`, `Ready for review`, `Done`.

## Known risks

| Risk | Impact | Immediate mitigation |
|---|---|---|
| Very short delivery window | High | Build the vertical slice before parallel feature work. |
| Sandbox access or credentials unavailable | High | Confirm access immediately; maintain a local protocol-compatible test source. |
| Mixed codecs, resolutions, and variable timing | High | Treat the catalogue as the contract, force RTSP/TCP, use PTS, and test reconnects. |
| Duplicate stream consumers exhaust gateway/network capacity | High | Centralise capture ownership per active camera, cap concurrency, and measure per-client bandwidth. |
| ANPR accuracy degrades on real CCTV | High | Establish a measurable baseline early and retain confidence/evidence for review. |
| Cross-camera identity errors | High | Use plate-normalisation, confidence thresholds, deduplication, and auditable observations. |
| Scope expands toward a full statewide VMS | High | Keep Phase 1 metadata-first and document the scale path instead of overbuilding it. |
| Context diverges across machines or agents | Medium | Use repository state, ADRs, requirement IDs, and handoff packets; never rely on chat alone. |
| Secrets or government endpoints enter Git | High | Use environment variables and secret stores; redact logs and never commit credentials. |
| Demo authentication is not production identity | High | Keep credentials outside Git and the demo local/trusted; add authorised SSO/OIDC, MFA, rate limiting, CSRF hardening, and central secrets before hosting. Raw camera endpoints are no longer returned by camera responses. |
| Status claims outrun reproducible evidence | High | Keep requirements at `In progress` until a dated evidence packet and teammate clean-clone review exist. |

## Next checkpoint

C1 is partially closed: ADR 0001, the stack decision, and a safe synthetic fixture are merged, while eligibility/access, contract freeze, and team ownership remain open. The immediate implementation target is C3 - complete mandatory Model 1 gaps and create a reproducible evidence packet. Exit criteria are in [docs/checkpoints.md](docs/checkpoints.md).
