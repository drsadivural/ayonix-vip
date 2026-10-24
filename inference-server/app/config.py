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
    # Uploaded enrollment photos. Nothing is written or served outside it
    # (see enrollment_files.py).
    enrollment_dir: str = "/data/enrollment"

    # ── Recognition engine ──
    # "auto" uses the Ayonix FRS 1:N engine when its package is mounted at
    # ayonix_frs_home and the ArcFace models in models_dir otherwise; "ayonix"
    # and "arcface" force one. The two produce incompatible templates (1536-d
    # vs 512-d), so a gallery is only ever compared with its own engine.
    face_engine: str = "auto"
    ayonix_frs_home: str = "/opt/ayonix_frs_1n"
    # general: matching against enrolment/ID photos (the FRS use case).
    # video:   same-day re-identification across CCTV; port: Japan Port gates.
    # Only "general" scores identically in the hosted Postgres matcher, which
    # compares raw cosines; the other two apply a learned transform first.
    ayonix_profile: str = "general"
    ayonix_device: str = "auto"  # auto | cpu | cuda | dml
    # Context kept around each detected face when it is handed to the engine,
    # as a fraction of the face's longer side on every edge. The engine runs
    # its own detector and alignment on what it receives.
    ayonix_crop_margin: float = 0.6
    # Re-embed enrolment photos stored on disk that have no template from the
    # active engine yet, in the background at startup. Without it, switching
    # engines leaves every enrolled person unmatchable until re-enrolled.
    ayonix_reembed_on_start: bool = True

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
