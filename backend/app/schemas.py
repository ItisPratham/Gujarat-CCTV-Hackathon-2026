from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field

from app.models.camera import (
    CAMERA_TYPES,
    DEPARTMENTS,
    GEOCODE_CONFIDENCES,
    METADATA_CONFIDENCES,
    OWNERSHIPS,
    TRANSPORTS,
)


class CameraOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    camera_id: str
    camera_number: int
    name: str
    location_text: str

    rtsp_url: str | None
    hls_url: str | None
    webrtc_url: str | None

    codec: str | None
    width: int | None
    height: int | None
    fps: float | None
    bitrate_kbps: int | None
    transport_ok: str | None

    anpr_viable: bool | None
    anpr_notes: str | None
    last_surveyed_at: datetime | None

    latitude: float | None
    longitude: float | None
    geocode_confidence: str | None

    department: str | None
    ownership: str | None
    camera_type: str | None
    connectivity: str | None
    storage_location: str | None
    retention_days: int | None
    metadata_confidence: str | None

    is_live: bool | None
    last_successful_connect: datetime | None

    created_at: datetime
    updated_at: datetime


def _validate_choice_fields(
    *,
    department: str | None,
    ownership: str | None,
    camera_type: str | None,
    metadata_confidence: str | None,
    geocode_confidence: str | None,
) -> list[str]:
    errors = []
    if department is not None and department not in DEPARTMENTS:
        errors.append(f"department must be one of {DEPARTMENTS}")
    if ownership is not None and ownership not in OWNERSHIPS:
        errors.append(f"ownership must be one of {OWNERSHIPS}")
    if camera_type is not None and camera_type not in CAMERA_TYPES:
        errors.append(f"camera_type must be one of {CAMERA_TYPES}")
    if metadata_confidence is not None and metadata_confidence not in METADATA_CONFIDENCES:
        errors.append(f"metadata_confidence must be one of {METADATA_CONFIDENCES}")
    if geocode_confidence is not None and geocode_confidence not in GEOCODE_CONFIDENCES:
        errors.append(f"geocode_confidence must be one of {GEOCODE_CONFIDENCES}")
    return errors


class CameraOperatorUpdate(BaseModel):
    """Fields an operator may set. All optional; only provided fields are applied."""

    department: str | None = Field(default=None, description=f"One of {DEPARTMENTS}")
    ownership: str | None = Field(default=None, description=f"One of {OWNERSHIPS}")
    camera_type: str | None = Field(default=None, description=f"One of {CAMERA_TYPES}")
    connectivity: str | None = None
    storage_location: str | None = None
    retention_days: int | None = None
    metadata_confidence: str | None = Field(default=None, description=f"One of {METADATA_CONFIDENCES}")

    latitude: float | None = None
    longitude: float | None = None
    geocode_confidence: str | None = Field(default=None, description=f"One of {GEOCODE_CONFIDENCES}")

    anpr_viable: bool | None = None
    anpr_notes: str | None = None

    def validate_choices(self) -> list[str]:
        return _validate_choice_fields(
            department=self.department,
            ownership=self.ownership,
            camera_type=self.camera_type,
            metadata_confidence=self.metadata_confidence,
            geocode_confidence=self.geocode_confidence,
        )


class CameraCreate(BaseModel):
    """Manual onboarding: register a camera that isn't in the sandbox catalogue.

    camera_id and camera_number are assigned server-side (see routers/cameras.py)
    to guarantee a manually-created row can never collide with a future
    catalogue-synced camera_id.
    """

    name: str
    location_text: str

    rtsp_url: str | None = None
    hls_url: str | None = None
    webrtc_url: str | None = None

    department: str | None = Field(default=None, description=f"One of {DEPARTMENTS}")
    ownership: str | None = Field(default=None, description=f"One of {OWNERSHIPS}")
    camera_type: str | None = Field(default=None, description=f"One of {CAMERA_TYPES}")
    connectivity: str | None = None
    storage_location: str | None = None
    retention_days: int | None = None
    metadata_confidence: str | None = Field(default=None, description=f"One of {METADATA_CONFIDENCES}")

    latitude: float | None = None
    longitude: float | None = None
    geocode_confidence: str | None = Field(default=None, description=f"One of {GEOCODE_CONFIDENCES}")

    def validate_choices(self) -> list[str]:
        errors = _validate_choice_fields(
            department=self.department,
            ownership=self.ownership,
            camera_type=self.camera_type,
            metadata_confidence=self.metadata_confidence,
            geocode_confidence=self.geocode_confidence,
        )
        if not self.name.strip():
            errors.append("name must not be blank")
        if not self.location_text.strip():
            errors.append("location_text must not be blank")
        return errors


class BulkImportRowResult(BaseModel):
    camera_id: str
    status: str  # "updated" | "error"
    errors: list[str] = []


class BulkImportResult(BaseModel):
    total_rows: int
    updated: int
    failed: int
    results: list[BulkImportRowResult]


class SyncResult(BaseModel):
    fetched: int
    inserted: int
    updated: int
    disappeared: list[str]


class ProbeResult(BaseModel):
    camera_id: str
    transport_ok: str
    codec: str | None
    width: int | None
    height: int | None
    fps: float | None
    bitrate_kbps: int | None
    error: str | None = None


class ProbeRunResult(BaseModel):
    probed: int
    results: list[ProbeResult]


class GeocodeResult(BaseModel):
    camera_id: str
    latitude: float | None
    longitude: float | None
    geocode_confidence: str


class GeocodeRunResult(BaseModel):
    geocoded: int
    results: list[GeocodeResult]
