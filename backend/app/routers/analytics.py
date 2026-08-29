"""Start/stop/status control for the analytics workers (ANPR "vehicle" mode,
and "person" mode for counting), plus the auto-start supervisor.

Workers live in multi-object-tracking/ (torch/ultralytics/fast-alpr -- heavy
ML deps this backend deliberately does not carry) and are launched as
subprocesses using that folder's own .venv interpreter. State is in-memory
only (a dict keyed by (camera_id, mode)): restarting the backend loses track
of already-running workers, an accepted limitation for this build -- there is
no message queue or process supervisor here, per the build spec's "no
microservices, no orchestration" constraint. GOV-ING-012 pacing is enforced
by MAX_CONCURRENT_WORKERS (counted across both modes together) rather than by
a scheduler.

Auto-start (build spec §2.4): a camera with `analytics_enabled=true` gets a
"vehicle" (ANPR) worker started for it automatically, on startup and on a
periodic supervisor tick, up to the concurrency cap, ANPR-viable cameras
first. The UI only ever toggles the column; this module is what actually
spawns/stops the process. Because worker state is in-memory, a backend
restart doesn't know what was running before -- it writes a small manifest
(camera_id, mode, pid) on every start/stop specifically so that on the next
startup it can find and kill any orphaned worker processes left over from the
previous run, rather than trying to (and being unable to) reattach to them.
"""

import asyncio
import contextlib
import json
import logging
import os
import subprocess
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.db import async_session, get_session
from app.models.analytics_count import AnalyticsCount
from app.models.camera import Camera
from app.schemas import AnalyticsCountCreate, AnalyticsCountOut

logger = logging.getLogger("sentinel.analytics")

router = APIRouter()

_REPO_ROOT = Path(__file__).resolve().parents[3]
_WORKER_DIR = _REPO_ROOT / "multi-object-tracking"
_WORKER_PYTHON = _WORKER_DIR / ".venv" / "bin" / "python"
_LOG_DIR = _WORKER_DIR / "worker_logs"
_MANIFEST_PATH = _LOG_DIR / "workers_manifest.json"

_MODES = ("vehicle", "person")
_WORKER_SCRIPTS = {
    "vehicle": _WORKER_DIR / "observation_worker.py",
    "person": _WORKER_DIR / "person_observation_worker.py",
}

SUPERVISOR_INTERVAL_SECONDS = 60.0


@dataclass
class _WorkerHandle:
    camera_id: str
    mode: str
    proc: subprocess.Popen
    started_at: datetime
    model: str
    log_path: Path


_workers: dict[tuple[str, str], _WorkerHandle] = {}


def _reap_finished() -> None:
    """Drop entries for processes that have already exited on their own
    (stream ended, crashed, etc.) so status/start see live state."""
    for key in [k for k, h in _workers.items() if h.proc.poll() is not None]:
        del _workers[key]


def _handle_status(handle: _WorkerHandle) -> dict:
    exit_code = handle.proc.poll()
    return {
        "camera_id": handle.camera_id,
        "mode": handle.mode,
        "pid": handle.proc.pid,
        "model": handle.model,
        "started_at": handle.started_at,
        "running": exit_code is None,
        "exit_code": exit_code,
        "log_path": str(handle.log_path),
    }


def _save_manifest() -> None:
    _LOG_DIR.mkdir(exist_ok=True)
    entries = [
        {"camera_id": h.camera_id, "mode": h.mode, "pid": h.proc.pid} for h in _workers.values()
    ]
    _MANIFEST_PATH.write_text(json.dumps(entries))


