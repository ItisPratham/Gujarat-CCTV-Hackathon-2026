import asyncio
import logging
import os
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from app.routers import alerts, analytics, cameras, gap_analysis, hls_proxy, pipeline, sightings, watchlist

logging.basicConfig(level=logging.INFO)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    # Any worker pid left over from a previous backend process is an orphan
    # by definition (this process's in-memory _workers dict starts empty) --
    # kill it rather than trying to reattach, then let the supervisor start
    # fresh ones for analytics_enabled cameras.
    analytics.kill_orphans_from_previous_run()
    # ANPR is focus-driven and single-camera now, so nothing should be
    # running before an operator asks for it -- see clear_persisted_intent.
    await analytics.clear_persisted_intent()
    supervisor_task = asyncio.create_task(analytics.supervisor_loop())
    try:
        yield
    finally:
        supervisor_task.cancel()


app = FastAPI(title="Sentinel Camera Registry", version="0.1.0", lifespan=lifespan)

# Dev-only, and specifically for connection-pool sharding rather than for
# general cross-origin access. A browser allows only ~6 concurrent
# connections per origin on HTTP/1.1, and the Live view can hold nine HLS
# players open; against this sandbox's slow gateway each segment fetch holds
# its connection for seconds, so everything else on the same origin queues
# behind them (measured: a 400-byte telemetry poll taking 22s while the
# detector reported 24 fps). Serving video from 127.0.0.1:8000 while the app
# runs on localhost:5173 makes them separate origins to the browser, so each
# gets its own connection pool -- the classic HTTP/1.1 sharding workaround.
#
# Origins are listed explicitly (never "*") and are loopback only. In
# production the app is served from this same origin by StaticFiles below,
# so no cross-origin request happens and this middleware simply never fires.
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173", "http://127.0.0.1:5173",
        "http://localhost:8000", "http://127.0.0.1:8000",
    ],
    allow_methods=["GET"],
    allow_headers=["*"],
)

app.include_router(cameras.router, prefix="/api", tags=["cameras"])
app.include_router(pipeline.router, prefix="/api", tags=["pipeline"])
app.include_router(gap_analysis.router, prefix="/api", tags=["gap-analysis"])
app.include_router(sightings.router, prefix="/api", tags=["sightings"])
app.include_router(watchlist.router, prefix="/api", tags=["watchlist"])
app.include_router(alerts.router, prefix="/api", tags=["alerts"])
app.include_router(analytics.router, prefix="/api", tags=["analytics"])
app.include_router(hls_proxy.router, prefix="/api", tags=["hls-proxy"])


@app.get("/api/health")
async def health():
    return {"status": "ok"}


_REPO_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(__file__)))
_LEGACY_FRONTEND_DIR = os.path.join(_REPO_ROOT, "frontend")
_REACT_DIST_DIR = os.path.join(_REPO_ROOT, "frontend-v2", "dist")

# Vanilla Model 1 UI stays reachable at /legacy for the length of the React
# migration -- the fallback if the migration stalls (see docs/model2-ui-build-spec.md).
if os.path.isdir(_LEGACY_FRONTEND_DIR):
    app.mount("/legacy", StaticFiles(directory=_LEGACY_FRONTEND_DIR, html=True), name="legacy-frontend")

if os.path.isdir(_REACT_DIST_DIR):
    app.mount("/", StaticFiles(directory=_REACT_DIST_DIR, html=True), name="frontend")
elif os.path.isdir(_LEGACY_FRONTEND_DIR):
    # No production React build yet (dev workflow uses `npm run dev` on its
    # own port instead) -- serve the vanilla app at "/" too, so a plain
    # `uvicorn` run alone still has a usable UI.
    app.mount("/", StaticFiles(directory=_LEGACY_FRONTEND_DIR, html=True), name="frontend-fallback")
