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
    # Vehicle (ANPR) mode: exactly one worker at a time. Measured on this
    # demo machine's RTX 5060 laptop GPU: yolo11x.pt runs real-time solo
    # (27.8 FPS vs ~25fps camera feeds) but degrades to ~9-10 FPS/worker
    # under 4-way concurrency -- below camera framerate. Rather than trade
    # detector accuracy for concurrent camera coverage, this build runs the
    # most accurate detector on exactly one operator-focused camera at a
    # time; the frontend enforces "only the focused camera has ANPR on".
    # More GPU headroom is the way to raise this, not a smaller model.
    # Override via MAX_CONCURRENT_VEHICLE_WORKERS (env or .env).
    max_concurrent_vehicle_workers: int = 1
    # Person-counting mode: bonus analytics (GOV-FUN-013), manual per camera,
    # a lighter model (yolo11n.pt) than the ANPR path -- kept at the previous
    # shared-pool ceiling. Override via MAX_CONCURRENT_PERSON_WORKERS.
    max_concurrent_person_workers: int = 3
    analytics_open_timeout_seconds: float = 60.0

    # Demo authentication. The account identity may be stable, but its secret
    # must be supplied outside Git. Startup seeds the account only when both
    # email and password are present.
    super_admin_email: str | None = None
    super_admin_password: str | None = None
    super_admin_name: str = "Sentinel Super Admin"
    auth_cookie_name: str = "sentinel_session"
    auth_session_hours: int = 12
    auth_cookie_secure: bool = False

    # Service-to-service authentication for analytics workers posting
    # observations/counts. This is separate from human browser sessions.
    worker_api_token: str | None = None

    # Investigate: offline recordings uploaded for forensic search.
    recordings_dir: str = "recordings"
    max_upload_mb: int = 2048
    # Shared cap for ingest_runs in "running" state -- separate from the live
    # analytics caps above, so a long offline ingest cannot starve live ANPR,
    # and vice versa. One at a time by default: this backend has one GPU.
    max_concurrent_ingest_workers: int = 1
    ingest_heartbeat_stale_seconds: float = 90.0
    ffmpeg_normalise_timeout_seconds: float = 1800.0

    # WebRTC/WHEP low-latency preview: a local MediaMTX relay, fed by ffmpeg
    # pulling the same hls_url the ANPR/person workers already consume
    # directly (the catalogue's own webrtc_url times out before SDP
    # negotiation on this network -- see docs/sandbox-access.md -- so it is
    # never used for playback). All three ports are bound to 127.0.0.1 only;
    # see docs/webrtc-relay-testing.md for the same-machine media-plane
    # reachability limitation this implies.
    mediamtx_bin: str = "mediamtx"
    mediamtx_rtsp_port: int = 8554
    mediamtx_webrtc_port: int = 8889
    mediamtx_api_port: int = 9997
    webrtc_relay_idle_timeout_seconds: float = 120.0
    webrtc_relay_start_timeout_seconds: float = 8.0
    # Only the focused camera gets a relay (see FocusedPlayer.jsx) -- 2, not
    # 1, gives headroom for the old relay to still be tearing down during a
    # focus-switch handoff without hitting the cap and evicting itself.
    max_concurrent_webrtc_relays: int = 2


@lru_cache
def get_settings() -> Settings:
    return Settings()