def kill_orphans_from_previous_run() -> None:
    """Called once at startup. A worker PID recorded in the manifest from a
    prior backend process is, by definition, no longer tracked by anything --
    this process's `_workers` dict starts empty. Reattaching to it isn't
    possible (Popen has no "adopt an existing pid" API), so the only safe
    move is to kill it and let the supervisor tick start a fresh one."""
    if not _MANIFEST_PATH.exists():
        return
    try:
        entries = json.loads(_MANIFEST_PATH.read_text())
    except (json.JSONDecodeError, OSError):
        entries = []

    for entry in entries:
        pid = entry.get("pid")
        if not pid:
            continue
        try:
            os.kill(pid, 0)  # liveness probe; raises if the pid is gone
        except (ProcessLookupError, PermissionError):
            continue
        try:
            os.kill(pid, 15)  # SIGTERM
            logger.info("Killed orphaned analytics worker pid=%s (camera=%s mode=%s) from a previous run",
                        pid, entry.get("camera_id"), entry.get("mode"))
        except ProcessLookupError:
            pass

    with contextlib.suppress(OSError):
        _MANIFEST_PATH.unlink()


async def _start_worker(camera_id: str, mode: str, model: str, session: AsyncSession) -> dict:
    """Shared by the HTTP endpoint and the auto-start supervisor tick."""
    if mode not in _MODES:
        raise ValueError(f"mode must be one of {_MODES}")

    camera = await session.get(Camera, camera_id)
    if camera is None:
        raise LookupError(f"Camera {camera_id!r} not found")

    worker_script = _WORKER_SCRIPTS[mode]
    if not _WORKER_PYTHON.exists() or not worker_script.exists():
        raise RuntimeError(
            f"Worker not found at {worker_script} using {_WORKER_PYTHON}. "
            "See multi-object-tracking/requirements.txt for setup."
        )

    _reap_finished()

    key = (camera_id, mode)
    if key in _workers:
        raise FileExistsError(f"{mode} analytics already running for camera {camera_id!r}")

    settings = get_settings()
    if len(_workers) >= settings.max_concurrent_analytics_workers:
        raise OverflowError(
            f"Max concurrent analytics workers ({settings.max_concurrent_analytics_workers}, "
            "counted across vehicle+person modes) already running; stop one before starting another"
        )

    _LOG_DIR.mkdir(exist_ok=True)
    log_path = _LOG_DIR / f"camera-{camera_id}-{mode}.log"
    log_file = open(log_path, "ab")

    proc = subprocess.Popen(
        [
            # -u: unbuffered stdout/stderr, otherwise Python fully buffers
            # non-interactive output and the log file shows nothing until
            # the process exits or the buffer fills.
            str(_WORKER_PYTHON), "-u", str(worker_script),
            "--camera-id", camera_id,
            "--report-to", settings.backend_base_url,
            "--model", model,
            "--open-timeout", str(settings.analytics_open_timeout_seconds),
        ],
        cwd=str(_WORKER_DIR),
        stdout=log_file,
        stderr=subprocess.STDOUT,
        stdin=subprocess.DEVNULL,
    )
    log_file.close()  # the child holds its own fd to the same file

    _workers[key] = _WorkerHandle(
        camera_id=camera_id, mode=mode, proc=proc, started_at=datetime.now(timezone.utc),
        model=model, log_path=log_path,
    )
    _save_manifest()
    return _handle_status(_workers[key])


@router.post("/analytics/start")
async def start_analytics(
    camera_id: str,
    mode: str = "vehicle",
    model: str = "yolo11n.pt",
    session: AsyncSession = Depends(get_session),
):
    try:
        return await _start_worker(camera_id, mode, model, session)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except RuntimeError as exc:
        raise HTTPException(status_code=500, detail=str(exc))
    except FileExistsError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    except OverflowError as exc:
        raise HTTPException(status_code=429, detail=str(exc))


@router.post("/analytics/stop")
async def stop_analytics(camera_id: str, mode: str = "vehicle"):
    key = (camera_id, mode)
    handle = _workers.get(key)
    if handle is None:
        raise HTTPException(status_code=404, detail=f"No {mode} analytics worker running for camera {camera_id!r}")

    handle.proc.terminate()
    try:
        handle.proc.wait(timeout=10)
    except subprocess.TimeoutExpired:
        handle.proc.kill()
        handle.proc.wait(timeout=5)

    status = _handle_status(handle)
    del _workers[key]
    _save_manifest()
    return status


