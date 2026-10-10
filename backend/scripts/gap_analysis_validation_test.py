#!/usr/bin/env python3
"""Fast offline checks of the gap report's age and scope logic and of the
registry's input bounds.

Run from the repository root:
    backend/.venv/bin/python backend/scripts/gap_analysis_validation_test.py

No database, sandbox, or running backend is required: cameras are unsaved
model objects.
"""

import sys
from datetime import date, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from pydantic import ValidationError  # noqa: E402

from app.models.camera import Camera  # noqa: E402
from app.routers.cameras import _apply_operator_row, _export_row  # noqa: E402
from app.schemas import CameraCreate, CameraOperatorUpdate  # noqa: E402
from app.services.gap_analysis import AGEING_THRESHOLD_YEARS, build_gap_analysis_report  # noqa: E402
from app.services.html_report import render_template  # noqa: E402

TODAY = date.today()
THRESHOLD_DAYS = int(AGEING_THRESHOLD_YEARS * 365.25)


def camera(number: int, **fields) -> Camera:
    return Camera(
        camera_id=f"t-{number}", camera_number=number, name=f"T {number}", location_text="Synthetic",
        department="Police", **fields,
    )


def rejected(model, **fields) -> bool:
    try:
        model(**fields)
    except ValidationError:
        return True
    return False


def main() -> int:
    # --- age: threshold, unknown, and health kept apart -------------------
    old = camera(1, installed_on=TODAY - timedelta(days=THRESHOLD_DAYS + 2), is_live=True, transport_ok="hls")
    young_offline = camera(2, installed_on=TODAY - timedelta(days=THRESHOLD_DAYS - 30), is_live=False, transport_ok="none")
    undated_offline = camera(3, is_live=False, transport_ok="none")
    report = build_gap_analysis_report([old, young_offline, undated_offline])

    assert [a.camera_id for a in report.ageing_cameras] == ["t-1"], report.ageing_cameras
    assert report.ageing_cameras[0].age_years >= AGEING_THRESHOLD_YEARS
    # No install date is "age unknown": not ageing, however unhealthy.
    assert [a.camera_id for a in report.age_unknown_cameras] == ["t-3"], report.age_unknown_cameras
    assert report.ageing_threshold_years == AGEING_THRESHOLD_YEARS
    # Health signals alone never make a camera "ageing", and age is not a
    # health reason.
    health = {g.camera_id: g.reasons for g in report.health_gaps}
    assert "t-2" in health and "t-3" in health
    assert not any("install" in reason or "year" in reason for reasons in health.values() for reason in reasons)

    # --- scope: stated, never widened ------------------------------------
    assert report.scope_departments is None and report.scope_note.startswith("All departments")
    scoped = build_gap_analysis_report([old], {"Transport", "Police"})
    assert scoped.scope_departments == ["Police", "Transport"]
    assert "Police, Transport" in scoped.scope_note and "another department may have cameras" in scoped.scope_note
    html = render_template("gap_analysis.html", report=scoped)
    assert "no camera in scope" in html and scoped.scope_note in html
    assert "age unknown" in render_template("gap_analysis.html", report=report)

    # --- bounds on the JSON models ---------------------------------------
    for model in (CameraOperatorUpdate, lambda **f: CameraCreate(name="n", location_text="l", **f)):
        assert rejected(model, latitude=90.01) and rejected(model, latitude=-90.01)
        assert rejected(model, longitude=180.01) and rejected(model, longitude=-180.01)
        assert rejected(model, retention_days=-1)
        assert rejected(model, installed_on="not-a-date")
        assert rejected(model, installed_on=(TODAY + timedelta(days=3)).isoformat())
        ok = model(latitude=-90, longitude=180, retention_days=0, installed_on="2019-04-01")
        assert ok.installed_on == date(2019, 4, 1)

    # --- the same bounds through a CSV row --------------------------------
    target = camera(4)
    for bad in ({"latitude": "95"}, {"longitude": "-200"}, {"retention_days": "-5"}, {"installed_on": "01/04/2019"}):
        errors = _apply_operator_row(target, bad)
        assert errors and next(iter(bad)) in errors[0], (bad, errors)
    assert target.latitude is None and target.retention_days is None and target.installed_on is None
    assert _apply_operator_row(target, {"installed_on": "2019-04-01", "retention_days": "30"}) == []
    assert target.installed_on == date(2019, 4, 1) and target.retention_days == 30
    assert _export_row(target)["installed_on"] == "2019-04-01"

    print("PASS: ageing by install date, age unknown, health kept separate, scope note, JSON and CSV bounds")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
