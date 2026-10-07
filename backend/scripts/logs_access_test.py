#!/usr/bin/env python3
"""Fast offline checks that the Logs panel streams are super-admin only and carry no URLs.

Run from the repository root:
    backend/.venv/bin/python backend/scripts/logs_access_test.py

No database, network, or running backend is required. Run it from the
repository root as shown: the app reads `.env` from the working directory,
and the root has none, so the app is built on the non-routable defaults in
app/config.py and no real endpoint or credential is loaded. Every host below
is a reserved `.invalid` name.

Covers `/api/logs/backend` and `/api/logs/workers`: a department account is
refused with 403 and that refusal reaches the audit trail, a super admin gets
a stream, and no line leaves app/log_stream.py with a URL still in it.
"""

import asyncio
import logging
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi import HTTPException, Request  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import audit_middleware, log_stream  # noqa: E402
from app.auth_service import AuthContext, get_current_auth  # noqa: E402
from app.log_stream import redact_urls  # noqa: E402
from app.main import app  # noqa: E402
from app.routers import logs  # noqa: E402

HOST = "sandbox.example.invalid"
ROUTES = {"/api/logs/backend": logs.stream_backend_logs, "/api/logs/workers": logs.stream_worker_logs}
RELAY_LINE = f"[hls @ 0x1] Opening 'https://{HOST}/live/cam-21/seg00012.ts' for reading"
RELAY_LINE_REDACTED = "[hls @ 0x1] Opening 'https://<redacted> for reading"


def auth_as(role: str) -> AuthContext:
    return AuthContext(user=SimpleNamespace(role=role), grants={"Police": "operator"})


async def first_chunk(route, auth: AuthContext) -> str:
    """Open a stream and take one event. The streams never end, so nothing
    here reads one to its end."""
    response = await route(auth)
    assert response.status_code == 200 and response.media_type == "text/event-stream"
    chunk = await response.body_iterator.__anext__()
    await response.body_iterator.aclose()
    return chunk


def main() -> int:
    # --- redact_urls on the lines that actually carried endpoints ---
    cases = {
        f'HTTP Request: GET https://{HOST}/live/cam-21/index.m3u8?token=abc&v=2 "HTTP/1.1 200 OK"':
            'HTTP Request: GET https://<redacted> "HTTP/1.1 200 OK"',
        f"opening rtsp://user:pass@{HOST}:554/stream/x": "opening rtsp://<redacted>",
        f"relay RTSPS://{HOST}:8322/stream/cam-21 -> ws://127.0.0.1:8889/cam-21/whep up":
            "relay RTSPS://<redacted> -> ws://<redacted> up",
        f"[tcp @ 0x1] Connection to tcp://{HOST}:8554?timeout=0 failed: Connection refused":
            "[tcp @ 0x1] Connection to tcp://<redacted> failed: Connection refused",
        RELAY_LINE: RELAY_LINE_REDACTED,
        "camera 21 reconnect attempt 3 in 4.0s (ratio 16:9)": "camera 21 reconnect attempt 3 in 4.0s (ratio 16:9)",
    }
    for line, expected in cases.items():
        assert redact_urls(line) == expected, f"{line!r} -> {redact_urls(line)!r}"
        assert HOST not in redact_urls(line)

    # --- the backend buffer: redacted on the way in, and httpx silent ---
    seen = log_stream.backend_entries_since(0)
    last_seq = seen[-1]["seq"] if seen else 0
    logging.getLogger("sentinel.logs_access_test").info(
        "catalogue fetch failed: Client error '404 Not Found' for url 'https://%s/cameras.json'", HOST
    )
    (entry,) = log_stream.backend_entries_since(last_seq)
    assert HOST not in entry["msg"] and "https://<redacted>" in entry["msg"], entry["msg"]
    logging.getLogger("httpx").info('HTTP Request: GET https://%s/cameras.json "HTTP/1.1 200 OK"', HOST)
    assert log_stream.backend_entries_since(entry["seq"]) == [], "httpx must not log request lines at INFO"
    assert not logging.getLogger("httpcore").isEnabledFor(logging.DEBUG)

    with tempfile.TemporaryDirectory() as tmp:
        # --- the worker tail: redacted, and the backfill never opens mid-URL ---
        log_stream._WORKER_LOG_DIR = Path(tmp)
        size = len(RELAY_LINE) + 1
        assert log_stream._WORKER_BACKFILL_BYTES % size, "the backfill cut must land inside a line for this check"
        (Path(tmp) / "camera-21-vehicle.log").write_text((RELAY_LINE + "\n") * 100)
        tail = log_stream.worker_lines_since(log_stream.worker_initial_offsets())
        assert tail and {e["msg"] for e in tail} == {RELAY_LINE_REDACTED}, tail[0]

        # --- the routes, called directly: only a super admin gets a stream ---
        for path, route in ROUTES.items():
            for role in ("department_admin", "department_user"):
                try:
                    asyncio.run(route(auth_as(role)))
                except HTTPException as exc:
                    assert exc.status_code == 403, f"{path} gave {role} {exc.status_code}"
                else:
                    raise AssertionError(f"{path} must refuse a {role}")
            chunk = asyncio.run(first_chunk(route, auth_as("super_admin")))
            assert chunk.startswith("data: ") and HOST not in chunk, chunk

    # --- through the app: 403 on the wire, and the denial is audited ---
    audited = []

    async def record_audit(actor, action, target_id, result, details):
        audited.append((action, target_id, result, details["reason"]))

    async def as_department_admin(request: Request) -> AuthContext:
        auth = auth_as("department_admin")
        request.state.auth_context = auth  # what the real get_current_auth leaves for the audit middleware
        return auth

    audit_middleware._write_audit_event = record_audit  # no database here
    app.dependency_overrides[get_current_auth] = as_department_admin
    client = TestClient(app)  # no `with`: the lifespan (database, workers, mediamtx) must not run
    for path in ROUTES:
        assert client.get(path).status_code == 403, f"{path} must be 403 for a department admin"
    assert audited == [("api.access_denied", path, "denied", "authorisation") for path in ROUTES], audited

    print("PASS: log streams are super-admin only, denials are audited, and no URL leaves log_stream")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
