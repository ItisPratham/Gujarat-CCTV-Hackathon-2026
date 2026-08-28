from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    database_url: str = "postgresql+asyncpg://localhost:5432/sentinel"
    sync_database_url: str = "postgresql+psycopg2://localhost:5432/sentinel"

    sandbox_catalogue_url: str = "https://live.corp8.cloud/api/ingest"
    sandbox_browser_base_url: str = "https://live.corp8.cloud"

    survey_dir: str = "survey"

    nominatim_url: str = "https://nominatim.openstreetmap.org/search"
    nominatim_user_agent: str = "sentinel-cctv-registry/0.1 (hackathon onboarding pipeline)"

    ffprobe_timeout_seconds: float = 25.0
    ffmpeg_capture_timeout_seconds: float = 25.0

    probe_concurrency: int = 1


@lru_cache
def get_settings() -> Settings:
    return Settings()
