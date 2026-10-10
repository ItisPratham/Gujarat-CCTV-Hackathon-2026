# C3 ledger gap fixes — 2026-10-10

## Scope

Supports the 2026-10-10 notes on `GOV-M1-002`, `GOV-M1-003`, `GOV-M1-006`,
`GOV-M1-007` and `GOV-M2-003`, and through that last row the adapter notes on
`GOV-CORE-001` and `GOV-CORE-004`. A static audit
that morning compared the ledger with the code. Two sets of fixes followed, and
the ledger was then corrected to match what the code does.

- Base revision: `e48ee40`, with the fixes and this note uncommitted in the
  working tree when the commands ran
- Database: local PostgreSQL/PostGIS, migrated to head (`202610102000` in the
  first fix session, `202610102100` in the second)
- Credentials and worker token: local environment values, not retained here or in Git
- Camera, account, source and watchlist rows created by the scripts: synthetic,
  and removed by the scripts. Audit events are append-only and stay.
- ML and live-stream paths: not run

The commands below were run by the two fix sessions and reported to the ledger
edit. The ledger edit re-ran only `gap_analysis_validation_test.py` and read
the code for everything else it wrote.

## What changed

- Migration `202610102000`: `cameras.installed_on` (nullable date) and the
  statement trigger `trg_audit_events_no_truncate`, which rejects `TRUNCATE`
  on `audit_events`.
- Registry: `installed_on` on create, update, CSV import and CSV/JSON export.
  A latitude outside -90..90, a longitude outside -180..180, a negative
  `retention_days`, or an install date more than one day ahead of UTC today
  gets `422`, or a row error in CSV. The API enforces these bounds; the table
  has no CHECK constraint for them.
- Audit: `catalogue.synced` on `POST /api/sync` and `catalogue_source.synced`
  on a per-source sync, for success and for a `502`. A failure event stores
  only the exception class. `camera.bulk_updated` lists the created and
  updated camera ids.
- Gap report: a `scope` block, an `ageing` block (threshold seven years, with
  an age-unknown list), and matching HTML/PDF sections.
- Bulk CSV: each result carries `row`, the CSV line number with the header as
  line 1.
- Migration `202610102100`: a second catalogue adapter, `gov_feed`, beside
  `sentinel_default`, with two synthetic fixtures
  (`backend/fixtures/catalogue_sentinel_default.json`,
  `backend/fixtures/catalogue_gov_feed.json`).
- `frontend-v3`: an Unknown option in the map's live-status filter, a dialog
  listing failed CSV rows, an optional "Installed on" input in the create and
  edit forms and the map popup, and `gov_feed` in the Admin adapter select.

## Commands

```bash
cd backend
.venv/bin/alembic upgrade head
.venv/bin/alembic downgrade -1
.venv/bin/alembic upgrade head
.venv/bin/python scripts/seed_synthetic_demo.py
.venv/bin/python scripts/seed_synthetic_demo.py --verify

# With the backend running on the same local environment values:
.venv/bin/python scripts/smoke_test.py
.venv/bin/python scripts/rbac_smoke_test.py
.venv/bin/python scripts/catalogue_two_sources_test.py

# Offline, no database or backend:
.venv/bin/python scripts/gap_analysis_validation_test.py
.venv/bin/python scripts/camera_properties_test.py

cd ../frontend-v3
npm run lint
npm run build
```

## Result

| Command | Result |
|---|---|
| `alembic upgrade head` / `downgrade -1` / `upgrade head` | Passed, once after each migration was added |
| `scripts/seed_synthetic_demo.py` and `--verify` | Passed |
| `scripts/smoke_test.py` | 13/13 checks passed, in both fix sessions |
| `scripts/rbac_smoke_test.py` | PASS, in both fix sessions |
| `scripts/catalogue_two_sources_test.py` | 3/3 passed |
| `scripts/gap_analysis_validation_test.py` | PASS |
| `scripts/camera_properties_test.py` | PASS |
| `npm run lint` | Exit 0, with the repository's existing warnings |
| `npm run build` | Passed |

What the passing checks cover:

- General smoke: the install date is stored and exported, the four
  out-of-range values get `422`, the bulk audit event lists the created and
  updated ids, and the gap report returns `scope` and `ageing`. The catalogue
  sync check contacted the configured sandbox, fetched 30 entries, and found
  the matching `catalogue.synced` success event.
- RBAC smoke: a department-scoped viewer's gap report names only that
  viewer's department in `scope`, and a direct `TRUNCATE audit_events` is
  rejected.
- Two-source test: a stub on 127.0.0.1 serves both fixtures. One source per
  adapter is registered and synced through the API. `GET /api/cameras`
  returns four cameras under two distinct `source_id`s with the fields each
  format gives. `gov_feed` without an http(s) `browser_base_url` gets `422`,
  and a failing source sync leaves a `catalogue_source.synced` failure event.

## Boundary

- The `POST /api/sync` failure event was checked only in-process with a
  stubbed sync. No real `502` was observed.
- Nothing in `frontend-v3` was opened in a browser: not the install date
  input, the Unknown filter, the import error dialog, or the Admin adapter
  form.
- The two-source test shows two catalogue formats feeding one registry and
  one camera list. It opens no stream and proves no playback. `gov_feed`
  cameras are HLS-only, neither adapter is a vendor VMS connector, and stream
  transport is still RTSP and HLS.
- The downgrade of `202610102100` was not tried with a `gov_feed` source
  present; it is written to fail in that case.
- No JSON/HTML/PDF sample of the gap report with the ageing section was
  recorded from the committed fixture. In the real registry nearly every
  camera is age unknown until install dates are entered.
- Known defect, not fixed: `PUT /api/catalogue-sources/{id}` answers `500`
  on an invalid `base_url`.
- Same-host runs on uncommitted changes. A teammate has not reproduced them.
