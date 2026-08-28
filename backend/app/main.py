import logging
import os

from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles

from app.routers import cameras, gap_analysis, pipeline

logging.basicConfig(level=logging.INFO)

app = FastAPI(title="Sentinel Camera Registry", version="0.1.0")

app.include_router(cameras.router, prefix="/api", tags=["cameras"])
app.include_router(pipeline.router, prefix="/api", tags=["pipeline"])
app.include_router(gap_analysis.router, prefix="/api", tags=["gap-analysis"])


@app.get("/api/health")
async def health():
    return {"status": "ok"}


_FRONTEND_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(__file__))), "frontend")
if os.path.isdir(_FRONTEND_DIR):
    app.mount("/", StaticFiles(directory=_FRONTEND_DIR, html=True), name="frontend")
