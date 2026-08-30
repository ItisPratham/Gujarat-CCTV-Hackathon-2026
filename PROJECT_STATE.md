# Project State

Last updated: 2026-08-31 (WebRTC/WHEP low-latency preview via a local MediaMTX relay)

This is the smallest canonical snapshot of the project. Update it in any PR that changes priorities, architecture status, milestone status, or known risks. It should describe merged reality on `main`, not unmerged aspirations.

## Status

- Phase: Model 1 core implementation, the Model 2 vertical slice, department-scoped demo RBAC, the operator-console redesign, and an offline forensic-search feature (Investigate, vehicle/Phase 1) are merged; mandatory checkpoints remain incomplete. Registry/onboarding/GIS/reporting basics and authenticated React operator flows exist on `main`; requirement-ledger gaps remain the source of truth.
- Repository branch: `main`
- Application code: `backend/` (FastAPI + Postgres/PostGIS; also spawns a local `mediamtx` relay process for WebRTC/WHEP preview — see below), `frontend-v2/` (React 19 + Vite authenticated operator console — the only served UI), `frontend/` (unserved vanilla migration reference), and `multi-object-tracking/` (YOLO11+ByteTrack+fast-alpr ANPR worker + person-counting worker + offline recording-ingest worker, own `.venv` — a teammate's existing code, now wired to the registry via worker-authenticated `POST /api/sightings`, `POST /api/analytics/counts`, and the `/api/investigate/runs/*` chunk/heartbeat/complete callbacks)
- New local system dependency: `mediamtx` (`brew install mediamtx` on macOS), used only for the WebRTC/WHEP relay below; its absence is non-fatal, the backend logs a warning and every camera stays previewable over HLS.
- Demo status: runnable instructions, an authenticated general smoke script, and a focused RBAC smoke script exist. `artifacts/public/checkpoint-c3/rbac-smoke-2026-08-30.md` records a historical branch run where the role/grant test passed and the general non-live API suite passed 11/11 with catalogue sync skipped on an upstream 502. On current `main`, migrations are at head and frontend lint/build complete with warnings, but the RBAC script now fails at its final audit assertion because `/api/admin/audit-events` became paginated while the script still expects a list. Current-revision RBAC evidence, a teammate clean-clone rehearsal, and live/ML evidence remain outstanding.
- Official submission deadline: 2026-09-07
- Grand Finale dates: 2026-09-10 to 2026-09-11

## Current objective

Close the remaining mandatory Model 1 and reliability gaps and reproduce the non-ML application from a clean clone. The next smallest Model 1 work is health and maintenance history, registry search/export, complete audit coverage, and the missing camera-type/coverage GIS layers.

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
| Camera registry and GIS | In progress | `docs/model1-build-spec.md`, `backend/`, `frontend-v2/` — department RBAC and state-change audit exist; missing type/coverage layers, health history, registry search/export, and complete audit coverage |
| Stream ingestion | In progress | `multi-object-tracking/camera_feeds.py`; several `GOV-ING-*` fixture/reliability checks remain incomplete |
| ANPR and observations | In progress | Worker and ingestion code exist; evidence reference, accuracy limits, deterministic timing fixtures, and reproducible ML lock remain gaps |
| Watchlist matching and alerts | In progress | CRUD, matching, dedup, and operator-authorised/audited acknowledge/resolve exist; confidence policy and evidence references remain gaps |
| Cross-camera journey | In progress | Route map, timeline, and CSV exist; evidence links, department search, ambiguity handling, and reconciliation evidence remain gaps |
| Dashboard / operator console | In progress | `frontend-v2/` implements the merged authenticated main/admin redesign with role-aware controls; current lint/build complete with warnings, but the RBAC smoke regression, redacted browser evidence, and teammate reproduction remain open |
| WebRTC/WHEP low-latency preview (`GOV-ING-002`) | In progress | The catalogue's own `webrtc_url` and raw RTSP both time out before negotiation on this network, so the Live view's focused-camera preview is served instead by a local MediaMTX relay: ffmpeg pulls the already-working `hls_url` and republishes it as RTSP into MediaMTX, which serves real WHEP back out (`backend/app/pipeline/webrtc_relay.py`, `backend/app/routers/webrtc.py`). The signaling and RBAC path is fully verified 2026-08-31 (offer/answer, session lifecycle, `connectionState` reaching `"connected"` with a real video track received). Open item: in this project's own sandboxed headless-Chromium test tool specifically, the connection then drops to `"disconnected"` after ~1-2s (looks like a loopback-UDP restriction of that sandbox, not a protocol defect -- see `docs/webrtc-relay-testing.md`); `useWebRtcPlayer.js` now falls back to HLS automatically when that happens, confirmed working, but a check against an ordinary desktop browser (not headless/sandboxed) is still needed before calling the low-latency path itself demo-proven rather than just protocol-proven. Known limitation, documented rather than solved: the negotiated media plane is not proxied and needs same-machine reachability. |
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

C1 is partially closed: ADR 0001 and the stack decision are accepted, while eligibility/access, contract freeze, team ownership, and a synthetic fixture remain open. The immediate implementation target is C3 - complete mandatory Model 1 gaps and create a reproducible evidence packet. Exit criteria are in [docs/checkpoints.md](docs/checkpoints.md).
