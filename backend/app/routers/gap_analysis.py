from fastapi import APIRouter, Depends, Query
from fastapi.responses import HTMLResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth_service import AuthContext, authorised_departments, get_current_auth
from app.db import get_session
from app.models.camera import Camera
from app.services.gap_analysis import build_gap_analysis_report
from app.services.html_report import pdf_response, render_template

router = APIRouter()


async def _load_report(session: AsyncSession, auth: AuthContext):
    stmt = select(Camera)
    allowed = authorised_departments(auth)
    if allowed is not None:
        stmt = stmt.where(Camera.department.in_(allowed))
    cameras = (await session.execute(stmt.order_by(Camera.camera_number))).scalars().all()
    return build_gap_analysis_report(cameras, allowed)


@router.get("/gap-analysis")
async def gap_analysis_json(
    auth: AuthContext = Depends(get_current_auth), session: AsyncSession = Depends(get_session)
):
    report = await _load_report(session, auth)
    return {
        "generated_at": report.generated_at,
        "total_cameras": report.total_cameras,
        "scope": {
            "all_departments": report.scope_departments is None,
            "departments": report.scope_departments,
            "note": report.scope_note,
        },
        "capability_gaps": report.capability_gaps,
        "coverage": {
            "covered_districts": report.coverage_covered,
            "uncovered_districts": report.coverage_uncovered_districts,
            "unplaced_camera_count": report.unplaced_camera_count,
        },
        "ageing": {
            "threshold_years": report.ageing_threshold_years,
            "ageing_cameras": report.ageing_cameras,
            "age_unknown_cameras": report.age_unknown_cameras,
        },
        "health_gaps": report.health_gaps,
    }


@router.get("/gap-analysis/export")
async def gap_analysis_export(
    format: str = Query("html", pattern="^(html|pdf)$"),
    auth: AuthContext = Depends(get_current_auth),
    session: AsyncSession = Depends(get_session),
):
    report = await _load_report(session, auth)
    html = render_template("gap_analysis.html", report=report)

    if format == "html":
        return HTMLResponse(content=html)

    return pdf_response(html, f"sentinel-gap-analysis-{report.generated_at.strftime('%Y%m%d')}.pdf")
