# Project State

Last updated: 2026-08-28

This is the smallest canonical snapshot of the project. Update it in any PR that changes priorities, architecture status, milestone status, or known risks. It should describe merged reality on `main`, not unmerged aspirations.

## Status

- Phase: documentation baseline ready for human review
- Repository branch: `main`
- Application code: not started
- Demo status: not runnable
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
| Confirm access to the authenticated sandbox catalogue and feeds | Team | 2026-08-29 | Partial: a direct catalogue request returned 30 entries without a bearer token; participant-portal access and RTSP connectivity remain unconfirmed. |
| Select ANPR baseline and representative watchlist schema | Team | 2026-08-29 | Open |
| Assign the three work lanes and reviewers | Team | 2026-08-29 | Open |
| Select repository/source-code licence before publication | Team | 2026-08-30 | Open |

## Progress

| Area | State | Evidence |
|---|---|---|
| Requirements ledger | Ready for review | `docs/requirements.md` |
| Architecture proposal | Ready for review | `docs/architecture.md` |
| Cross-agent context protocol | Ready for review | `docs/context-management.md` |
| Camera registry and GIS | Not started | - |
| Stream ingestion | Not started | - |
| ANPR and observations | Not started | - |
| Watchlist matching and alerts | Not started | - |
| Cross-camera journey | Not started | - |
| Dashboard | Not started | - |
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