@router.get("/analytics/status")
async def analytics_status():
    _reap_finished()
    return [_handle_status(h) for h in _workers.values()]


@router.get("/analytics/status/{camera_id}")
async def analytics_status_one(camera_id: str):
    """All modes currently running for this camera (0, 1, or both)."""
    _reap_finished()
    matches = [h for (cid, _mode), h in _workers.items() if cid == camera_id]
    return [_handle_status(h) for h in matches]


@router.post("/analytics/counts", response_model=AnalyticsCountOut, status_code=201)
async def create_analytics_count(payload: AnalyticsCountCreate, session: AsyncSession = Depends(get_session)):
    """Periodic aggregate from a non-ANPR worker (person mode so far).

    Deliberately separate from POST /sightings: a person detection carries no
    identifier, so it cannot match a watchlist, correlate across cameras, or
    appear in a journey (see AnalyticsCount's docstring).
    """
    camera = await session.get(Camera, payload.camera_id)
    if camera is None:
        raise HTTPException(status_code=404, detail=f"Camera {payload.camera_id!r} not found")

    count = AnalyticsCount(
        camera_id=payload.camera_id,
        mode=payload.mode,
        window_start=payload.window_start,
        window_end=payload.window_end,
        unique_tracks=payload.unique_tracks,
        peak_concurrent=payload.peak_concurrent,
    )
    session.add(count)
    await session.commit()
    await session.refresh(count)
    return count


@router.get("/analytics/counts", response_model=list[AnalyticsCountOut])
async def list_analytics_counts(camera_id: str | None = None, limit: int = 200, session: AsyncSession = Depends(get_session)):
    stmt = select(AnalyticsCount)
    if camera_id is not None:
        stmt = stmt.where(AnalyticsCount.camera_id == camera_id)
    stmt = stmt.order_by(AnalyticsCount.window_start.desc()).limit(min(limit, 1000))
    return (await session.execute(stmt)).scalars().all()


# --------------------------------------------------------------------------
# Auto-start supervisor (build spec §2.4)
# --------------------------------------------------------------------------

async def supervisor_tick() -> None:
    """Start a "vehicle" (ANPR) worker for every analytics_enabled camera
    that doesn't already have one, up to the concurrency cap, ANPR-viable
    cameras first. Never touches "person" mode -- that stays manual, it's
    bonus (GOV-FUN-013), not the continuous-monitoring requirement this
    exists to satisfy.
    """
    _reap_finished()
    settings = get_settings()
    async with async_session() as session:
        stmt = (
            select(Camera)
            .where(Camera.analytics_enabled.is_(True))
            .order_by(Camera.anpr_viable.desc().nullslast(), Camera.camera_number)
        )
        cameras = (await session.execute(stmt)).scalars().all()

        for camera in cameras:
            if len(_workers) >= settings.max_concurrent_analytics_workers:
                break
            if (camera.camera_id, "vehicle") in _workers:
                continue
            try:
                await _start_worker(camera.camera_id, "vehicle", "yolo11n.pt", session)
                logger.info("Auto-started ANPR analytics for camera %s (analytics_enabled)", camera.camera_id)
            except Exception as exc:  # noqa: BLE001 - one camera's failure must not stop the tick
                logger.warning("Auto-start failed for camera %s: %s", camera.camera_id, exc)


async def supervisor_loop() -> None:
    while True:
        try:
            await supervisor_tick()
        except Exception:  # noqa: BLE001 - the loop must survive a bad tick
            logger.exception("Analytics supervisor tick failed")
        await asyncio.sleep(SUPERVISOR_INTERVAL_SECONDS)
