#!/usr/bin/env python3
"""Fast offline checks of where a camera's stream properties come from.

Run from the repository root:
    backend/.venv/bin/python backend/scripts/camera_properties_test.py

No database, sandbox, ffprobe, or running backend is required: the catalogue
JSON is synthetic, the probe is a stub, and a fake session collects the SQL
instead of running it. Codec, resolution, frame rate and bitrate are read
from the catalogue when an entry carries them and derived by the probe when
it does not. This pins down that a catalogue value wins, that a failed probe
and a later sync erase nothing, and that the registry says which it was.

Not covered here, because it needs Postgres: that the upsert and the
`missing` query run. Their SQL text is checked instead.
"""

import asyncio
import sys
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sqlalchemy.dialects import postgresql  # noqa: E402

from app.models.camera import PROPERTY_COLUMNS, Camera  # noqa: E402
from app.pipeline import probe  # noqa: E402
from app.pipeline.catalogue import parse_gov_feed_catalogue, parse_sentinel_default  # noqa: E402
from app.pipeline.sync import catalogue_values, upsert_catalogue_camera  # noqa: E402
from app.schemas import CameraOut, ProbeResult, SyncResult  # noqa: E402

SETTINGS = SimpleNamespace(
    sandbox_stream_host="stream.example.invalid",
    sandbox_rtsp_port=8554,
    sandbox_webrtc_port=8889,
    sandbox_browser_base_url="https://sandbox.example.invalid",
)

# The first entry is the shape the sandbox returns today. The second carries
# every property under the field names the earlier catalogue used. The third
# carries them badly.
CATALOGUE = [
    {"id": "cam01", "name": "01 Synthetic Bridge"},
    {
        "id": "cam02", "name": "02 Synthetic Circle", "location": "Synthetic Circle, north arm", "live": False,
        "codec": "hevc", "width": 2560, "height": 1440, "fps": 25, "bitrate_kbps": 4000,
    },
    {
        "id": "cam03", "name": "03 Synthetic Gate", "location": 7, "live": "yes",
        "codec": 265, "width": "1920", "height": "tall", "fps": 0, "bitrate_kbps": None,
    },
]


class FakeSession:
    """Hands back the given cameras and keeps what it was asked to run."""

    def __init__(self, cameras=()):
        self.cameras, self.statements, self.added = list(cameras), [], []

    async def execute(self, stmt):
        self.statements.append(stmt)
        return SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: self.cameras))

    def add(self, row):
        self.added.append(row)

    async def commit(self):
        pass


def sql(stmt) -> str:
    return str(stmt.compile(dialect=postgresql.dialect()))


def registry_row(entry, **stored) -> Camera:
    return Camera(camera_id=entry.camera_id, **catalogue_values(entry), **stored)


def properties(cam) -> tuple:
    return tuple(getattr(cam, col) for col in PROPERTY_COLUMNS)


async def run_probe(cameras, outcomes, **kwargs):
    """run_stream_probe over `cameras`, with `outcomes[camera_id]` standing in
    for ffprobe: a dict of measured properties, or None for a failed probe."""

    async def stub(cam):
        measured = outcomes[cam.camera_id]
        if measured is None:
            return ProbeResult(
                camera_id=cam.camera_id, transport_ok="none", codec=None, width=None, height=None,
                fps=None, bitrate_kbps=None, error="synthetic failure",
            )
        return ProbeResult(camera_id=cam.camera_id, transport_ok="rtsp", **measured)

    probe.probe_camera = stub
    probe.get_settings = lambda: SimpleNamespace(probe_concurrency=1)
    session = FakeSession(cameras)
    await probe.run_stream_probe(session, **kwargs)
    return session


