from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    supabase_url: str = ""
    supabase_service_key: str = ""
    model_name: str = "buffalo_l"
    detection_threshold: float = 0.5
    recognition_threshold: float = 0.6
    max_faces: int = 20
    gpu_enabled: bool = True
    redis_url: str = "redis://localhost:6379"
    verification_api_url: str = ""  # Auto-derived from supabase_url

    # ── Offline Mode ──
    offline_mode: bool = False
    models_dir: str = "/models/arcface"  # Local model directory when offline
    db_path: str = "/data/ayonix.db"  # SQLite path for offline gallery

    # ── Streaming ──
    # Maximum width to downscale RTSP frames to. 0 = keep native source
    # resolution (no scaling). Default is 0 so cameras stream at their
    # native resolution; lower this (e.g. 960) to save bandwidth/CPU.
    max_stream_width: int = 0

    class Config:
        env_file = ".env"

    @property
    def api_url(self) -> str:
        if self.verification_api_url:
            return self.verification_api_url
        return f"{self.supabase_url}/functions/v1/verification-api"


settings = Settings()
