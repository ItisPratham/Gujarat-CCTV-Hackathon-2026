from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field

from app.models.camera import (
    CAMERA_TYPES,
    GEOCODE_CONFIDENCES,
    METADATA_CONFIDENCES,
    OWNERSHIPS,
    TRANSPORTS,
)
from app.models.watchlist import SEVERITIES


class CameraOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    camera_id: str
    camera_number: int
    name: str
    location_text: str

    # Raw source URLs remain server-side. Browser playback uses the
    # authenticated HLS relay and only needs to know if one is available.
    stream_available: bool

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
    analytics_enabled: bool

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
    # Department existence is validated asynchronously against the dynamic
    # departments table in the camera router.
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

    department: str | None = Field(default=None, description="Existing department name")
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

    analytics_enabled: bool | None = None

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

    department: str | None = Field(default=None, description="Existing department name")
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


class GeocodeSearchResult(BaseModel):
    display_name: str
    latitude: float
    longitude: float


# --------------------------------------------------------------------------
# Sightings, watchlist, alerts (Model 2 vertical slice)
# --------------------------------------------------------------------------


class SightingCreate(BaseModel):
    """Posted by an observation worker for one confirmed detection.

    seen_at must already be PTS-anchored by the worker (see
    multi-object-tracking/camera_feeds.py's ProgramDateTimeAnchor) -- this
    endpoint never substitutes datetime.now() for a missing timestamp.
    """

    camera_id: str
    plate: str | None = None
    vehicle_type: str | None = None
    vehicle_colour: str | None = None
    confidence: float | None = None
    seen_at: datetime
    frame_pts_ms: int | None = None
    epoch_id: int = 0


class SightingOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    camera_id: str
    seen_at: datetime
    plate: str | None
    vehicle_type: str | None
    vehicle_colour: str | None
    confidence: float | None
    frame_pts_ms: int | None
    epoch_id: int


class SightingIngestResult(BaseModel):
    sighting_id: int
    matched: bool
    alert_id: int | None = None


class WatchlistEntryCreate(BaseModel):
    raw_value: str
    reason_code: str | None = None
    severity: str = Field(default="medium", description=f"One of {SEVERITIES}")
    notes: str | None = None
    source: str | None = None
    active: bool = True

    def validate_choices(self) -> list[str]:
        errors = []
        if self.severity not in SEVERITIES:
            errors.append(f"severity must be one of {SEVERITIES}")
        if not self.raw_value.strip():
            errors.append("raw_value must not be blank")
        return errors


class WatchlistEntryUpdate(BaseModel):
    """All optional; only provided fields are applied."""

    reason_code: str | None = None
    severity: str | None = Field(default=None, description=f"One of {SEVERITIES}")
    notes: str | None = None
    source: str | None = None
    active: bool | None = None

    def validate_choices(self) -> list[str]:
        if self.severity is not None and self.severity not in SEVERITIES:
            return [f"severity must be one of {SEVERITIES}"]
        return []


class WatchlistEntryOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    entity_type: str
    raw_value: str
    normalised_value: str
    reason_code: str | None
    severity: str
    notes: str | None
    source: str | None
    active: bool
    created_at: datetime
    updated_at: datetime


class WatchlistBulkRowResult(BaseModel):
    raw_value: str
    status: str  # "added" | "error"
    errors: list[str] = []


class WatchlistBulkResult(BaseModel):
    total_rows: int
    added: int
    failed: int
    results: list[WatchlistBulkRowResult]


class JourneyStop(BaseModel):
    sighting_id: int
    camera_id: str
    camera_name: str
    location_text: str
    department: str | None
    latitude: float | None
    longitude: float | None
    geocode_confidence: str | None
    seen_at: datetime
    confidence: float | None
    vehicle_type: str | None
    epoch_id: int


class VehicleJourney(BaseModel):
    plate: str
    sighting_count: int
    camera_count: int
    first_seen: datetime | None
    last_seen: datetime | None
    stops: list[JourneyStop]
    # Stops on cameras with no coordinates are still counted here, never
    # silently dropped from sighting_count/stops -- same provenance rule as
    # geocode_confidence elsewhere in the registry.
    unplaced_stops: int
    # Authorised users receive visible stops plus an explicit count of stops
    # omitted because their camera belongs to another department.
    restricted_stops: int = 0


class AlertOut(BaseModel):
    id: int
    sighting_id: int
    watchlist_entry_id: int
    camera_id: str
    event_time: datetime
    match_confidence: float | None
    dedup_key: str
    status: str
    acknowledged_at: datetime | None
    resolved_at: datetime | None
    created_at: datetime

    # Denormalised for the UI (joined from sightings/cameras/watchlist_entries
    # at read time, not stored on the alert row): the plate that triggered
    # it, where it happened, and why it was on the watchlist. Never absent --
    # an alert without these joins resolving would be a data-integrity bug,
    # not a display nicety, since the FKs are non-nullable.
    plate: str
    camera_name: str
    location_text: str
    department: str | None
    reason_code: str | None
    severity: str


class AnalyticsCountCreate(BaseModel):
    """Posted periodically by a non-ANPR worker (person mode). Never a
    substitute for `sightings` -- there is no plate/identity here."""

    camera_id: str
    mode: str = "person"
    window_start: datetime
    window_end: datetime
    unique_tracks: int
    peak_concurrent: int


class AnalyticsCountOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    camera_id: str
    mode: str
    window_start: datetime
    window_end: datetime
    unique_tracks: int
    peak_concurrent: int
    created_at: datetime