async def checks() -> None:
    bare, full, bad = parse_gov_feed_catalogue(CATALOGUE, SETTINGS)

    # 1. An entry with properties is stored from the catalogue.
    assert properties(full) == ("hevc", 2560, 1440, 25.0, 4000)
    assert (full.location, full.live) == ("Synthetic Circle, north arm", False)
    values = catalogue_values(full)
    assert values["properties_source"] == "catalogue"
    assert {col: values[col] for col in PROPERTY_COLUMNS} == dict(zip(PROPERTY_COLUMNS, properties(full)))

    # 2. An entry without them is left for the probe: nothing is stored, and
    # the sync does not name the columns at all, so it cannot null them.
    assert properties(bare) == (None,) * 5 and (bare.location, bare.live) == (bare.name, True)
    assert not set(catalogue_values(bare)) & {*PROPERTY_COLUMNS, "properties_source"}

    # Wrong types are dropped one by one, not the whole entry, and the usable
    # value still counts as the catalogue's.
    assert properties(bad) == (None, 1920, None, None, None)
    assert (bad.location, bad.live) == (bad.name, True)
    assert catalogue_values(bad)["properties_source"] == "catalogue" and "height" not in catalogue_values(bad)
    # The older catalogue shape goes through the same reading.
    old = parse_sentinel_default([{"id": 9, "number": 9, "codec": "", "width": 0, "fps": "30"}], "")[0]
    assert properties(old) == (None, None, None, 30.0, None)

    # The stream URL is the catalogue id in the guide's template.
    for cam in (bare, full):
        assert cam.rtsp_url == f"rtsp://stream.example.invalid:8554/stream/{cam.camera_id}"
        assert cam.hls_url == f"https://sandbox.example.invalid/{cam.camera_id}/index.m3u8"

    # 3. A successful probe fills a camera the catalogue gave nothing for and
    # marks the source.
    measured = {"codec": "h264", "width": 1920, "height": 1080, "fps": 25.0, "bitrate_kbps": None}
    cam = registry_row(bare)
    assert cam.properties_source is None
    session = await run_probe([cam], {"cam01": measured})
    assert properties(cam) == ("h264", 1920, 1080, 25.0, None)
    assert (cam.properties_source, cam.transport_ok, cam.health_reason) == ("probe", "rtsp", None)
    assert CameraOut.model_fields["properties_source"] and session.added[0].status == "healthy"

    # 4. A failed probe does not erase them. It still records the failure.
    connected = cam.last_successful_connect
    session = await run_probe([cam], {"cam01": None})
    assert properties(cam) == ("h264", 1920, 1080, 25.0, None) and cam.properties_source == "probe"
    assert (cam.transport_ok, cam.health_reason) == ("none", "synthetic failure")
    assert cam.last_successful_connect == connected and session.added[0].status == "offline"

    # 5. A later sync of the same bare entry does not null them: the upsert
    # sets the catalogue columns only.
    session = FakeSession()
    await upsert_catalogue_camera(session, bare.camera_id, catalogue_values(bare))
    update = sql(session.statements[0]).split("DO UPDATE SET")[1]
    assert "location_text" in update and "is_live" in update
    assert not any(col in update for col in (*PROPERTY_COLUMNS, "properties_source")), update
    # Once the catalogue starts carrying them, the same upsert writes them.
    await upsert_catalogue_camera(session, full.camera_id, catalogue_values(full))
    update = sql(session.statements[1]).split("DO UPDATE SET")[1]
    assert all(col in update for col in (*PROPERTY_COLUMNS, "properties_source"))

    # 6. A catalogue value wins over a measured one. The probe fills only
    # what the catalogue left out.
    cam = registry_row(full)
    await run_probe([cam], {"cam02": measured})
    assert properties(cam) == ("hevc", 2560, 1440, 25, 4000) and cam.properties_source == "catalogue"
    cam = registry_row(bad)
    await run_probe([cam], {"cam03": {**measured, "width": 1280}})
    assert properties(cam) == ("h264", 1920, 1080, 25.0, None) and cam.properties_source == "catalogue"

    # 7. `missing` asks for cameras that lack properties and have a stream,
    # bounded. Without it the query is unchanged: every camera.
    session = await run_probe([], {}, missing=True, limit=5)
    where = sql(session.statements[0]).split("WHERE")[1]
    assert "cameras.codec IS NULL" in where and "cameras.fps IS NULL" in where
    assert "cameras.rtsp_url IS NOT NULL" in where and "LIMIT" in where
    session = await run_probe([], {})
    assert "WHERE" not in sql(session.statements[0]) and "LIMIT" not in sql(session.statements[0])

    assert SyncResult(fetched=3, inserted=0, updated=3, disappeared=[]).properties_missing == 0


def main() -> int:
    asyncio.run(checks())
    print(
        "PASS: catalogue properties are stored and win, missing ones are left to the probe, "
        "and a failed probe or a later sync erases nothing"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
