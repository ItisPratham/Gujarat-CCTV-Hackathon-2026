"""Stage 1 -- catalogue sync.

Fetches /api/ingest and upserts every camera, idempotent on camera_id.
Populates only the catalogue-sourced columns plus is_live, and the stream
properties the catalogue entry carries; never touches a property the entry
does not carry, survey verdicts, geocoding, or operator-supplied fields.
It opens no stream: properties the catalogue did not give are counted in
the result and derived by the probe (app/pipeline/probe.py).
Cameras that disappear from the catalogue are logged, never deleted --
the registry is the durable record even for a currently-absent camera.
"""

import logging

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.camera import PROPERTY_COLUMNS, Camera
from app.pipeline.catalogue import CatalogueCamera, fetch_catalogue
from app.pipeline.probe import LACKS_PROPERTIES
from app.schemas import SyncResult

logger = logging.getLogger("sentinel.pipeline.sync")


def catalogue_values(cam: CatalogueCamera) -> dict:
    """The columns one catalogue entry sets, on insert and on every later
    sync. A property the entry does not carry is left out, not set to None,
    so a sync never erases what a probe measured. One it does carry is
    written and marks the camera's properties as the catalogue's."""
    values = dict(
        camera_number=cam.camera_number,
        name=cam.name,
        location_text=cam.location,
        rtsp_url=cam.rtsp_url,
        hls_url=cam.hls_url,
        webrtc_url=cam.webrtc_url,
        is_live=cam.live,
    )
    properties = {col: getattr(cam, col) for col in PROPERTY_COLUMNS if getattr(cam, col) is not None}
    if properties:
        values.update(properties, properties_source="catalogue")
    return values


async def upsert_catalogue_camera(session: AsyncSession, camera_id: str, values: dict) -> None:
    stmt = insert(Camera).values(camera_id=camera_id, **values)
    stmt = stmt.on_conflict_do_update(
        index_elements=[Camera.camera_id],
        set_={col: getattr(stmt.excluded, col) for col in values},
    )
    await session.execute(stmt)


async def count_lacking_properties(session: AsyncSession, camera_ids) -> int:
    """How many of these cameras still need a probe for their properties."""
    return await session.scalar(
        select(func.count()).select_from(Camera).where(Camera.camera_id.in_(camera_ids), LACKS_PROPERTIES)
    )


async def run_catalogue_sync(session: AsyncSession) -> SyncResult:
    cameras = await fetch_catalogue()

    existing_ids = set((await session.execute(select(Camera.camera_id))).scalars().all())
    # Manually-registered cameras (see routers/cameras.py) were never in the
    # catalogue to begin with -- they're not "disappeared", they just aren't
    # this connector's concern.
    existing_ids = {cid for cid in existing_ids if not cid.startswith("manual-")}
    fetched_ids = {c.camera_id for c in cameras}

    inserted = 0
    updated = 0

    for cam in cameras:
        await upsert_catalogue_camera(session, cam.camera_id, catalogue_values(cam))
        if cam.camera_id in existing_ids:
            updated += 1
        else:
            inserted += 1

    disappeared = sorted(existing_ids - fetched_ids)
    if disappeared:
        logger.warning(
            "catalogue sync: %d camera(s) no longer present in the catalogue (rows retained): %s",
            len(disappeared),
            ", ".join(disappeared),
        )

    properties_missing = await count_lacking_properties(session, fetched_ids)
    await session.commit()

    return SyncResult(
        fetched=len(cameras),
        inserted=inserted,
        updated=updated,
        disappeared=disappeared,
        properties_missing=properties_missing,
    )
