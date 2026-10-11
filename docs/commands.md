# Command reference

The commands that were run across the working sessions on this repo, pulled from the session history (about 4,700 unique shell commands) and checked against the current tree. Near-duplicates are collapsed into one form. A few commands come from READMEs or script headers and were never run in a session; each of those says so.

Conventions used below:

- Run commands from the repo root unless a block starts with `cd`.
- `<camera_id>`, `<user>`, `<password>`, `<token>`, `<gateway-host>` are placeholders. Real credentials, tokens and feed URLs are never written here. Keep them in your local env files.
- `<SCRATCH>` is any temporary directory outside the repo.
- Loopback addresses and ports are real and safe to copy.

Contents:

1. [Stream topology and ports](#stream-topology-and-ports)
2. [Backend](#backend)
3. [Frontends, demo video and submission tooling](#frontends-demo-video-and-submission-tooling)
4. [Bandwidth, network and stream testing](#bandwidth-network-and-stream-testing)
5. [Analytics workers](#analytics-workers)
6. [Recorded clips and footage prep](#recorded-clips-and-footage-prep)
7. [System tools and services](#system-tools-and-services)
8. [Environment and secret files](#environment-and-secret-files)
9. [Git workflow](#git-workflow)
10. [Repo-wide checks before a commit](#repo-wide-checks-before-a-commit)
11. [Diagnostics](#diagnostics)

## Stream topology and ports

How video moves through the system in government mode. Every command in the stream sections targets one of these hops.

| Hop | Transport | Address |
|---|---|---|
| Recorded clip to government relay | RTSP over TCP, stream copy, real time (`ffmpeg -re -stream_loop -1`) | `rtsp://127.0.0.1:8566/gov-camera-<camera_id>` |
| Government relay HLS output | HLS, 1-second segments | `http://127.0.0.1:8900/gov-camera-<camera_id>/index.m3u8` |
| Backend to main MediaMTX | RTSP over TCP, stream copy | pulls `127.0.0.1:8566`, publishes to `rtsp://127.0.0.1:8554/<camera_id>` |
| ANPR worker | RTSP over TCP | `rtsp://127.0.0.1:8554/<camera_id>` (or `8566` directly if the main MediaMTX is not running) |
| Browser, relay tile | WebRTC (WHEP) | `127.0.0.1:8889`, signalled through `POST /api/webrtc/<camera_id>/whep` on port 8000 |
| Browser, fallback tile | HLS through our proxy | `/api/hls/<camera_id>/…` on port 8000, which fetches from `127.0.0.1:8900` |

Control APIs: `127.0.0.1:10009` (government relay) and `127.0.0.1:9997` (main MediaMTX).

Everything is bound to loopback, so none of it is reachable from another machine.

Port summary:

| Port | Service |
|---|---|
| 8000 | FastAPI backend (API, WHEP signalling, HLS proxy, built frontend-v3) |
| 5174 | frontend-v3 dev server |
| 5175 | client dev server |
| 8554 | Main MediaMTX, RTSP |
| 8889 | Main MediaMTX, WebRTC (WHEP) |
| 9997 | Main MediaMTX, control API |
| 8566 | Government relay, RTSP |
| 8900 | Government relay, HLS |
| 10009 | Government relay, control API |

## Backend

In this section `<repo>` is the absolute repo path and `<os_user>` is your macOS account name.

### Python environment

Check that the system tools the backend shells out to are installed.

```bash
which mediamtx ffmpeg ffprobe python3.13; pg_isready
```

Create the backend virtualenv (README and CI use Python 3.13).

```bash
python3.13 -m venv backend/.venv
```

Install the pinned dependencies.

```bash
backend/.venv/bin/pip install -r backend/requirements.txt
```

Check which Python the venv was built with. On the owner's machine it is 3.10, where the full requirements install fails on the numpy pin.

```bash
backend/.venv/bin/python --version
```

On a 3.10 venv, install new pins one at a time instead of the whole file.

```bash
cd backend && .venv/bin/pip install pytest==8.3.4 pytest-asyncio==0.25.2
```

Create the local env file, then fill in database URLs, `SUPER_ADMIN_*` and `WORKER_API_TOKEN` by hand. Never commit it.

```bash
cd backend && cp .env.example .env
```

### PostgreSQL

Start the Homebrew Postgres service.

```bash
brew services start postgresql@17
```

Check that it accepts connections.

```bash
pg_isready
```

See whether the service is registered and running.

```bash
brew services list | grep -i postgres
```

Read the server log when it will not start.

```bash
tail -n 8 /opt/homebrew/var/log/postgresql@17.log
```

Create the development database (once).

```bash
createdb sentinel
```

Enable PostGIS in it (once per database).

```bash
psql -d sentinel -c "CREATE EXTENSION IF NOT EXISTS postgis;"
```

List the databases on the server.

```bash
psql -l -t | cut -d'|' -f1 | tr -d ' ' | grep -v '^$'
```

Apply all migrations. Set `PGUSER` when the shell has no `USER` (the preview launcher and some sandboxed shells), otherwise the driver logs in as `root` and fails with "role root does not exist".

```bash
cd backend && PGUSER=<os_user> .venv/bin/alembic upgrade head
```

Show the revision the database is on.

```bash
cd backend && .venv/bin/alembic current 2>/dev/null | tail -1
```

Show the newest revision in the code, to compare with `current`.

```bash
cd backend && .venv/bin/alembic heads
```

Roll back one migration.

```bash
cd backend && .venv/bin/alembic downgrade -1
```

Check that the models and the migrations agree.

```bash
cd backend && .venv/bin/alembic check
```

Create a new empty migration.

```bash
cd backend && .venv/bin/alembic revision -m "description"
```

Load the committed synthetic cameras and watchlist (`demo-cam-*` only, no stream URLs).

```bash
cd backend && .venv/bin/python scripts/seed_synthetic_demo.py
```

Check the seeded rows.

```bash
cd backend && .venv/bin/python scripts/seed_synthetic_demo.py --verify
```

Remove only the synthetic fixture rows.

```bash
cd backend && .venv/bin/python scripts/seed_synthetic_demo.py --reset
```

List the tables.

```bash
PGUSER=<os_user> psql -d sentinel -At -c "\dt" | cut -d'|' -f2 | tr '\n' ' '
```

Run a one-off count. `-At` gives bare values, and several `-c` flags run in one call.

```bash
PGUSER=<os_user> psql -d sentinel -At -c "select 'total', count(*) from cameras" -c "select 'manual', count(*) from cameras where camera_id like 'manual-%'"
```

Summarise audit events by action.

```bash
PGUSER=<os_user> psql -d sentinel -At -c "select action, count(*) from audit_events group by 1 order by 1"
```

List the triggers (the audit table's immutability triggers show up here).

```bash
PGUSER=<os_user> psql -d sentinel -c "select tgname, tgrelid::regclass from pg_trigger where not tgisinternal"
```

Build a throwaway database for a clean test run, leaving `sentinel` untouched.

```bash
dropdb --if-exists sentinel_ci && createdb sentinel_ci && psql -q -d sentinel_ci -c "CREATE EXTENSION IF NOT EXISTS postgis;"
```

Drop it afterwards.

```bash
dropdb --if-exists sentinel_ci
```

Start a private Postgres cluster on port 55432 when the Homebrew service must not be touched. `--locale=C` avoids a locale failure in `initdb`, and TCP on loopback with no unix socket avoids the socket path length limit under a deep scratch folder.

```bash
S=<SCRATCH>; B=/opt/homebrew/opt/postgresql@17/bin; export LC_ALL=C; $B/initdb -D $S/pg -U sentinel --auth=trust -E UTF8 --locale=C >/dev/null && $B/pg_ctl -D $S/pg -o "-p 55432 -c listen_addresses=127.0.0.1 -c unix_socket_directories=''" -l $S/pg.log -w start && $B/createdb -h 127.0.0.1 -p 55432 -U sentinel sentinel_scratch
```

Point the backend, alembic or a script at that cluster for one shell.

```bash
export DATABASE_URL="postgresql+asyncpg://sentinel@127.0.0.1:55432/sentinel_scratch" SYNC_DATABASE_URL="postgresql+psycopg2://sentinel@127.0.0.1:55432/sentinel_scratch"
```

Stop the private cluster.

```bash
/opt/homebrew/opt/postgresql@17/bin/pg_ctl -D <SCRATCH>/pg -m fast -w stop
```

### Start the backend

Run it in a terminal on port 8000. `DYLD_LIBRARY_PATH` is needed on macOS for the PDF export (WeasyPrint). The backend reads `backend/.env` from the working directory, so start it from `backend/`. This plain form is the one every session used.

```bash
cd backend && DYLD_LIBRARY_PATH=/opt/homebrew/lib .venv/bin/uvicorn app.main:app --port 8000
```

README form for hand development, with reload. The graceful shutdown timeout stops a reload hanging on open streams.

```bash
cd backend && DYLD_LIBRARY_PATH=/opt/homebrew/lib .venv/bin/uvicorn app.main:app --reload --port 8000 --timeout-graceful-shutdown 5
```

Run it in the background with a log file you can grep.

```bash
cd <repo>/backend && DYLD_LIBRARY_PATH=/opt/homebrew/lib nohup .venv/bin/uvicorn app.main:app --port 8000 > <SCRATCH>/backend.log 2>&1 &
```

From Claude Code, the backend was started through the preview launcher. `.claude/launch.json` is tracked and holds only the two frontend entries, so a backend entry is added for the session and reverted afterwards. The names used were `backend-verify`, `backend-m1-verify` and `backend-test`, all with the same command:

```json
{
  "name": "backend-verify",
  "runtimeExecutable": "sh",
  "runtimeArgs": ["-c", "cd <repo>/backend && USER=<os_user> LOGNAME=<os_user> PGUSER=<os_user> DYLD_LIBRARY_PATH=/opt/homebrew/lib AUDIT_ARCHIVE_DIR=<SCRATCH>/audit-archive exec ./.venv/bin/uvicorn app.main:app --port 8000"],
  "port": 8000
}
```

Why it differs from the README: the launcher's shell cannot resolve a relative `cd backend` under `~/Desktop`, so the path is absolute. Its environment has no user, so `USER`, `LOGNAME` and `PGUSER` are set or the database login goes in as `root`. `AUDIT_ARCHIVE_DIR` is there because `rbac_smoke_test.py` aborts at archive delivery without it. Append `> <SCRATCH>/backend.log 2>&1` inside the `-c` string when you want to grep the log yourself.

Put `.claude/launch.json` back when done.

```bash
git checkout -- .claude/launch.json
```

Environment for a throwaway instance. Save it as `<SCRATCH>/ci.env`. The two secrets are generated, never typed. The sandbox values stay blank or point at a `.invalid` host for offline work. If HTTPS calls to the sandbox fail with a certificate error on the 3.10 venv, also export `SSL_CERT_FILE` pointing at certifi's bundle.

```bash
export DATABASE_URL=postgresql+asyncpg://localhost:5432/sentinel_ci
export SYNC_DATABASE_URL=postgresql+psycopg2://localhost:5432/sentinel_ci
export SANDBOX_CATALOGUE_URL=<catalogue_url>
export SANDBOX_BROWSER_BASE_URL=<browser_base_url>
export SANDBOX_ACCESS_PASSWORD=
export SANDBOX_STREAM_HOST=
export SUPER_ADMIN_EMAIL=<user>
export SUPER_ADMIN_PASSWORD="<prefix>$(openssl rand -hex 8)"
export WORKER_API_TOKEN="<prefix>$(openssl rand -hex 16)"
export AUDIT_ARCHIVE_DIR=<SCRATCH>/audit-archive
export RECORDINGS_DIR=<SCRATCH>/recordings
export EVIDENCE_DIR=<SCRATCH>/evidence
export SURVEY_DIR=<SCRATCH>/survey
export BACKEND_BASE_URL=http://127.0.0.1:8001
export DYLD_LIBRARY_PATH=/opt/homebrew/lib
```

Start a second backend on port 8001 against the throwaway database, so the instance on 8000 keeps running.

```bash
cd <repo>/backend && source <SCRATCH>/ci.env && .venv/bin/alembic upgrade head && .venv/bin/python scripts/seed_synthetic_demo.py && exec .venv/bin/uvicorn app.main:app --port 8001 > <SCRATCH>/uvicorn.log 2>&1
```

### MediaMTX and the relays

The backend starts its own MediaMTX for the WebRTC preview when `mediamtx` is on `PATH` or `MEDIAMTX_BIN` points at it (RTSP 8554, WebRTC 8889, API 9997). You do not start that one by hand. Three instances can run side by side: the main relay, the government relay (RTSP 8566, HLS 8900, API 10009) and the live-test relay (RTSP 8567, HLS 8898, API 10008).

Government mode is not a startup flag or env var. It is an API toggle, and the service runs the relay script itself. In the sessions the relay was only ever started through the toggle.

Switch government mode on or off through the API. The call starts or stops the relay and repoints the cameras, so give it a long timeout. Swap `government-mode` for `demo-mode` to do the same for demo mode.

```bash
cd backend && PGUSER=<os_user> .venv/bin/python - <<'EOF'
import httpx
from app.config import get_settings
s = get_settings()
with httpx.Client(base_url="http://127.0.0.1:8000", timeout=90) as c:
    c.post("/api/auth/login", json={"email": s.super_admin_email, "password": s.super_admin_password}).raise_for_status()
    r = c.post("/api/admin/government-mode/toggle", json={"enabled": True})
    print(r.status_code, c.get("/api/admin/government-mode").json())
EOF
```

Start the government relay by hand. It serves the clips in `recorded-streams/` as live RTSP and HLS.

```bash
cd backend && .venv/bin/python scripts/government_feed_relay.py start
```

See which government cameras the relay is serving.

```bash
cd backend && .venv/bin/python scripts/government_feed_relay.py status
```

Stop the government relay.

```bash
cd backend && .venv/bin/python scripts/government_feed_relay.py stop
```

Start the live-test relay. It needs `fixtures/live-test/manifest.json`, which `build_live_test_fixture.py` writes (absent on this machine). Demo mode runs this for you.

```bash
cd backend && .venv/bin/python scripts/live_test_relay.py start
```

Check or stop the live-test relay.

```bash
cd backend && .venv/bin/python scripts/live_test_relay.py status
```

```bash
cd backend && .venv/bin/python scripts/live_test_relay.py stop
```

To inspect what either MediaMTX is serving, use the calls under [MediaMTX control API](#mediamtx-control-api).

### Verify it is up

Wait for the backend to answer. `/api/health` needs a session, so `401` means the server is up and `200` only comes back when signed in.

```bash
curl -s --retry 60 --retry-delay 1 --retry-connrefused -o /dev/null -w 'health=%{http_code}\n' http://127.0.0.1:8000/api/health
```

Check that client routes fall back to the console and unknown API paths and assets do not.

```bash
for p in / /alerts /journey/SYNTH-TEST-0001 /api/nope /assets/missing.js; do printf "%-28s " "$p"; curl -s -o /dev/null -w '%{http_code} %{content_type}\n' "http://127.0.0.1:8000$p"; done
```

Confirm a protected route refuses an anonymous caller.

```bash
curl -s -m 3 -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8000/api/admin/government-mode
```

Signed-in API calls were made from Python, not curl. The smoke suite's `Ctx` signs in as the super admin from `backend/.env`, keeps the session cookie, and also gives `ctx.sql(...)` and `ctx.worker_headers`. Run it from `backend/`. No password appears on the command line or in the output.

```bash
cd backend && PGUSER=<os_user> .venv/bin/python - <<'EOF'
import sys
sys.path.insert(0, "scripts"); sys.path.insert(0, ".")
from smoke_test import Ctx
ctx = Ctx("http://127.0.0.1:8000")
cams = ctx.client.get("/api/cameras").json()
print(len(cams), "cameras,", sum(1 for c in cams if c.get("stream_available")), "with a stream")
ctx.close()
EOF
```

Calls that were swapped into that block, one per endpoint family:

| Call | What it does |
| --- | --- |
| `ctx.client.post("/api/sync")` | Catalogue sync (stage 1). Contacts the configured sandbox. `502` with a `detail` when the catalogue is unreachable or rejects the sign-in. |
| `ctx.client.post("/api/probe", params={"missing": "true", "limit": 5})` | Probe only cameras that still lack stream properties, five at a time. Opens live streams. |
| `ctx.client.post("/api/cameras", json={"name": ..., "location_text": ...})` then `ctx.client.put(f"/api/cameras/{cid}", json={...})` | Manual onboarding, then an operator field update. |
| `ctx.client.get("/api/departments")` | Departments visible to the caller. |
| `ctx.client.get("/api/analytics/status")`, `ctx.client.get("/api/analytics/capacity")` | Running workers and the worker budget. |
| `ctx.client.post("/api/analytics/start", params={"camera_id": "<camera_id>", "mode": "vehicle"})` | Start a detector worker. `stop` takes the same parameters. Modes: `vehicle`, `vehicle_finetuned`, `person`, `suspicious`. |
| `ctx.client.get(f"/api/hls/<camera_id>/<viewer>/index.m3u8")` | Master playlist through the HLS proxy. `<viewer>` is any opaque token. |
| `ctx.client.get("/api/sightings", params={"limit": 1000})`, `ctx.client.get("/api/alerts")` | Observations and alerts. |
| `ctx.client.get("/api/admin/audit-events", params={"limit": 1})` | Audit page, with `total`. |
| `ctx.client.stream("GET", "/api/logs/backend")` | SSE tail of the backend log. Super admin only. `/api/logs/workers` is the worker equivalent. |
| `ctx.client.get("/api/admin/government-mode")`, `.get("/api/admin/demo-mode")` | Mode status. |
| `ctx.sql("SELECT count(*) FROM cameras WHERE camera_id LIKE 'manual-%%'")` | Raw SQL on the same database. Double the `%`. |

Post a sighting as a worker. This route takes the worker token header, not a browser session. Source the env file first so the token never appears in the command.

```bash
source <SCRATCH>/ci.env; curl -s -o /dev/null -w "%{http_code}\n" -H "X-Sentinel-Worker-Token: $WORKER_API_TOKEN" -H 'Content-Type: application/json' -X POST http://127.0.0.1:8000/api/sightings -d "{\"camera_id\":\"demo-cam-001\",\"plate\":\"SYNTH-TEST-0001\",\"confidence\":0.93,\"seen_at\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\"}"
```

### Detector workers

The backend launches ANPR and person workers as subprocesses, from `POST /api/analytics/start` and from its supervisor. They were not started by hand next to the backend. Use the `analytics/start`, `analytics/stop` and `analytics/status` calls in the table above.

Check that the worker scripts import in their own venv before blaming the backend.

```bash
cd multi-object-tracking && .venv/bin/python observation_worker.py --help >/dev/null && .venv/bin/python person_observation_worker.py --help >/dev/null && .venv/bin/python suspicious_observation_worker.py --help >/dev/null && echo ok
```

Read a worker's log. Files are named `camera-<camera_id>-<mode>.log`.

```bash
tail -40 multi-object-tracking/worker_logs/camera-<camera_id>-vehicle.log
```

### Test suites

Run the ten offline suites from the repository root. They need no database, sandbox or running backend, and the root has no `.env`, so no real endpoint is loaded.

```bash
for t in gap_analysis_validation_test camera_properties_test hls_proxy_path_test sandbox_login_test analytics_source_selection_test logs_access_test webrtc_rtsp_down_test webrtc_relay_budget_test analytics_shared_relay_test worker_input_allowlist_test; do echo "== $t"; backend/.venv/bin/python backend/scripts/$t.py 2>&1 | tail -3; done
```

What each offline suite checks:

| Script | Checks |
| --- | --- |
| `gap_analysis_validation_test.py` | Ageing by install date, age unknown, the scope note, registry input bounds in JSON and CSV. |
| `camera_properties_test.py` | Catalogue properties are stored and win over probed ones. A failed probe or a later sync does not erase a stored value. |
| `hls_proxy_path_test.py` | The proxy stays inside a camera's stream, keeps only complete playlists and keys, and streams segments. |
| `sandbox_login_test.py` | What the sandbox sign-in posts, and that a rejected sign-in (HTTP 200 with the form again) is raised as a failure. |
| `analytics_source_selection_test.py` | Transport choice, the sandbox RTSP sign-in, and which weights each vehicle mode loads. |
| `logs_access_test.py` | The two log streams are super admin only, the refusal is audited, and no line leaves with a URL. |
| `webrtc_rtsp_down_test.py` | The WHEP route remembers a failed RTSP relay for 120 seconds, and `retry=1` overrides it. |
| `webrtc_relay_budget_test.py` | One relay per camera, a watched relay is never evicted for a wall tile, a dead relay is replaced. |
| `analytics_shared_relay_test.py` | A worker reads its camera's relay path when MediaMTX runs, and a dead relay restarts with backoff. |
| `worker_input_allowlist_test.py` | An unknown model or a URL that is not http, https, rtsp or rtsps is refused before any process starts. |

Run the pytest suite (the Copilot and worker event time tests, against fakes, no database).

```bash
cd backend && .venv/bin/python -m pytest -q
```

Run the suites that need a live backend on port 8000. The test process must see the same `SUPER_ADMIN_*` and `WORKER_API_TOKEN` as the backend, which it does when both read `backend/.env`.

```bash
cd backend && PGUSER=<os_user> .venv/bin/python scripts/smoke_test.py
```

```bash
cd backend && PGUSER=<os_user> .venv/bin/python scripts/rbac_smoke_test.py
```

```bash
cd backend && PGUSER=<os_user> .venv/bin/python scripts/matching_policy_test.py
```

```bash
cd backend && PGUSER=<os_user> .venv/bin/python scripts/journey_export_test.py
```

```bash
cd backend && PGUSER=<os_user> .venv/bin/python scripts/catalogue_two_sources_test.py
```

```bash
cd backend && PGUSER=<os_user> .venv/bin/python scripts/investigate_smoke_test.py
```

What each live suite checks:

| Script | Checks | Needs |
| --- | --- | --- |
| `smoke_test.py` | Camera CRUD, offline probe and health history, maintenance work orders, CSV import, catalogue sync, gap report export, watchlist, sighting ingestion, matching, alerts, journey. Rows carry a `SMOKETEST` marker and are removed. | The catalogue sync check contacts the sandbox and skips when it is unavailable. |
| `rbac_smoke_test.py` | Anonymous denial, the two level approval flow, role and department boundaries, login lockout, audit coverage and immutability, archive download and delivery. | Backend started with `AUDIT_ARCHIVE_DIR` set to an empty folder outside the repo. It leaves one delivered archive there. |
| `matching_policy_test.py` | Threshold, normalisation, dedup window, re-alert after resolution, same plate at two cameras, repeated `client_ref`. | |
| `journey_export_test.py` | Stop ordering, JSON, CSV and HTML agreement, unplaced and restricted stops, evidence served only from inside the evidence folder. | |
| `catalogue_two_sources_test.py` | Two synthetic catalogues, one per adapter, sync into one camera list. Opens no stream. | A local stub it starts itself. |
| `investigate_smoke_test.py` | Upload, normalisation, ingest run lifecycle, tracks and thumbnails, chunk idempotency, plate and person search, department scoping. | `ffmpeg`. The ingest and person search checks skip without `multi-object-tracking/.venv`. |
| `webrtc_relay_smoke_test.py` | The full WHEP chain against a synthetic HLS source with a real peer connection. | `mediamtx`, `ffmpeg`, Playwright. |
| `analytics_concurrency_smoke_test.py` | Several ANPR workers at once on the live-test fixture. | The live-test relay running and `MAX_CONCURRENT_VEHICLE_WORKERS=3`. Run once in the sessions. |

Point any live suite at another instance.

```bash
cd backend && .venv/bin/python scripts/smoke_test.py --base-url http://127.0.0.1:8001
```

Run several suites and keep only the verdict lines.

```bash
cd backend && for t in smoke_test rbac_smoke_test matching_policy_test journey_export_test; do echo "== $t"; .venv/bin/python scripts/$t.py 2>&1 | grep -E "\[FAIL\]|\[SKIP\]|passed|FAILED|SKIPPED|^PASS|Traceback" | head -8; done
```

Full clean run, the way CI does it: fresh database, migrate, seed, backend on 8001, suites, tear down. Run after writing `<SCRATCH>/ci.env`. This condenses a scratch `suite.sh` that sessions rewrote several times; the steps and order are the same, but this exact line was not run verbatim.

```bash
cd <repo>/backend && source <SCRATCH>/ci.env && dropdb --if-exists sentinel_ci; createdb sentinel_ci && psql -q -d sentinel_ci -c "CREATE EXTENSION IF NOT EXISTS postgis;" && .venv/bin/alembic upgrade head && .venv/bin/python scripts/seed_synthetic_demo.py && .venv/bin/python scripts/seed_synthetic_demo.py --verify && (.venv/bin/uvicorn app.main:app --port 8001 > <SCRATCH>/uvicorn.log 2>&1 &) && curl -s --retry 60 --retry-delay 1 --retry-connrefused -o /dev/null http://127.0.0.1:8001/api/health; for t in smoke_test rbac_smoke_test matching_policy_test journey_export_test investigate_smoke_test; do .venv/bin/python scripts/$t.py --base-url http://127.0.0.1:8001 2>&1 | tail -3; done; pkill -f 'uvicorn app.main:app --port 8001'; dropdb --if-exists sentinel_ci
```

There is no linter for the backend. The check that was used before a commit is a byte compile of everything.

```bash
backend/.venv/bin/python -m compileall -q backend/app backend/scripts backend/tests multi-object-tracking/*.py >/dev/null && echo compiled-ok
```

Confirm a script still parses its arguments after an edit.

```bash
cd backend && .venv/bin/python scripts/smoke_test.py --help >/dev/null && echo ok
```

### Backend logs

Show the last lines of a backend started with a log redirect.

```bash
tail -5 <SCRATCH>/backend.log
```

Find errors in it.

```bash
grep -n -i "traceback\|error\|exception\|critical" <SCRATCH>/backend.log | cut -c1-240 | head -20
```

Count responses by status code.

```bash
grep -o 'HTTP/1.1" [0-9]*' <SCRATCH>/backend.log | sort | uniq -c
```

Show everything that is not an access line (startup, MediaMTX, warnings).

```bash
grep -n -v '^INFO:     127.0.0.1' <SCRATCH>/backend.log | cut -c1-400 | head -120
```

Read the main relay's MediaMTX log, without the "path not found" noise.

```bash
grep -v "path not found" multi-object-tracking/worker_logs/mediamtx.log | tail -5 | cut -c1-200
```

Read one camera's relay log.

```bash
tail -20 multi-object-tracking/worker_logs/webrtc-relay-<camera_id>.log
```

Read an Investigate ingest run's log.

```bash
tail -5 multi-object-tracking/worker_logs/ingest-run-<run_id>.log
```

The government relay writes `recorded-streams/_relay/mediamtx.log` and one `ffmpeg-<camera_id>.log` per camera.

```bash
tail -20 recorded-streams/_relay/mediamtx.log
```

A backend started through the preview launcher has no log file unless you redirect it.

### Stop and clean up

See what is listening on the backend port.

```bash
lsof -nP -iTCP:8000 -sTCP:LISTEN
```

Check the relay ports in one go.

```bash
lsof -nP -iTCP:8554 -iTCP:8889 -iTCP:9997 -iTCP:8566 -iTCP:8900 -iTCP:10009
```

List backend, worker and relay processes.

```bash
ps aux | grep -E "observation_worker|uvicorn|mediamtx|ffmpeg|recording_ingest" | grep -v grep | awk '{print $2, $11, $12, $13}'
```

Stop the backend on one port. Stopping the backend also stops its MediaMTX, its relays and its workers.

```bash
pkill -f 'uvicorn app.main:app --port 8000'
```

Stop every local backend, whatever the port.

```bash
pkill -f 'uvicorn app.main:app'
```

Stop whatever holds a port when the command line does not match.

```bash
kill $(lsof -tiTCP:8000 -sTCP:LISTEN)
```

Remove the empty evidence folder a test run can leave behind.

```bash
rmdir backend/evidence 2>/dev/null
```

Confirm nothing is left.

```bash
pgrep -fl "uvicorn|mediamtx|ffmpeg|observation_worker" || echo "none left"
```

## Frontends, demo video and submission tooling

The repo has two React 19 + Vite 8 consoles that talk to the same FastAPI backend, plus a Remotion project for the demo video and a folder of submission deliverables.

| Folder | What it is | How it runs |
|---|---|---|
| `frontend-v3/` | The active operator console. This is the one the backend serves. | Dev server on port 5174. A production build in `frontend-v3/dist/` is mounted by FastAPI at `http://127.0.0.1:8000/`. |
| `client/` | A second operator console over the same API (Investigate, Copilot launcher, the `/live/wow` demo pages). | Dev server on port 5175 only. The backend does not mount `client/dist/`. |
| `demo-video/` | Remotion source for the demo video (composition `Sentinel`, 1920x1080, 30 fps). | Renders to `demo-video/out/sentinel-demo.mp4`. |
| `submission/` | HLD (docx and pdf), deck (pptx and pdf), workflow diagram, twelve console screenshots. | Built by the scripts under `submission/*/assets/`. |

Both dev servers proxy `/api` to `http://127.0.0.1:8000`, so start the backend first. Both ports are pinned with `strictPort: true` because the backend's CORS allowlist names `localhost:5174` and `localhost:5175` for cross-origin video fetches. If a port is taken, Vite exits instead of picking the next one.

### Node version

Check the Node and npm versions. Vite 8 needs Node `^20.19.0` or `>=22.12.0`, and CI uses Node 22.

```bash
node -v
```

```bash
npm -v
```

### Launch configurations (`.claude/launch.json`)

These are what the preview launcher uses. Only two entries exist in the file today.

| Name | Command | Port | URL |
|---|---|---|---|
| `client` | `npm --prefix client run dev` | 5175 | `http://localhost:5175` |
| `frontend-v3` | `npm --prefix frontend-v3 run dev` | 5174 | `http://localhost:5174` |

Past sessions added temporary entries (backend launchers, a small-window copy of frontend-v3) and removed them afterwards. If one is left behind, restore the committed file.

```bash
git checkout -- .claude/launch.json
```

### frontend-v3 (console served by the backend)

Install exactly what the lockfile says. This deletes `node_modules` first, so it is also the clean reinstall.

```bash
npm --prefix frontend-v3 ci
```

Install only when `node_modules` is missing.

```bash
ls frontend-v3/node_modules >/dev/null 2>&1 || npm --prefix frontend-v3 ci --silent
```

Start the dev server on `http://localhost:5174`.

```bash
npm --prefix frontend-v3 run dev
```

Lint with oxlint. The script exits non-zero on errors; warnings do not fail it.

```bash
npm --prefix frontend-v3 run lint
```

Lint and show only errors, useful when the warning list is long.

```bash
(cd frontend-v3 && npx oxlint --quiet)
```

Build into `frontend-v3/dist/`. Reload the backend page afterwards and open `http://127.0.0.1:8000/`.

```bash
npm --prefix frontend-v3 run build
```

Build into a scratch folder instead, so the `dist/` that a running backend is serving stays untouched. With `--prefix`, give `--outDir` an absolute path.

```bash
npm --prefix frontend-v3 run build -- --outDir <SCRATCH>/v3dist --emptyOutDir
```

Confirm a build exists and see when it was made.

```bash
ls -la frontend-v3/dist/index.html
```

Check a formatter from `src/format.js` under another time zone without opening a browser.

```bash
(cd frontend-v3 && TZ=America/Los_Angeles node --input-type=module -e "import { fmtUtc } from './src/format.js'; console.log(fmtUtc('2026-10-06T17:38:45Z'))")
```

### client (second console, dev server only)

Create the local env file, then set `VITE_MAPBOX_TOKEN=<public URL-restricted Mapbox token>` in it. `client/.env` is gitignored. frontend-v3 reads the same file (`envDir` points at `client/`), so one token serves both consoles.

```bash
cp client/.env.example client/.env
```

Install from the lockfile.

```bash
npm --prefix client ci
```

Start the dev server on `http://localhost:5175`.

```bash
npm --prefix client run dev
```

On Windows, start it through the batch file, which puts the Node 24 install first on `PATH`.

```bat
client\run-dev.bat
```

Lint.

```bash
npm --prefix client run lint
```

Build into `client/dist/`. This only proves the console compiles, since nothing serves that folder.

```bash
npm --prefix client run build
```

Run the self-check for the `/live/wow` demo engine. It prints one `ok:` line and exits 0.

```bash
node client/src/views/Wow/engine.check.mjs
```

Run a second Vite instance on a spare port for a throwaway harness page. Port 5199 is not in the backend's CORS list, so cross-origin video fetches from the backend fail there. It was used against a scratch MediaMTX only.

```bash
(cd client && npx vite --port 5199 --strictPort --host 127.0.0.1)
```

### Both consoles in one pass

Lint and build both, the same steps CI runs (`.github/workflows/ci.yml`: `npm ci`, `npm run lint`, `npm run build` in each folder).

```bash
for d in client frontend-v3; do (cd $d && npm run lint && npm run build); done
```

Check that the two consoles' player hooks are still identical. No output means they match. Run it for `useWebRtcPlayer.js` too.

```bash
diff frontend-v3/src/hooks/useHlsPlayer.js client/src/hooks/useHlsPlayer.js
```

Print only the exit codes, for a quick check before a commit.

```bash
(cd frontend-v3 && npm run lint >/dev/null 2>&1; echo "frontend-v3 lint exit $?"; npm run build >/dev/null 2>&1; echo "frontend-v3 build exit $?")
```

### Frontend ports and stray processes

See what is listening on a frontend port.

```bash
lsof -nP -iTCP:5175 -sTCP:LISTEN
```

See the backend and both dev servers at once.

```bash
lsof -nP -iTCP -sTCP:LISTEN | grep -E ':(8000|5174|5175)\b'
```

Check that a dev server answers.

```bash
curl -s -o /dev/null -w "%{http_code}\n" http://localhost:5174/
```

Stop a frontend-v3 dev server that was left running.

```bash
pkill -f "frontend-v3/node_modules/.bin/vite"
```

Stop the spare-port Vite instance.

```bash
pkill -f "vite --port 5199"
```

### Demo video (`demo-video/`, Remotion)

Install dependencies. Remotion downloads its own headless Chrome into `node_modules/.remotion/` on first use.

```bash
(cd demo-video && npm install)
```

Rank candidate windows in the local recordings. Recordings are read from `SENTINEL_RECORDINGS` (default `~/Desktop/recorded streams`), and the script uses the analytics virtual environment.

```bash
multi-object-tracking/.venv/bin/python demo-video/tools/prepare_assets.py scan
```

Cut the clips and run the real detector and plate reader over them. This writes `demo-video/public/clips`, `data` and `crops`, all gitignored. It takes a while, so past runs sent it to the background with a log.

```bash
nohup multi-object-tracking/.venv/bin/python demo-video/tools/prepare_assets.py build > <SCRATCH>/build.log 2>&1 &
```

Redo detection only and reuse the clips already encoded.

```bash
multi-object-tracking/.venv/bin/python demo-video/tools/prepare_assets.py build --skip-encode
```

Check that every asset the video needs is present.

```bash
multi-object-tracking/.venv/bin/python demo-video/tools/prepare_assets.py validate
```

List pixel format, frame rate and frame count for the cut clips.

```bash
for f in demo-video/public/clips/*/*.mp4; do echo "$(basename $f) $(ffprobe -v error -select_streams v:0 -show_entries stream=pix_fmt,r_frame_rate,nb_frames -of csv=p=0 $f)"; done
```

Generate the synthesised score and alert tone into `public/audio/`.

```bash
(cd demo-video && ../multi-object-tracking/.venv/bin/python tools/make_audio.py)
```

Rebuild the Gujarat district outlines from the datameet `dists11` GeoJSON. The output `src/data/gujarat.json` is already in the folder, so this is only needed to regenerate it.

```bash
(cd demo-video && python3 tools/make_map.py <path to dists11.geojson> > src/data/gujarat.json)
```

List the compositions, a quick check that the project bundles.

```bash
(cd demo-video && npx remotion compositions src/index.jsx)
```

Open Remotion Studio for an interactive preview.

```bash
(cd demo-video && npm run studio)
```

Render one frame at half size to check a scene without a full render.

```bash
(cd demo-video && npx remotion still src/index.jsx Sentinel out/f4000.png --frame=4000 --scale=0.5 --log=error)
```

Render a set of frames in one go.

```bash
(cd demo-video && for fr in 1110 1380 1560 1695 1965 2175 2640; do npx remotion still src/index.jsx Sentinel out/f$fr.png --frame=$fr --scale=0.5 --log=error; done)
```

Render a frame given as scene start plus offset (here scene 13 starts at frame 7980).

```bash
(cd demo-video && npx remotion still src/index.jsx Sentinel out/s13_350.png --frame=$((7980+350)))
```

Render the full video. `--concurrency 6` was the usual value and 4 was used once. `npm run render` is the same command without the concurrency and log flags.

```bash
(cd demo-video && npx remotion render src/index.jsx Sentinel out/sentinel-demo.mp4 --codec h264 --crf 18 --concurrency 6 --log=error > out/render.log 2>&1)
```

Confirm duration, codec, size and frame rate of the render.

```bash
ffprobe -v error -show_entries format=duration:stream=codec_name,width,height,r_frame_rate -of csv=p=0 demo-video/out/sentinel-demo.mp4
```

Pull one frame out of the render at a given second.

```bash
ffmpeg -v error -y -ss 129 -i demo-video/out/sentinel-demo.mp4 -frames:v 1 -vf scale=960:-1 demo-video/out/check/totals.jpg
```

Tile a set of extracted frames into one contact sheet.

```bash
ffmpeg -v error -y -pattern_type glob -i 'demo-video/out/check/t*.jpg' -filter_complex tile=4x4 demo-video/out/check/sheet.jpg
```

Bundle once and reuse the bundle for many stills, which is faster than bundling per frame. The deck stills were made this way from a copy of `src` (`.stills-src`) with the narration component switched off.

```bash
(cd demo-video && npx remotion bundle .stills-src/index.jsx --out-dir <SCRATCH>/bundle)
```

Render a full-size still from that bundle into the deck assets.

```bash
(cd demo-video && npx remotion still <SCRATCH>/bundle Sentinel ../submission/presentation/assets/stills/f700.png --frame=700)
```

Remove the temporary source copy afterwards.

```bash
rm -rf demo-video/.stills-src
```

### Submission tooling (`submission/`)

The HLD and deck builders need Node packages that are not in the repo. Install them in a scratch folder and point `NODE_PATH` at it.

```bash
(mkdir -p <SCRATCH>/npm && cd <SCRATCH>/npm && npm init -y >/dev/null && npm install docx puppeteer-core pdf-lib pptxgenjs)
```

Set the two variables the HLD scripts read. `CHROME_BIN` can be any Chrome-family binary. Past runs used the headless shell Remotion downloads (the path below is for macOS arm64 and exists only after `npm install` and one Remotion command in `demo-video/`).

```bash
export NODE_PATH=<SCRATCH>/npm/node_modules CHROME_BIN=$PWD/demo-video/node_modules/.remotion/chrome-headless-shell/mac-arm64/chrome-headless-shell-mac-arm64/chrome-headless-shell
```

Render every HLD figure to SVG and a 3x PNG in `submission/hld/assets/`.

```bash
(cd submission/hld/assets/src && node render-figures.cjs)
```

Render only the figures whose name contains a string.

```bash
(cd submission/hld/assets/src && node render-figures.cjs seq)
```

Build `Sentinel-HLD.pdf` and `Sentinel-HLD.docx` from `content.cjs`.

```bash
(cd submission/hld/assets/src && node build.cjs)
```

Build the PDF only.

```bash
(cd submission/hld/assets/src && node build.cjs pdf)
```

Rasterise the HLD pages at low resolution to look them over.

```bash
pdftoppm -png -r 60 submission/hld/Sentinel-HLD.pdf <SCRATCH>/pages/p
```

Tile those page images into one sheet.

```bash
ffmpeg -v error -y -pattern_type glob -i "<SCRATCH>/pages/p-*.png" -filter_complex "scale=320:-1,tile=7x3" <SCRATCH>/hld_sheet.jpg
```

Rebuild the deck. The script writes `submission/presentation/Sentinel-Presentation.pptx` and needs `pptxgenjs` on `NODE_PATH`. Its `ROOT` is an absolute path on the original Mac, so edit that line on any other machine.

```bash
(cd submission/presentation/assets && node build-deck.js)
```

Export the open deck to PDF through PowerPoint. PowerPoint is sandboxed and may write the file into its own container (`~/Library/Containers/com.microsoft.Powerpoint/Data/Documents/`), in which case copy it from there.

```bash
osascript -e 'with timeout of 180 seconds' -e 'tell application "Microsoft PowerPoint" to save active presentation in POSIX file "'"$PWD"'/submission/presentation/Sentinel-Presentation.pdf" as save as PDF' -e 'end timeout'
```

Get a quick thumbnail of the deck without opening PowerPoint.

```bash
qlmanage -t -s 1600 -o <SCRATCH>/ql submission/presentation/Sentinel-Presentation.pptx
```

Rasterise the deck PDF for a slide-by-slide check.

```bash
pdftoppm -r 30 -png submission/presentation/Sentinel-Presentation.pdf <SCRATCH>/deck/s
```

Capture a web page as a full-height PNG with headless Chrome. `submission/diagram/sentinel-workflow.png` was made this way from a wrapper page around `submission/diagram/index.html`, with the window height set to the page's scroll height.

```bash
"$CHROME_BIN" --headless --disable-gpu --hide-scrollbars --force-device-scale-factor=2 --virtual-time-budget=4000 --window-size=1280,<page height> --screenshot=$PWD/submission/diagram/sentinel-workflow.png file://<SCRATCH>/preview.html
```

The same capture with an installed browser when the Remotion headless shell is not available.

```bash
"/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" --headless --disable-gpu --hide-scrollbars --force-device-scale-factor=1 --window-size=1180,3000 --virtual-time-budget=8000 --screenshot=<SCRATCH>/shot.png "file://<SCRATCH>/preview.html"
```

Clear a headless browser that hung.

```bash
pkill -f "Brave Browser.*headless"
```

Turn a demo clip into local HLS so the Live wall has something to play for the screenshots. Past runs looped this over the nine `grid` clips.

```bash
ffmpeg -v error -y -i demo-video/public/clips/grid/cam01.mp4 -c copy -f hls -hls_time 2 -hls_list_size 0 -hls_playlist_type vod -hls_segment_filename "<SCRATCH>/static/hls/cam01/seg%03d.ts" <SCRATCH>/static/hls/cam01/index.m3u8
```

Check the pixel size of the finished screenshots.

```bash
sips -g pixelWidth -g pixelHeight submission/screenshots/*.png
```

Tile the twelve screenshots into one sheet for review.

```bash
(cd submission/screenshots && ffmpeg -v error -y -pattern_type glob -i '*.png' -filter_complex "scale=640:-1,tile=3x4" <SCRATCH>/shots.jpg)
```

The twelve screenshots themselves were captured by a puppeteer runner that lived in a session scratchpad and is not in the repo. `submission/screenshots/README.md` describes how the data behind them was made.

## Bandwidth, network and stream testing

Gateway addresses and the sign-in pair are read from `backend/.env` and never typed on the command line. `nettop`, `iftop`, `iperf`, `tcpdump` and `ping` were never used; the measurements below are the ones that were.

MediaMTX instances on this machine:

| Instance | RTSP | HLS | WebRTC | API |
|---|---|---|---|---|
| Main relay (`multi-object-tracking/worker_logs/mediamtx.yml`) | 8554 | off | 8889 (UDP 8189) | 9997 |
| Government relay (`recorded-streams/_relay/mediamtx.yml`) | 8566 | 8900 | off | 10009 |
| Live-test fixture relay | 8567 | 8898 | off | 10008 |
| Scratch instances used in tests | 18554, 28554 | 18900 | 18889 | 19997, 29997, 20009 |

### Tools and versions

Confirm the three binaries the relay and the tests need are on PATH.

```bash
which mediamtx ffmpeg ffprobe
```

Print the MediaMTX version (1.21.2 was installed on 2026-10-10).

```bash
mediamtx --version 2>&1 | head -1
```

Print the ffmpeg version.

```bash
ffmpeg -version | head -1
```

Install MediaMTX on macOS. The backend starts it by name.

```bash
HOMEBREW_NO_AUTO_UPDATE=1 brew install mediamtx
```

List the hardware decoders ffmpeg can use on this machine.

```bash
ffmpeg -hide_banner -hwaccels
```

Check which H.264 and HEVC encoders this ffmpeg build has before making test streams.

```bash
ffmpeg -hide_banner -encoders 2>/dev/null | grep -E "libx264|libx265|hevc_videotoolbox|h264_videotoolbox"
```

Show the RTSP input timeout options this ffmpeg accepts. The relay uses `-timeout 15000000`.

```bash
ffmpeg -hide_banner -h demuxer=rtsp 2>/dev/null | grep -E "^\s+-(timeout|stimeout|listen_timeout)"
```

### Link speed and gateway timing

Measure this machine's downlink and uplink. Compare the result with what the cameras need before blaming the link.

```bash
networkQuality -s
```

Time the gateway's web host with the application out of the path. Run it first when the video wall is slow. Healthy is under 1 second.

```bash
backend/.venv/bin/python backend/scripts/gateway_timing.py web
```

Time HLS straight from the gateway at 1, 3 and 6 cameras and print total Mbps. Close the video wall first, because this signs in and takes the one session the gateway allows this IP.

```bash
backend/.venv/bin/python backend/scripts/gateway_timing.py hls 1 3 6
```

Time RTSP straight from the gateway: first byte and pace per stream. Stop ANPR workers and relays first. A step is capped at 6 cameras; twelve from one client slowed the gateway for minutes on 2026-10-08.

```bash
backend/.venv/bin/python backend/scripts/gateway_timing.py rtsp 1 3 6
```

The single-camera form of the RTSP check, the one run most often.

```bash
backend/.venv/bin/python backend/scripts/gateway_timing.py rtsp 1
```

Time an anonymous fetch of the gateway sign-in page with a DNS, connect, TLS and first-byte breakdown. A long first byte with a fast connect means the gateway's own server is slow.

```bash
BASE=$(grep -E '^SANDBOX_BROWSER_BASE_URL=' backend/.env | cut -d= -f2- | tr -d "'\""); curl -s -o /dev/null -A "<browser-user-agent>" --max-time 45 -w "http=%{http_code} dns=%{time_namelookup}s connect=%{time_connect}s tls=%{time_appconnect}s ttfb=%{time_starttransfer}s total=%{time_total}s bytes=%{size_download}\n" "$BASE/auth/login"
```

Check that the ingest catalogue answers, and how fast, without printing its address.

```bash
URL=$(grep -E '^SANDBOX_CATALOGUE_URL=' backend/.env | cut -d= -f2-); curl -s -o /dev/null -w 'http_status=%{http_code} time=%{time_total}s\n' --max-time 10 "$URL"
```

Time the local backend's health route. Use it to tell a slow backend from a slow gateway.

```bash
curl -s -o /dev/null -m 3 -w '%{http_code} %{time_total}\n' http://127.0.0.1:8000/api/health
```

### Ports and processes

List which of the backend, relay and dev-server ports are listening, and who holds them.

```bash
lsof -nP -iTCP -sTCP:LISTEN 2>/dev/null | grep -E ":(8000|8554|8556|8566|8567|8889|8890|8898|8900|9997|9999|10008|10009|5173|5174) " | awk '{print $1,$2,$9}'
```

Check only the government relay's ports.

```bash
lsof -nP -iTCP -sTCP:LISTEN 2>/dev/null | grep -E ":(8566|8900|10009) " | awk '{print $1,$2,$9}'
```

Check the WebRTC media port, which is UDP and does not show in the TCP listing.

```bash
lsof -nP -iUDP 2>/dev/null | grep -E ":(8189|18189)\b"
```

Show the command line of whatever holds port 8000.

```bash
ps -o lstart=,command= -p $(lsof -tiTCP:8000 -sTCP:LISTEN | head -1) 2>/dev/null | cut -c1-160
```

List running MediaMTX and ffmpeg processes with the output cut short so no stream address is printed.

```bash
pgrep -fl "mediamtx|ffmpeg" | cut -c1-60
```

List media processes with their run time and every URL masked.

```bash
ps -axo pid,etime,command | grep -E "mediamtx|ffmpeg|uvicorn" | grep -v grep | sed -E 's#(rtsp|rtsps|http|https)://[^ ]*#<url>#g' | cut -c1-220
```

Count established loopback connections per relay port. Run it a few times to see readers come and go.

```bash
netstat -an -p tcp 2>/dev/null | grep -E "127\.0\.0\.1\.(8900|8566|8554|8889) " | grep ESTABLISHED | awk '{print $4}' | sed -E 's/.*\.([0-9]+)$/\1/' | sort | uniq -c
```

Stop a test process you started in the background, by the PID file you wrote for it.

```bash
kill $(cat mtx.pid) $(cat pub.pid) 2>/dev/null
```

Kill every test publisher or reader attached to one scratch RTSP port.

```bash
pkill -f "rtsp://127.0.0.1:18554" 2>/dev/null
```

Freeze a source or relay with its socket still open, to test stall handling. Resume it with `kill -CONT <pid>`.

```bash
kill -STOP <pid>
```

Kill a publisher outright to test recovery after a feed drop.

```bash
kill -9 <pid>
```

Confirm nothing is left running after a test.

```bash
echo "media processes left: $(pgrep -f 'mediamtx|ffmpeg' | wc -l | tr -d ' ')"
```

### MediaMTX control API

List the main relay's paths, whether each is ready, and how many readers it has.

```bash
curl -s http://127.0.0.1:9997/v3/paths/list | python3 -c "import sys,json; d=json.load(sys.stdin); print([(i['name'], i['ready'], len(i.get('readers',[]))) for i in d.get('items',[])])"
```

The same listing with track codecs and reader types, to tell an RTSP reader (a worker) from a WebRTC one (a browser).

```bash
curl -s http://127.0.0.1:9997/v3/paths/list | python3 -c "import json,sys; d=json.load(sys.stdin); print([(i['name'], i['ready'], i.get('tracks'), [r['type'] for r in i.get('readers',[])]) for i in d['items']])"
```

List WebRTC sessions with state and bytes sent. Run it twice a few seconds apart to see whether a tile is receiving video.

```bash
curl -s http://127.0.0.1:9997/v3/webrtcsessions/list | python3 -I -c "
import sys,json
for i in json.load(sys.stdin)['items']: print(i['path'], i['state'], i['peerConnectionEstablished'], 'sent', i.get('bytesSent', i.get('outboundBytes')), 'created', i['created'][11:19])"
```

List the government relay's HLS muxers and bytes sent per path.

```bash
curl -s http://127.0.0.1:10009/v3/hlsmuxers/list | python3 -I -c "import sys,json; [print(i['path'], 'hls bytes sent', i.get('bytesSent')) for i in json.load(sys.stdin)['items']]"
```

Read one path's state as raw JSON.

```bash
curl -s http://127.0.0.1:9997/v3/paths/get/<camera_id> | head -c 300
```

Raise a running MediaMTX to info logging without a restart, so session closes and their reasons appear in its log.

```bash
curl -s -o /dev/null -w "patch %{http_code}\n" -X PATCH -H "Content-Type: application/json" -d '{"logLevel":"info"}' http://127.0.0.1:9997/v3/config/global/patch
```

Check that a WHEP endpoint answers on MediaMTX directly, with the backend out of the path.

```bash
curl -s -o /dev/null -w "whep OPTIONS %{http_code}\n" -X OPTIONS http://127.0.0.1:8889/<camera_id>/whep
```

### Synthetic streams on a scratch MediaMTX

These keep stream tests off the sandbox gateway. Work in a scratch directory outside the repository.

Write a minimal RTSP-only MediaMTX config on spare ports.

```bash
cat > mtx.yml <<'EOF'
logLevel: warn
rtsp: yes
rtspAddress: 127.0.0.1:18554
rtspTransports: [tcp]
rtmp: no
hls: no
webrtc: no
srt: no
moq: no
api: yes
apiAddress: 127.0.0.1:19997
paths:
  all_others:
EOF
```

Start the scratch MediaMTX in the background and keep its PID.

```bash
(mediamtx mtx.yml > mtx.log 2>&1 & echo $! > mtx.pid)
```

Publish a moving H.264 test pattern as a live RTSP stream.

```bash
(ffmpeg -hide_banner -loglevel error -re -f lavfi -i testsrc2=size=1280x720:rate=15 -c:v libx264 -preset ultrafast -tune zerolatency -g 15 -pix_fmt yuv420p -f rtsp -rtsp_transport tcp rtsp://127.0.0.1:18554/t1 > pub.log 2>&1 & echo $! > pub.pid)
```

Publish an HEVC test pattern at 1080p25, to check the mixed-codec path.

```bash
ffmpeg -hide_banner -loglevel error -re -f lavfi -i testsrc2=size=1920x1080:rate=25 -c:v libx265 -preset ultrafast -x265-params "keyint=100:min-keyint=100:log-level=error" -pix_fmt yuv420p -f rtsp -rtsp_transport tcp rtsp://127.0.0.1:18554/hevc &
```

Publish H.264 with B-frames as a control. MediaMTX closes a WebRTC reader of such a stream.

```bash
(ffmpeg -hide_banner -loglevel error -re -f lavfi -i testsrc2=size=640x360:rate=25 -c:v libx264 -preset veryfast -bf 2 -g 50 -pix_fmt yuv420p -f rtsp -rtsp_transport tcp rtsp://127.0.0.1:18554/bf264 > pub_bf264.log 2>&1 & echo $! > pub_bf264.pid)
```

Publish H.264 with no B-frames, the form WebRTC accepts.

```bash
(ffmpeg -nostdin -loglevel error -re -f lavfi -i testsrc2=size=640x360:rate=25 -c:v libx264 -preset veryfast -bf 0 -g 50 -f rtsp -rtsp_transport tcp rtsp://127.0.0.1:18554/nob >/dev/null 2>&1 & echo $! > nob.pid)
```

Loop a recorded clip as a live RTSP stream without transcoding. This is what the government relay does per camera.

```bash
(ffmpeg -nostdin -loglevel warning -stream_loop -1 -re -i recorded-streams/<clip>.mp4 -c copy -f rtsp -rtsp_transport tcp rtsp://127.0.0.1:18566/gov-camera-<camera_id> > pub-<camera_id>.log 2>&1 & echo $! > pub-<camera_id>.pid)
```

Relay one RTSP path into another MediaMTX with the same input arguments the backend relay uses, including the 15-second socket timeout.

```bash
(ffmpeg -nostdin -loglevel level+warning -rtsp_transport tcp -timeout 15000000 -i rtsp://127.0.0.1:18566/gov-camera-<camera_id> -c copy -f rtsp -rtsp_transport tcp rtsp://127.0.0.1:18554/<camera_id> > relay-<camera_id>.log 2>&1 & echo $! > relay-<camera_id>.pid)
```

See what ffmpeg writes at each log level when an RTSP source refuses the connection. The relay logs at `fatal` because lower levels print the input URL with its credentials.

```bash
for lvl in error fatal panic; do echo "--- -loglevel $lvl ---"; ffmpeg -nostdin -loglevel $lvl -rtsp_transport tcp -i 'rtsp://<user>:<password>@127.0.0.1:9/stream/x' -c copy -f null - 2>&1 | head -5; done
```

Make a 20-second synthetic 1080p50 clip at 4 Mbps for decode and worker tests.

```bash
ffmpeg -nostdin -hide_banner -loglevel error -y -f lavfi -i "testsrc2=size=1920x1080:rate=50,noise=alls=12:allf=t" -t 20 -c:v libx264 -preset veryfast -profile:v high -b:v 4M -maxrate 4M -bufsize 8M -g 100 -pix_fmt yuv420p synth_1080p50.mp4
```

Run one ANPR worker for 25 seconds against a local RTSP path, reporting to a dead address, to read its telemetry (fps, transport, time anchor) without a backend.

```bash
cd multi-object-tracking && SENTINEL_FORCE_CPU_PLATES=1 OPENCV_FFMPEG_CAPTURE_OPTIONS="timeout;60000000|rw_timeout;60000000|live_start_index;-1|rtsp_transport;tcp" .venv/bin/python -u observation_worker.py --camera-id t1-scratch --url rtsp://127.0.0.1:18554/t1 --report-to http://127.0.0.1:9 --model yolo11x-veh5-960-20260913-232921_best.pt --tracker trackers/fast.yaml --open-timeout 30 --evidence-dir <SCRATCH>/evidence --telemetry-mode vehicle --telemetry-dir <SCRATCH>/telemetry --duration 25
```

### HLS checks

Fetch a government relay playlist with response headers.

```bash
curl -s -i -m 3 http://127.0.0.1:8900/gov-camera-<camera_id>/index.m3u8 | head -30
```

Time a playlist fetch, following redirects. A cold path used to wait for a viewer before `hlsAlwaysRemux` was set.

```bash
curl -s -L -m 5 -w "\n[total %{time_total}s, code %{http_code}, redirects %{num_redirects}]\n" http://127.0.0.1:8900/gov-camera-<camera_id>/index.m3u8
```

Confirm the generated government relay config builds HLS from publish.

```bash
grep -c hlsAlwaysRemux recorded-streams/_relay/mediamtx.yml
```

Make a tiny HLS stream with date tags, to test the worker's time anchoring offline.

```bash
ffmpeg -hide_banner -loglevel error -y -f lavfi -i "testsrc=duration=3:size=160x120:rate=10" -c:v mpeg2video -f hls -hls_time 1 -hls_flags program_date_time out.m3u8
```

### Recorded clips and government mode footage

Government mode copies clips to the stream without transcoding, so each clip must be H.264 with no B-frames and a keyframe every 2 seconds.

Print codec, size, frame rate, B-frame flag and duration for every recorded clip.

```bash
for f in recorded-streams/camera-cam*-180s.mp4; do echo "$(basename $f | cut -d- -f2) $(ffprobe -v error -select_streams v:0 -show_entries stream=codec_name,width,height,avg_frame_rate,has_b_frames:format=duration -of csv=p=0 "$f" | tr '\n' ' ')"; done
```

Print profile, bitrate and pixel format for one clip.

```bash
ffprobe -v error -select_streams v:0 -show_entries stream=codec_name,profile,has_b_frames,bit_rate,pix_fmt -of csv=p=0 recorded-streams/<clip>.mp4
```

Count I, P and B pictures in the first 20 seconds. Any B means WebRTC readers will be closed.

```bash
ffprobe -v error -select_streams v:0 -show_entries frame=pict_type -of csv=p=0 -read_intervals "%+20" recorded-streams/<clip>.mp4 | sort | uniq -c
```

Print the first keyframe times, to check the 2-second spacing HLS segments are cut on.

```bash
ffprobe -v error -select_streams v:0 -skip_frame nokey -show_entries frame=pts_time -of csv=p=0 -read_intervals "%+40" recorded-streams/<clip>.mp4 | head -8
```

Count keyframes in a clip.

```bash
ffprobe -v error -select_streams v:0 -show_entries packet=flags -of csv=p=0 <clip>.mp4 | grep -c K
```

Check whether a clip has an audio track.

```bash
ffprobe -v error -select_streams a -show_entries stream=codec_name -of csv=p=0 recorded-streams/<clip>.mp4
```

Record packet timestamps from a live RTSP path to a CSV, to check that PTS keeps advancing across a loop restart.

```bash
(ffprobe -v error -rtsp_transport tcp -select_streams v:0 -show_entries packet=pts_time,dts_time,flags -of csv=p=0 rtsp://127.0.0.1:18566/gov-camera-<camera_id> > packets-<camera_id>.csv 2> packets-<camera_id>.err & echo $! > probe-<camera_id>.pid)
```

Re-encode a clip so government mode can play it: no B-frames, a keyframe every 2 seconds, every frame kept with its own timestamp. From `docs/webrtc-relay-testing.md`.

```bash
ffmpeg -i in.mp4 -map 0:v:0 -an -c:v libx264 -preset medium -crf 18 -bf 0 -force_key_frames "expr:if(isnan(prev_forced_t),1,gte(t,prev_forced_t+2))" -forced-idr 1 -x264-params scenecut=0 -pix_fmt <source-pix-fmt> -fps_mode passthrough -movflags +faststart out.mp4
```

Compare a re-encoded clip with its original over a 12-second window, as SSIM and PSNR.

```bash
nice -n 15 ffmpeg -hide_banner -nostdin -threads 2 -ss 60 -t 12 -i <reencoded>.mp4 -ss 60 -t 12 -i <original>.mp4 -lavfi "[0:v][1:v]ssim;[0:v][1:v]psnr" -f null - 2>&1 | grep -E "SSIM|PSNR"
```

To start, inspect or stop the government feed relay, see [MediaMTX and the relays](#mediamtx-and-the-relays).

Record one authorised clip cycle from the sandbox HLS feeds into the local recording directory. Needs `SANDBOX_CATALOGUE_URL` and `SANDBOX_BROWSER_BASE_URL` in the environment. Do not add `--all` unless that load is authorised. The flags come from the script; no logged session ran it.

```bash
cd multi-object-tracking && .venv/bin/python record_live_clips.py --authorised-recording --once
```

### Relay and worker logs

Mask every URL in a command's output before reading or pasting it.

```bash
<command> 2>&1 | sed -E 's#(rtsps?|https?)://[^ ]*#<url>#g'
```

Count log lines that carry a stream URL with credentials in it. The answer should be 0.

```bash
cat multi-object-tracking/worker_logs/*.log 2>/dev/null | grep -cE "rtsps?://[^/ ]*:[^/ ]*@"
```

Find relays the gateway refused with `401`. This is the watch-time cooldown, or a wrong sign-in pair in `backend/.env`.

```bash
cd multi-object-tracking/worker_logs && grep -c "401" webrtc-relay-*.log | grep -v ":0"
```

Find relays that could not reach the local MediaMTX.

```bash
cd multi-object-tracking/worker_logs && grep -c "Connection refused" webrtc-relay-*.log | grep -v ":0"
```

Count the times a relay stopped itself because its source's timestamps stepped back.

```bash
grep -c "went backwards" multi-object-tracking/worker_logs/webrtc-relay-cam*.log 2>/dev/null
```

Count ffmpeg timestamp warnings in scratch relay logs.

```bash
grep -c "Non-monoton" relay-*.log
```

Count WebRTC readers that MediaMTX closed because of B-frames.

```bash
grep -ci "b-frames" multi-object-tracking/worker_logs/mediamtx.log recorded-streams/_relay/mediamtx.log
```

Group MediaMTX session closes by reason.

```bash
grep "closed" multi-object-tracking/worker_logs/mediamtx.log | sed -E 's/.*closed: //' | sed -E 's/session [0-9a-f]+//' | sort | uniq -c | cut -c1-200
```

Read the last lines of the government relay's MediaMTX log with URLs masked.

```bash
sed -E 's#(rtsp|http)s?://[^ )"]*#<URL>#g' recorded-streams/_relay/mediamtx.log | tail -15 | cut -c1-260
```

Pull a worker's connection, frame rate and summary lines from its log.

```bash
grep -a -n -E "^\[Worker\]|FPS|anchor|stalled|Done|End-to-end|Inference only|Plates reported" multi-object-tracking/worker_logs/camera-<camera_id>-vehicle.log | sed -E 's#(rtsp|rtsps|http|https)://[^ ]+#<url>#g' | cut -c1-220 | head -120
```

Count stream stalls a worker logged.

```bash
grep -a -c "stream stalled" multi-object-tracking/worker_logs/camera-<camera_id>-person.log
```

### Decode cost

Time a decode of one clip several ways (software one thread, software plus BGR conversion as OpenCV does it, VideoToolbox, keyframes only, demux only).

```bash
F=.fixtures/investigate/base_clip.mp4; b(){ echo "## $1"; shift; ffmpeg -hide_banner -nostdin -loglevel error -benchmark "$@" 2>&1 | grep -E "bench: utime|frame=" | tail -2; }; b "sw 1 thread" -threads 1 -i $F -an -f null -; b "sw 1 thread + bgr24" -threads 1 -i $F -an -pix_fmt bgr24 -f null -; b "videotoolbox" -hwaccel videotoolbox -i $F -an -f null -; b "videotoolbox + bgr24" -hwaccel videotoolbox -i $F -an -pix_fmt bgr24 -f null -; b "keyframes only" -threads 1 -skip_frame nokey -i $F -an -fps_mode passthrough -pix_fmt bgr24 -f null -; b "demux only" -i $F -an -c copy -f null -
```

### Stream test scripts

Read real local streams with the workers' feed reader: mixed codecs and sizes, PTS timing, joining in the middle of a GOP, feed restart. Takes about a minute and needs `mediamtx` and `ffmpeg`.

```bash
multi-object-tracking/.venv/bin/python multi-object-tracking/local_feed_test.py
```

The same, plus a short ANPR worker run on one of the streams. About 90 seconds.

```bash
multi-object-tracking/.venv/bin/python multi-object-tracking/local_feed_test.py --worker
```

Offline timing checks for the feed reader: playlist dates, per-frame time across a discontinuity, fetch pacing, reconnect backoff.

```bash
multi-object-tracking/.venv/bin/python multi-object-tracking/camera_feeds_timing_test.py
```

Only the date-parsing checks, on an interpreter without OpenCV.

```bash
python3.13 multi-object-tracking/camera_feeds_timing_test.py --parse-only
```

Offline check of the order the reader tries sources in, and what a failed open leaves in the log.

```bash
multi-object-tracking/.venv/bin/python multi-object-tracking/camera_feeds_transport_test.py
```

Offline checks of the HLS proxy: path containment, short playlist and key caching, segment streaming, a camera whose stream address changes.

```bash
backend/.venv/bin/python backend/scripts/hls_proxy_path_test.py
```

Offline check of the WebRTC relay budget: one relay per camera, eviction at the cap, a dead relay replaced.

```bash
backend/.venv/bin/python backend/scripts/webrtc_relay_budget_test.py
```

Offline check of the WHEP route's "RTSP is down" switch.

```bash
backend/.venv/bin/python backend/scripts/webrtc_rtsp_down_test.py
```

Offline check that a camera and its analytics workers share one relay.

```bash
backend/.venv/bin/python backend/scripts/analytics_shared_relay_test.py
```

WHEP relay smoke test through a real browser engine with a synthetic HLS source. Needs a running backend, Postgres, `mediamtx`, `ffmpeg` and Playwright, and skips cleanly if any is missing.

```bash
cd backend && .venv/bin/python scripts/webrtc_relay_smoke_test.py
```

## Analytics workers

The workers have their own heavy venv at `multi-object-tracking/.venv`, separate from `backend/.venv`. In normal use the backend starts them. The commands here are for setup, tests and hand runs. The stream-facing tests are under [Stream test scripts](#stream-test-scripts).

### Worker environment

Create the worker venv and install the macOS package set (from `multi-object-tracking/README.md`; do not install `requirements.txt` unchanged on a Mac, it pins CUDA packages). Both venvs on the owner's Mac are Python 3.10.11, while the READMEs and CI say 3.13.

```bash
cd multi-object-tracking && python3.13 -m venv .venv && .venv/bin/python -m pip install --upgrade pip && .venv/bin/python -m pip install torch torchvision ultralytics opencv-python numpy fast-alpr onnxruntime
```

Check that PyTorch sees Apple Metal. If it prints False the worker runs on CPU and will not keep up with a live feed.

```bash
multi-object-tracking/.venv/bin/python -c "import torch; print(torch.__version__); print('MPS available:', torch.backends.mps.is_available())"
```

Print the Ultralytics version and confirm the plate reader imports.

```bash
multi-object-tracking/.venv/bin/python -c "import ultralytics, fast_alpr; print(ultralytics.__version__)"
```

List the installed versions of the packages that matter for decoding and inference.

```bash
multi-object-tracking/.venv/bin/python -m pip list 2>/dev/null | grep -i -E "^(av|opencv|torch|ultralytics|onnxruntime|numpy|coremltools|fast)[-a-z_]* "
```

Show which FFmpeg libraries this OpenCV build links against. Use it when a codec or RTSP option behaves differently from the `ffmpeg` binary.

```bash
multi-object-tracking/.venv/bin/python -c "
import cv2, re
print('cv2', cv2.__version__)
for line in cv2.getBuildInformation().splitlines():
    if re.search(r'FFMPEG|avcodec|avformat|avutil|swscale', line): print(line.strip())"
```

List the weights present. `*.pt` and `*.onnx` are gitignored, so a fresh clone has none.

```bash
ls -la multi-object-tracking/*.pt multi-object-tracking/*.onnx 2>/dev/null
```

List the plate detector and OCR models that `fast-alpr` downloaded on first use.

```bash
ls -la ~/.cache/open-image-models ~/.cache/fast-plate-ocr 2>/dev/null
```

Print the class table and training size stored inside a weights file. Run it before pointing a worker at a new checkpoint, because class ids differ between stock COCO and the fine-tuned file.

```bash
cd multi-object-tracking && .venv/bin/python - <<'EOF' 2>&1 | grep -v Warning | tail -15
from ultralytics import YOLO
m = YOLO("yolo11x-veh5-960-20260913-232921_best.pt")
print("task:", m.task)
print("names:", m.names)
a = getattr(m.model, "args", {})
print("imgsz:", a.get("imgsz") if isinstance(a, dict) else getattr(a, "imgsz", None))
EOF
```

### Worker checks

Offline test of the payload a worker posts. Needs no stream, model or backend.

```bash
multi-object-tracking/.venv/bin/python multi-object-tracking/worker_payload_test.py
```

Check that every worker entry point still imports and parses its arguments. This is the quick check after editing shared modules.

```bash
cd multi-object-tracking && for f in observation_worker person_observation_worker suspicious_observation_worker recording_ingest_worker test_finetuned; do printf '%s ' $f; .venv/bin/python $f.py --help >/dev/null 2>&1 && echo ok || echo FAIL; done
```

Byte-compile the worker modules without running them.

```bash
cd multi-object-tracking && .venv/bin/python -m py_compile person_observation_worker.py suspicious_observation_worker.py observation_worker.py recording_ingest_worker.py camera_feeds.py tracking_common.py plates.py
```

### Running a worker by hand

The basic 25-second run against a scratch RTSP path is under [Synthetic streams on a scratch MediaMTX](#synthetic-streams-on-a-scratch-mediamtx). `--report-to http://127.0.0.1:9` points at a closed port so nothing is posted.

Longer run with stock weights, for a stock against fine-tuned comparison on the same camera. Start one of each at once with different scratch folders and compare the telemetry.

```bash
cd multi-object-tracking && SENTINEL_FORCE_CPU_PLATES=1 OPENCV_FFMPEG_CAPTURE_OPTIONS="timeout;60000000|rw_timeout;60000000|live_start_index;-1|rtsp_transport;tcp" .venv/bin/python -u observation_worker.py --camera-id <camera_id> --url rtsp://127.0.0.1:18554/<path> --report-to http://127.0.0.1:9 --model yolo11x.pt --tracker trackers/fast.yaml --open-timeout 60 --duration 245 --telemetry-mode manual --telemetry-dir <SCRATCH>/tele-stock > <SCRATCH>/stock.log 2>&1
```

Read the frame rate and time anchoring a running worker has published.

```bash
python3 -c "
import json
d = json.load(open('<SCRATCH>/telemetry/camera-<camera_id>-vehicle.status.json'))
print({k: d.get(k) for k in ('mode','fps','time_source','source_transport','time_anchored','reconnects','frame_width','frame_height')})"
```

Pull the end of run summary out of a worker log, with any URL masked.

```bash
grep -E "End-to-end|Inference only|Connected|epoch|Plates reported|gave up" <SCRATCH>/worker.log | sed -E 's#[a-zA-Z]+://[^ )"]*#<url>#g'
```

Count failed reports in a worker log.

```bash
grep -c 'POST failed' <SCRATCH>/worker.log
```

Follow the log of a worker the backend started.

```bash
tail -f multi-object-tracking/worker_logs/camera-<camera_id>-vehicle.log
```

List the backend's worker logs, telemetry files and relay logs, newest first.

```bash
ls -t multi-object-tracking/worker_logs
```

List the workers and relays that are running, with elapsed time and URLs masked.

```bash
ps -axo pid,etime,command | grep -E "[o]bservation_worker|[r]ecording_ingest_worker|[s]tream_loop|[m]ediamtx" | sed -E 's#[a-zA-Z]+://[^ )"]*#<url>#g' | cut -c1-220
```

Find where a real plate sits in a still image and write the box as JSON. `backend/scripts/build_live_test_fixture.py` uses it to build the live test fixture.

```bash
cd multi-object-tracking && .venv/bin/python detect_plate_bbox.py --image <path>.jpg --out <path>.json
```

### Documented but not run in any session

These come from script headers and READMEs. They are listed so the reference is complete, but no logged session executed them.

Run the offline ingest worker on one normalised recording. The backend normally starts it for Investigate.

```bash
cd multi-object-tracking && .venv/bin/python recording_ingest_worker.py --run-id <run_id> --video-path <normalised>.mp4 --report-to http://127.0.0.1:8000 --kind vehicle --model yolo11x.pt --tracker trackers/fast.yaml --imgsz 960 --frame-stride 1
```

Compute the appearance embedding for one query image. The backend calls it as a subprocess for person search.

```bash
cd multi-object-tracking && .venv/bin/python person_search.py --image <query>.jpg
```

Try the fine-tuned model on one video file with a per class summary. Pass `--source` and `--model`; the script's defaults point at files that are not on this machine.

```bash
cd multi-object-tracking && .venv/bin/python test_finetuned.py --source <video>.mp4 --model yolo11x-veh5-960-20260913-232921_best.pt --benchmark
```

Bake the footage and detections that the client's `/live/wow` page replays. Output goes to `client/public/wow/`, which is gitignored and absent on this machine.

```bash
cd multi-object-tracking && .venv/bin/python wow_bake.py --plate <plate> --clips ../recorded-streams/<folder>
```

Fine-tuning ran on a teammate's NVIDIA machine. Run these from `multi-object-tracking/finetune/` (`finetune/README.md` writes them for PowerShell).

Check the machine before a long training run. It changes nothing and must print GREEN.

```bash
python scripts/preflight.py
```

Preview the dataset build, then build it.

```bash
python scripts/prepare_dataset.py --dry-run
```

```bash
python scripts/prepare_dataset.py --force
```

Measure images per second and peak VRAM for a candidate before choosing training settings.

```bash
python scripts/benchmark_train.py --candidates yolo11x.pt:960:2 --workers 1
```

Run the three epoch smoke training, then the full run, then resume after a stop.

```bash
python scripts/train.py --smoke
```

```bash
python scripts/train.py
```

```bash
python scripts/train.py --resume runs/<name>/weights/last.pt
```

Evaluate a checkpoint against the baseline on the test split, and on real night CCTV as recall only.

```bash
python scripts/evaluate.py --model weights/<name>_best.pt
```

```bash
python scripts/evaluate.py --model weights/<name>_best.pt --split bench_night --recall-only
```

## Recorded clips and footage prep

Recorded clips live in `recorded-streams/` (gitignored) as `camera-<camera_id>-<utc>-180s.mp4` with a `.json` sidecar. The codec checks and the re-encode recipe are under [Recorded clips and government mode footage](#recorded-clips-and-government-mode-footage).

Confirm the clip folder is ignored before copying footage in.

```bash
git check-ignore -v recorded-streams/x.mp4
```

Grab one frame from each clip and tile them into a contact sheet, to check quickly what each camera shows.

```bash
mkdir -p <SCRATCH>/frames && for c in 01 02 03 04 05 06 07 08 09 10; do f=$(ls recorded-streams/camera-cam$c-*-180s.mp4 | tail -1); nice -n 15 ffmpeg -hide_banner -loglevel error -nostdin -y -ss 90 -i "$f" -frames:v 1 -vf "scale=640:360,drawtext=text='cam$c':fontsize=28:fontcolor=yellow:x=8:y=8" <SCRATCH>/frames/c$c.png; done; nice -n 15 ffmpeg -hide_banner -loglevel error -nostdin -y -i <SCRATCH>/frames/c%02d.png -vf "tile=2x5" -frames:v 1 <SCRATCH>/frames/sheet.png
```

Cut one still at a given second, scaled down, to look at a single moment.

```bash
ffmpeg -v error -y -ss 150 -i "<clip>.mp4" -frames:v 1 -vf scale=1280:-2 <SCRATCH>/frame.jpg
```

Zip the clip folder for a teammate without recompressing video and without relay state or partial files, then test the archive.

```bash
zip -0 -q -r ~/Desktop/recorded-streams-reencoded.zip recorded-streams -x "recorded-streams/_relay/*" "*.DS_Store" "*.partial.mp4" && unzip -tq ~/Desktop/recorded-streams-reencoded.zip | tail -1
```

List what an archive holds before unpacking it.

```bash
unzip -l ~/Desktop/recorded-streams-reencoded.zip
```

Checksum clips to prove a copy matches the original.

```bash
shasum recorded-streams/camera-<camera_id>-*.mp4
```

Make a tiny synthetic clip with an exact frame count, for test fixtures.

```bash
ffmpeg -hide_banner -loglevel error -y -f lavfi -i testsrc2=size=1280x720:rate=25 -frames:v 150 -c:v libx264 -pix_fmt yuv420p <SCRATCH>/clip.mp4
```

## System tools and services

Install the system packages (from `backend/README.md` and `docs/webrtc-relay-testing.md`).

```bash
brew install postgresql@17 postgis ffmpeg mediamtx
```

Show the installed MediaMTX formula and version.

```bash
brew info mediamtx | head -12
```

List the protocols this FFmpeg build supports.

```bash
ffmpeg -hide_banner -protocols 2>/dev/null | grep -E "rtsp|hls|srt|udp"
```

Docker, docker compose and pre-commit are not used in this repo, and no session ran them.

## Environment and secret files

`backend/.env` is the only secrets file and it is gitignored. Never print its values.

Confirm the file is ignored.

```bash
git check-ignore -v backend/.env
```

List which variables are set, names only.

```bash
grep -E '^[A-Z_]+=' backend/.env | cut -d= -f1
```

Show the file's shape with every value hidden.

```bash
sed 's/=.*/=<redacted>/' backend/.env
```

Find settings that exist in `app/config.py` but are missing from the template, and the reverse.

```bash
cd backend && comm -3 <(grep -oE '^    [a-z_]+:' app/config.py | tr -d ' :' | tr 'a-z' 'A-Z' | sort -u) <(grep -oE '^[# ]*[A-Z_]+=' .env.example | tr -d '#= ' | sort -u)
```

Set the shell environment the backend venv needs on this Mac when the shell has no user (Postgres user, and the Homebrew library path that WeasyPrint loads Pango from).

```bash
export USER=<os_user> LOGNAME=<os_user> PGUSER=<os_user> DYLD_LIBRARY_PATH=/opt/homebrew/lib
```

Define a filter that hides URLs and IP addresses, and pipe any doc, log or diff through it before printing.

```bash
mask(){ sed -E 's#(rtsp|rtsps|https?)://[^ )"`]+#<url>#g; s#[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}#<ip>#g'; }; sed -n '1,40p' docs/sandbox-access.md | mask
```

Variable names in `backend/.env.example`: `DATABASE_URL`, `SYNC_DATABASE_URL`, `SANDBOX_CATALOGUE_URL`, `SANDBOX_BROWSER_BASE_URL`, `SANDBOX_ACCESS_EMAIL`, `SANDBOX_ACCESS_PASSWORD`, `SANDBOX_STREAM_HOST`, `SANDBOX_RTSP_PORT`, `SANDBOX_WEBRTC_PORT`, `SURVEY_DIR`, `SUPER_ADMIN_EMAIL`, `SUPER_ADMIN_PASSWORD`, `SUPER_ADMIN_NAME`, `AUTH_COOKIE_SECURE`, `AUTH_SESSION_HOURS`, `AUDIT_ARCHIVE_DIR`, `WORKER_API_TOKEN`, `MAX_CONCURRENT_VEHICLE_WORKERS`, `MAX_CONCURRENT_PERSON_WORKERS`, `MAX_CONCURRENT_SUSPICIOUS_WORKERS`, `MAX_CONCURRENT_VEHICLE_FINETUNED_WORKERS`, `OPENROUTER_API_KEY`, `OPENROUTER_MODEL`, `MEDIAMTX_RTSP_PORT`, `MEDIAMTX_API_PORT`, `MAX_CONCURRENT_WEBRTC_RELAYS`, `MEDIAMTX_BIN`. Scratch backends also set `RECORDINGS_DIR` and `EVIDENCE_DIR`.

Variables the workers read: `SENTINEL_WORKER_API_TOKEN` (the backend passes it in), `SENTINEL_FORCE_CPU_PLATES`, `SENTINEL_HLS_BASE_URL`, `SENTINEL_HTTP_COOKIE`, `SENTINEL_CATALOGUE_URL`, `SENTINEL_LOGIN_URL`, `SENTINEL_ACCESS_PASSWORD`, `OPENCV_FFMPEG_CAPTURE_OPTIONS`. Ultralytics also honours `YOLO_OFFLINE=1`, which stops it trying to download weights.

## Git workflow

`main` is the only long lived branch. Work goes on short branches named `feat/`, `fix/`, `docs/`, `chore/` or `spike/` (see `CONTRIBUTING.md`). Commit messages are short and carry no Co-Authored-By line.

### Where am I

Show changed files and the branch's position against its remote.

```bash
git status -sb
```

Show only tracked changes, hiding untracked files.

```bash
git status --short | grep -v '^??'
```

Print the current commit and branch.

```bash
echo "$(git rev-parse --short HEAD) on $(git branch --show-current)"
```

List local and remote branches with what they track.

```bash
git branch -vv
```

```bash
git branch -a
```

### Syncing with teammates

Fetch and count commits on each side. The first number is local only, the second is remote only.

```bash
git fetch origin -q && git rev-list --left-right --count main...origin/main
```

Fetch every remote and drop branches that were deleted upstream.

```bash
git fetch --all --prune
```

List the incoming commits with date and author.

```bash
git log --format='%h %ad %an %s' --date=short main..origin/main
```

List local commits that are not pushed yet.

```bash
git log --oneline origin/main..main
```

List files changed on both sides since the fork point. These are the likely conflicts.

```bash
B=$(git merge-base main origin/main) && comm -12 <(git diff --name-only $B origin/main | sort) <(git diff --name-only $B main | sort)
```

Test whether a branch merges cleanly without touching the working tree.

```bash
git merge-tree --write-tree main origin/<branch> >/dev/null 2>&1 && echo "merges cleanly" || echo "CONFLICTS"
```

Name the files that would conflict.

```bash
git merge-tree --write-tree --name-only main origin/<branch> 2>/dev/null | sed -n '2,20p'
```

Rebase local commits onto the remote.

```bash
git pull --rebase origin main
```

Move an untracked local file out of the way when the remote now tracks a file with the same path, then pull. This is the fix for "untracked file would be overwritten", and it is where `record_live_clips.local-backup.py` came from.

```bash
mv multi-object-tracking/record_live_clips.py multi-object-tracking/record_live_clips.local-backup.py && git pull --rebase origin main
```

After fixing a conflicted file during a rebase, stage it and continue without opening an editor.

```bash
git add <file> && GIT_EDITOR=true git rebase --continue
```

Check that no conflict markers were left anywhere.

```bash
grep -rln "^<<<<<<< \|^>>>>>>> " . 2>/dev/null | grep -v "node_modules\|/.venv/\|/.git/"
```

### Branches, worktrees and stashes

Start a task branch.

```bash
git switch -c fix/<defect>
```

Create a second checkout on a new branch, so two tasks can be edited side by side without stashing.

```bash
git worktree add -q -b fix/<defect> ../Sentinel-Guj-Gov-worktrees/<name> main
```

List worktrees, remove one when its branch is merged, and clear stale records.

```bash
git worktree list
```

```bash
git worktree remove ../Sentinel-Guj-Gov-worktrees/<name>
```

```bash
git worktree prune
```

Park named files with a message, leaving other changes in place.

```bash
git stash push -q -m "<what and why>" -- PROJECT_STATE.md docs/requirements.md
```

Carry uncommitted work onto another branch.

```bash
git stash push -q -m "<label>" && git switch -q <branch> && git stash pop -q
```

List stashes and look inside the newest one.

```bash
git stash list
```

```bash
git stash show -p stash@{0} --stat
```

Rebase a finished branch onto main, fast-forward main to it and delete it.

```bash
git checkout -q <branch> && git rebase main && git checkout -q main && git merge --ff-only <branch> && git branch -d <branch>
```

Merge several task branches into main one by one, each as its own merge commit, stopping at the first failure.

```bash
git switch -q main && for b in <branch1> <branch2>; do echo "=== merge $b"; git merge --no-ff --no-edit "$b" 2>&1 | tail -4 || break; done
```

Mark a safe point before a large cleanup.

```bash
git tag pre-cleanup-baseline
```

Undo a run of local commits back to that tag while keeping the changes, so they can be committed again in logical groups.

```bash
git reset -q --soft pre-cleanup-baseline && git reset -q
```

Throw away local edits to one file.

```bash
git checkout -- .claude/launch.json
```

### Committing and pushing

Preview what `git add -A` would stage.

```bash
git add -A --dry-run
```

Stage only tracked files under given paths, leaving untracked files alone.

```bash
git add -u multi-object-tracking docs/model2-build-spec.md
```

Review what is staged.

```bash
git diff --cached --stat
```

Commit with a one line message.

```bash
git commit -q -m "<area>: <what changed>"
```

Commit with a subject and body from a heredoc.

```bash
git commit -q -F - <<'MSG'
<area>: <what changed>

<why, in two or three plain lines>
MSG
```

Count unpushed commits that carry a co-author line. It should print 0.

```bash
git log origin/main..main --format=%B | grep -ci '^co-authored-by'
```

Push, then confirm both sides are level.

```bash
git push origin main && git rev-list --left-right --count origin/main...main
```

Stop tracking a file that should never have been committed, keeping it on disk.

```bash
git rm -q --cached '<path>'
```

### Reading history

Show the last few commits.

```bash
git log --oneline -6
```

Show recent commits that touched given files.

```bash
git log --format='%h %ad %s' --date=short -3 -- backend/app/routers/hls_proxy.py
```

Print a file as it was at a commit, or just before one.

```bash
git show HEAD:multi-object-tracking/camera_feeds.py
```

```bash
git show <sha>^:multi-object-tracking/observation_worker.py
```

Show what one commit changed in one file.

```bash
git show <sha> -- multi-object-tracking/camera_feeds.py
```

Show a commit's author, date, message and file list.

```bash
git show --stat --format='%H%n%an%n%ad%n%s%n%n%b' --date=iso <sha>
```

Find the commit that added or removed an exact string.

```bash
git log -S"<exact string>" --format='%h %ad %s' --date=short -- <path>
```

Find who last changed a line range.

```bash
git blame -s -L 388,394 multi-object-tracking/observation_worker.py
```

List the files in another branch without checking it out.

```bash
git ls-tree -r --name-only origin/<branch>
```

Check whether a commit is already in the current branch.

```bash
git merge-base --is-ancestor <sha> HEAD && echo included
```

Search tracked files only, which skips venvs, `node_modules` and ignored media.

```bash
git grep -n "<pattern>" -- frontend-v3/src client/src backend/scripts
```

Explain why a path is ignored.

```bash
git check-ignore -v backend/evidence backend/recordings multi-object-tracking/worker_logs
```

### GitHub CLI

Confirm `gh` is logged in.

```bash
gh auth status
```

Check the CI result for the latest pushes to main.

```bash
gh run list --branch main --limit 3 --json databaseId,status,conclusion,name,headSha,url
```

## Repo-wide checks before a commit

CI (`.github/workflows/ci.yml`) runs lint and build for both consoles, the backend script suites against Postgres, and `pytest`. The frontend and backend halves are in their own sections; these are the checks that span the repo. `ruff` and `pyflakes` were tried in several sessions but neither is installed or configured, so the byte compile under [Test suites](#test-suites) is the Python syntax check.

Check the diff for whitespace errors and leftover conflict markers.

```bash
git diff --check && echo "diff-check ok"
```

Confirm the CI workflow still parses after editing it.

```bash
multi-object-tracking/.venv/bin/python -c "import yaml; yaml.safe_load(open('.github/workflows/ci.yml')); print('ci yaml ok')"
```

Count em dashes in added lines. Project docs are written without them.

```bash
git diff -U0 | grep '^+' | grep -c "—"
```

Scan added lines for URLs, credentials, coordinates and plate-like strings before staging.

```bash
git diff -U0 | grep '^+' | grep -nEi "(rtsp|rtsps|https?)://|password|token=|[0-9]{2}\.[0-9]{3,},|GJ[ -]?[0-9]{2}" | cut -c1-200
```

Scan the diff plus new untracked files for secrets, ignoring loopback and example hosts. It prints matching lines, so read the output privately.

```bash
{ git diff; git ls-files --others --exclude-standard -- backend multi-object-tracking docs .github | xargs cat; } | grep -n -i -E '^\+.*(rtsp://|https?://|password|passwd|token|secret|api[_-]?key|bearer)' | grep -v -i -E 'example\.(com|org|net|invalid)|127\.0\.0\.1|localhost|\.test\b' | cut -c1-180
```

Search all history for well known key formats.

```bash
for pat in 'sk-or-v1' 'BEGIN [A-Z ]*PRIVATE KEY' 'AKIA[0-9A-Z]{16}' 'ghp_[A-Za-z0-9]{30}'; do echo "== $pat"; git log --all --oneline -G"$pat" -- . ':!*package-lock.json' | head -5; done
```

Print every requirement ID with its status from the ledger in `docs/requirements.md`.

```bash
grep -E '^\| *`(GOV|TEAM)' docs/requirements.md | awk -F'|' '{id=$2; st=$(NF-1); gsub(/^ +| +$/,"",id); gsub(/^ +| +$/,"",st); printf "%-16s %s\n", id, substr(st,1,110)}'
```

Show one requirement row.

```bash
grep -n '^| `GOV-ING-012`' docs/requirements.md | cut -c1-900
```

## Diagnostics

Print CPU model, core counts (performance and efficiency) and memory size.

```bash
sysctl -n machdep.cpu.brand_string hw.ncpu hw.perflevel0.physicalcpu hw.perflevel1.physicalcpu hw.memsize
```

Show load, CPU use, physical memory, swap and memory pressure in one go. Run it before blaming a slow worker on the code.

```bash
sysctl vm.swapusage; top -l 1 -n 0 | grep -E "PhysMem|Load Avg|CPU usage"; memory_pressure 2>/dev/null | tail -1
```

Show the load average alone.

```bash
uptime
```

List the twelve largest processes by memory, names only.

```bash
ps -axo rss,comm | sort -nr | head -12 | awk '{n=split($2,a,"/"); printf "%6.0f MB  %s\n", $1/1024, a[n]}'
```

Show memory and CPU for the project's own processes, with arguments hidden.

```bash
ps -axo pid=,rss=,pcpu=,comm= | awk '/[Pp]ython|uvicorn|mediamtx|ffmpeg|postgres/ {printf "%s %.0fMB %s%% %s\n",$1,$2/1024,$3,$4}'
```

Show the GPU chip and Metal support.

```bash
system_profiler SPDisplaysDataType 2>/dev/null | grep -E "Chipset|Cores|Metal"
```

Show free disk space on the project volume.

```bash
df -h . | tail -1
```

Show how much disk the recordings, survey stills and clips are using.

```bash
du -sh backend/recordings backend/survey recorded-streams 2>/dev/null
```

List every listening TCP port with its process.

```bash
lsof -nP -iTCP -sTCP:LISTEN
```

Show when one process started and its full command line.

```bash
ps -o pid,ppid,lstart,command -p <pid>
```

Show when files were last modified, to tell a stale log from a live one.

```bash
stat -f "%Sm %N" -t "%Y-%m-%d %H:%M:%S" multi-object-tracking/worker_logs/*.log
```

Find a file by name anywhere on the Mac through Spotlight.

```bash
mdfind -name "<name>"
```
