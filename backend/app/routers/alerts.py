from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_session
from app.models.alert import Alert
from app.models.camera import Camera, Sighting
from app.models.watchlist import WatchlistEntry
from app.schemas import AlertOut

router = APIRouter()


def _detail_stmt():
    """Alert joined to the plate/camera/watchlist context the UI needs to
    show anything meaningful -- none of this lives on the alert row itself."""
    return (
        select(Alert, Sighting.plate, Camera.name, Camera.location_text,
               Camera.department, WatchlistEntry.reason_code, WatchlistEntry.severity)
        .join(Sighting, Sighting.id == Alert.sighting_id)
        .join(Camera, Camera.camera_id == Alert.camera_id)
        .join(WatchlistEntry, WatchlistEntry.id == Alert.watchlist_entry_id)
    )


def _to_out(row) -> AlertOut:
    alert, plate, camera_name, location_text, department, reason_code, severity = row
    return AlertOut(
        id=alert.id,
        sighting_id=alert.sighting_id,
        watchlist_entry_id=alert.watchlist_entry_id,
        camera_id=alert.camera_id,
        event_time=alert.event_time,
        match_confidence=float(alert.match_confidence) if alert.match_confidence is not None else None,
        dedup_key=alert.dedup_key,
        status=alert.status,
        acknowledged_at=alert.acknowledged_at,
        resolved_at=alert.resolved_at,
        created_at=alert.created_at,
        plate=plate,
        camera_name=camera_name,
        location_text=location_text,
        department=department,
        reason_code=reason_code,
        severity=severity,
    )


@router.get("/alerts", response_model=list[AlertOut])
async def list_alerts(
    status: str | None = None,
    camera_id: str | None = None,
    limit: int = 200,
    session: AsyncSession = Depends(get_session),
):
    stmt = _detail_stmt()
    if status is not None:
        stmt = stmt.where(Alert.status == status)
    if camera_id is not None:
        stmt = stmt.where(Alert.camera_id == camera_id)
    stmt = stmt.order_by(Alert.event_time.desc()).limit(min(limit, 1000))
    rows = (await session.execute(stmt)).all()
    return [_to_out(row) for row in rows]


async def _get_detail(session: AsyncSession, alert_id: int):
    stmt = _detail_stmt().where(Alert.id == alert_id)
    row = (await session.execute(stmt)).first()
    return row


@router.post("/alerts/{alert_id}/acknowledge", response_model=AlertOut)
async def acknowledge_alert(alert_id: int, session: AsyncSession = Depends(get_session)):
    alert = await session.get(Alert, alert_id)
    if alert is None:
        raise HTTPException(status_code=404, detail=f"Alert {alert_id} not found")
    if alert.status == "resolved":
        raise HTTPException(status_code=409, detail="Alert is already resolved")
    alert.status = "acknowledged"
    alert.acknowledged_at = datetime.now(timezone.utc)
    await session.commit()
    return _to_out(await _get_detail(session, alert_id))


@router.post("/alerts/{alert_id}/resolve", response_model=AlertOut)
async def resolve_alert(alert_id: int, session: AsyncSession = Depends(get_session)):
    alert = await session.get(Alert, alert_id)
    if alert is None:
        raise HTTPException(status_code=404, detail=f"Alert {alert_id} not found")
    alert.status = "resolved"
    alert.resolved_at = datetime.now(timezone.utc)
    await session.commit()
    return _to_out(await _get_detail(session, alert_id))
