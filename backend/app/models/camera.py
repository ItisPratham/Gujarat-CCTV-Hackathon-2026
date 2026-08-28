from datetime import datetime

from geoalchemy2 import Geography
from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    Integer,
    Numeric,
    String,
    Text,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base

DEPARTMENTS = ("Health", "Police", "GSRTC", "Panchayat", "Municipal")
OWNERSHIPS = ("government", "private")
CAMERA_TYPES = ("fixed", "ptz", "analog", "ip")
TRANSPORTS = ("rtsp", "hls", "none")
GEOCODE_CONFIDENCES = ("exact", "approximate", "failed")
METADATA_CONFIDENCES = ("confirmed", "inferred")


class Camera(Base):
    __tablename__ = "cameras"
    __table_args__ = (
        CheckConstraint(f"department IS NULL OR department IN {DEPARTMENTS}", name="ck_cameras_department"),
        CheckConstraint(f"ownership IS NULL OR ownership IN {OWNERSHIPS}", name="ck_cameras_ownership"),
        CheckConstraint(f"camera_type IS NULL OR camera_type IN {CAMERA_TYPES}", name="ck_cameras_camera_type"),
        CheckConstraint(f"transport_ok IS NULL OR transport_ok IN {TRANSPORTS}", name="ck_cameras_transport_ok"),
        CheckConstraint(
            f"geocode_confidence IS NULL OR geocode_confidence IN {GEOCODE_CONFIDENCES}",
            name="ck_cameras_geocode_confidence",
        ),
        CheckConstraint(
            f"metadata_confidence IS NULL OR metadata_confidence IN {METADATA_CONFIDENCES}",
            name="ck_cameras_metadata_confidence",
        ),
    )

    camera_id: Mapped[str] = mapped_column(Text, primary_key=True)
    camera_number: Mapped[int] = mapped_column(Integer, nullable=False)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    location_text: Mapped[str] = mapped_column(Text, nullable=False)

    # Nullable: required verbatim from the catalogue for API-synced cameras,
    # but a manually-registered camera (see CameraCreate) may have no stream
    # wired up yet -- metadata-only registration is allowed.
    rtsp_url: Mapped[str | None] = mapped_column(Text)
    hls_url: Mapped[str | None] = mapped_column(Text)
    webrtc_url: Mapped[str | None] = mapped_column(Text)

    codec: Mapped[str | None] = mapped_column(Text)
    width: Mapped[int | None] = mapped_column(Integer)
    height: Mapped[int | None] = mapped_column(Integer)
    fps: Mapped[float | None] = mapped_column(Numeric)
    bitrate_kbps: Mapped[int | None] = mapped_column(Integer)
    transport_ok: Mapped[str | None] = mapped_column(Text)

    anpr_viable: Mapped[bool | None] = mapped_column(Boolean)
    anpr_notes: Mapped[str | None] = mapped_column(Text)
    last_surveyed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    latitude: Mapped[float | None] = mapped_column(Numeric(9, 6))
    longitude: Mapped[float | None] = mapped_column(Numeric(9, 6))
    geocode_confidence: Mapped[str | None] = mapped_column(Text)
    geog: Mapped[str | None] = mapped_column(Geography(geometry_type="POINT", srid=4326, spatial_index=False))

    department: Mapped[str | None] = mapped_column(Text)
    ownership: Mapped[str | None] = mapped_column(Text)
    camera_type: Mapped[str | None] = mapped_column(Text)
    connectivity: Mapped[str | None] = mapped_column(Text)
    storage_location: Mapped[str | None] = mapped_column(Text)
    retention_days: Mapped[int | None] = mapped_column(Integer)
    metadata_confidence: Mapped[str | None] = mapped_column(Text)

    is_live: Mapped[bool | None] = mapped_column(Boolean)
    last_successful_connect: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )


class Sighting(Base):
    __tablename__ = "sightings"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    camera_id: Mapped[str] = mapped_column(Text, nullable=False)
    seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    plate: Mapped[str | None] = mapped_column(Text)
    vehicle_type: Mapped[str | None] = mapped_column(Text)
    vehicle_colour: Mapped[str | None] = mapped_column(Text)
    confidence: Mapped[float | None] = mapped_column(Numeric)
    frame_pts_ms: Mapped[int | None] = mapped_column(BigInteger)
