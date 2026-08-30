from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    database_url: str = "postgresql+asyncpg://localhost:5432/sentinel"
    sync_database_url: str = "postgresql+psycopg2://localhost:5432/sentinel"

    # Intentionally non-routable defaults. Supply authorised values through a
    # local .env or process environment; endpoint hosts do not belong in Git.
    sandbox_catalogue_url: str = "https://provided-outside-git.invalid/api/ingest"
    sandbox_browser_base_url: str = "https://provided-outside-git.invalid"

    survey_dir: str = "survey"

    nominatim_url: str = "https://nominatim.openstreetmap.org/search"
    nominatim_user_agent: str = "sentinel-cctv-registry/0.1 (hackathon onboarding pipeline)"

    ffprobe_timeout_seconds: float = 25.0
    ffmpeg_capture_timeout_seconds: float = 25.0

    probe_concurrency: int = 1

    # Where this backend can be reached by the observation worker subprocess,
    # for its --report-to flag. Only meaningful on localhost for this build.
    backend_base_url: str = "http://127.0.0.1:8000"
    # Shared across vehicle+person modes. Each worker is a YOLO inference
    # loop AND a separate gateway stream copy (GOV-ING-012), so this is
    # bounded by the demo machine, not by ambition. Override via
    # MAX_CONCURRENT_ANALYTICS_WORKERS (env or .env) on bigger hardware.
    max_concurrent_analytics_workers: int = 4
    analytics_open_timeout_seconds: float = 60.0


@lru_cache
def get_settings() -> Settings:
    return Settings()
