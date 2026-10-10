"""A worker's alert must carry its own event time; the backend never stamps one.

Runs the real alerts router in a minimal app, with no database: the request
is refused at validation, before the handler runs.
"""

from __future__ import annotations

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.auth_service import require_worker_token
from app.db import get_session
from app.routers import alerts
from app.schemas import AnalyticsCountCreate, SightingCreate, SuspiciousAlertCreate

EVENT_TIME = "2026-10-10T10:00:00+00:00"


def test_suspicious_alert_without_event_time_is_refused():
    app = FastAPI()
    app.include_router(alerts.router, prefix="/api")
    app.dependency_overrides[require_worker_token] = lambda: None
    app.dependency_overrides[get_session] = lambda: None

    response = TestClient(app).post("/api/alerts/suspicious", json={"camera_id": "cam", "track_id": 7})

    assert response.status_code == 422
    assert [error["loc"] for error in response.json()["detail"]] == [["body", "event_time"]]


def test_worker_payloads_accept_time_source():
    for source in ("program_date_time", "epoch_wall_clock"):
        alert = SuspiciousAlertCreate(camera_id="cam", track_id=7, event_time=EVENT_TIME, time_source=source)
        sighting = SightingCreate(camera_id="cam", seen_at=EVENT_TIME, time_source=source)
        count = AnalyticsCountCreate(camera_id="cam", window_start=EVENT_TIME, window_end=EVENT_TIME,
                                     unique_tracks=0, peak_concurrent=0, time_source=source)
        assert alert.time_source == sighting.time_source == count.time_source == source
    # Optional: a payload from before the field existed still validates.
    assert SightingCreate(camera_id="cam", seen_at=EVENT_TIME).time_source is None
