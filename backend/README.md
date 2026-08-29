# Sentinel Model 1 backend

FastAPI + PostgreSQL/PostGIS implementation of the camera registry and onboarding pipeline described in [../docs/model1-build-spec.md](../docs/model1-build-spec.md).

## Prerequisites

- Python 3.13
- PostgreSQL 17 with the PostGIS extension available (on macOS: `brew install postgresql@17 postgis`)
- `ffmpeg`/`ffprobe` on `PATH` (on macOS: `brew install ffmpeg`)
- On macOS, WeasyPrint (used for the gap-analysis PDF export) needs Homebrew's native libs on the dynamic loader path: run the server with `DYLD_LIBRARY_PATH=/opt/homebrew/lib`.

## Setup

```bash
# from the repository root
python3.13 -m venv .venv
.venv/bin/pip install -r backend/requirements.txt

# start Postgres and create the database once
brew services start postgresql@17
createdb sentinel
psql -d sentinel -c "CREATE EXTENSION IF NOT EXISTS postgis;"

cd backend
cp .env.example .env   # edit DATABASE_URL/SYNC_DATABASE_URL if your local user/socket differs
../.venv/bin/alembic upgrade head
```

## Run

```bash
cd backend
DYLD_LIBRARY_PATH="/opt/homebrew/lib" ../.venv/bin/uvicorn app.main:app --reload --port 8000
```

- UI: http://127.0.0.1:8000/
- API docs (OpenAPI): http://127.0.0.1:8000/docs
- Health check: http://127.0.0.1:8000/api/health

`DYLD_LIBRARY_PATH` is only needed on macOS/Homebrew for WeasyPrint's native libs (cairo/pango/gdk-pixbuf); it's a no-op elsewhere.

## Running the onboarding pipeline

Each stage is idempotent and independently re-runnable, matching the build spec:

```bash
curl -X POST http://127.0.0.1:8000/api/sync              # Stage 1: catalogue sync
curl -X POST http://127.0.0.1:8000/api/probe              # Stage 2: stream probe (all cameras)
curl -X POST http://127.0.0.1:8000/api/survey/capture      # Stage 3: one survey still per camera
curl -X POST http://127.0.0.1:8000/api/geocode             # Stage 4: geocode ungeocoded cameras
```

Append `?camera_id=<id>` to re-run any stage against a single camera. `/api/geocode` also accepts `?force=true` to re-geocode cameras that already have a result.

Stage 2/3 hit the live sandbox per camera (RTSP with a TCP-forced timeout, falling back to HLS) and can take 20-30s per camera when RTSP is blocked on your network -- probing all ~30 cameras can take several minutes.

Stage 3 (`anpr_viable` / `anpr_notes`) and department/ownership/type/connectivity/storage/retention are then set per camera through the UI edit form, the `PUT /api/cameras/:id` endpoint, or a CSV bulk import (`POST /api/cameras/bulk`) -- there is no automated ANPR-viability judgement, per the build spec.

## Migrations

```bash
cd backend
../.venv/bin/alembic revision -m "description"   # new migration
../.venv/bin/alembic upgrade head                 # apply
../.venv/bin/alembic downgrade -1                  # roll back one
```

## Tests

`scripts/smoke_test.py` exercises every core feature end-to-end against a running backend: camera CRUD/bulk-import/sync, gap-analysis export, watchlist CRUD/bulk-import, sighting ingestion → watchlist match → alert → dedup → acknowledge/resolve. All test data is self-cleaning (`SMOKETEST`-prefixed, deleted afterward) and never touches real registry rows.

```bash
cd backend
../.venv/bin/python scripts/smoke_test.py                        # fast tests only (~10s, no live camera needed)
../.venv/bin/python scripts/smoke_test.py --live                 # + starts a real analytics worker against a live camera
../.venv/bin/python scripts/smoke_test.py --live --camera-id 10  # pin a camera instead of auto-probing
```

The `--live` test probes for a currently-reachable camera rather than assuming a fixed id — sandbox camera availability is intermittent (a camera can time out on one run and work minutes later), so it reports a mechanical pass (worker connected, stopped cleanly) separately from a full pass (a plate was actually confirmed, which depends on real traffic being in frame during the run).

No other automated tests exist yet.
