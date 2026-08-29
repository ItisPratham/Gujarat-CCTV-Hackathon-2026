# Project State

Last updated: 2026-08-30

This is the smallest canonical snapshot of the project. Update it in any PR that changes priorities, architecture status, milestone status, or known risks. It should describe merged reality on `main`, not unmerged aspirations.

## Status

- Phase: Model 1 complete; Model 2 vertical slice complete (live camera → ANPR observation → watchlist match → alert); Model 2 operator console (React UI) complete — Live grid/focus, Alerts, Journey, Watchlist, and the ported registry all shipped and verified against the live sandbox at `frontend-v2/`.
- Repository branch: `main`
- Application code: `backend/` (FastAPI + Postgres/PostGIS), `frontend-v2/` (React 19 + Vite operator console — the active UI), `frontend/` (vanilla Model 1 UI, kept reachable at `/legacy` as a fallback), and `multi-object-tracking/` (YOLO11+ByteTrack+fast-alpr ANPR worker + person-counting worker, own `.venv` — a teammate's existing code, now wired to the registry via `POST /api/sightings` and `POST /api/analytics/counts`)
- Demo status: runnable locally — see `backend/README.md`; all ~30 sandbox cameras onboarded/probed/surveyed/geocoded; the console's Live view plays real browser video for every HLS-capable camera through `backend/app/routers/hls_proxy.py` (needed because the sandbox gateway sends a malformed duplicate `Access-Control-Allow-Origin` header that every CORS-enforcing browser rejects directly); `backend/scripts/smoke_test.py` covers every core Model 1 + Model 2 endpoint (12/12 passing)
- Official submission deadline: 2026-09-07
- Grand Finale dates: 2026-09-10 to 2026-09-11

## Current objective

Agree on the smallest end-to-end architecture and produce a reproducible vertical slice that consumes one catalogue-discovered stream, creates a timestamped ANPR observation, matches it against a watchlist, generates one alert, and displays the observation on a GIS view.

## Architecture status

Proposed, not accepted: Model 1 + Model 2 for the Phase 1 implementation, using an adapter boundary and metadata-first processing so the design can evolve toward federation and regional/edge deployment.

Decision record: [docs/decisions/0001-proposed-integration-shape.md](docs/decisions/0001-proposed-integration-shape.md)

## Open decisions

| Decision | Owner | Due | Status |
|---|---|---:|---|
| Confirm participant eligibility category and registration status | Team | 2026-08-28 | Open |
| Accept or revise the proposed integration shape | Team | 2026-08-29 | Open |
| Select implementation stack and lock versions | Team | 2026-08-29 | Open |
| Confirm access to the authenticated sandbox catalogue and feeds | Team | 2026-08-29 | Partial: catalogue sync works without a bearer token (30 cameras). RTSP (port 8554) is blocked on this network — confirmed by repeated stream-probe runs; HLS fallback works and was used for all successful probes/captures (~19-27 of 30 cameras per run, varying with sandbox-side flakiness). Participant-portal access remains unconfirmed. |
| Select ANPR baseline and representative watchlist schema | Team | 2026-08-29 | Resolved: YOLO11n + ByteTrack + fast-alpr (`multi-object-tracking/`), `watchlist_entries` table (flat, no separate `watchlists` grouping — see `docs/model2-build-spec.md`). |
| Assign the three work lanes and reviewers | Team | 2026-08-29 | Open |
| Select repository/source-code licence before publication | Team | 2026-08-30 | Open |

## Progress

| Area | State | Evidence |
|---|---|---|
| Requirements ledger | Ready for review | `docs/requirements.md` |
| Architecture proposal | Ready for review | `docs/architecture.md` |
| Cross-agent context protocol | Ready for review | `docs/context-management.md` |
| Camera registry and GIS | Ready for review | `docs/model1-build-spec.md`, `backend/`, `frontend/` — see `docs/requirements.md` §C for per-requirement evidence |
| Stream ingestion | Ready for review | `multi-object-tracking/camera_feeds.py` (live HLS reader + PTS anchoring); reused by `observation_worker.py` |
| ANPR and observations | Ready for review | `multi-object-tracking/observation_worker.py`, `backend/app/routers/sightings.py`; verified live (camera 21, plate `RJ19GF3861`) — see `docs/model2-build-spec.md` |
| Watchlist matching and alerts | Ready for review | `backend/app/routers/watchlist.py`, `backend/app/routers/alerts.py`; match+dedup verified live and via direct API — see `docs/requirements.md` §E for gaps (no confidence threshold, no evidence reference, no actor/audit trail) |
| Cross-camera journey | Ready for review | `frontend-v2/src/views/Journey/` — search, timeline, route map, CSV export; `GET /api/vehicles/{plate}/journey` |
| Dashboard / operator console | Ready for review | `frontend-v2/` — Live (grid+focus, cap-9 concurrency, ANPR/person toggle), Alerts, Journey, Watchlist, Registry; see `docs/model2-ui-build-spec.md` |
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

## Next checkpoint

Checkpoint C1 - architecture and contract freeze. Exit criteria are in [docs/checkpoints.md](docs/checkpoints.md).
