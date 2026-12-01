import time
from pathlib import Path

from job_scout_mcp import session
from job_scout_mcp.config import Config

SUPABASE = "http://supabase.test"
AGENT = "http://agent.test"


def fake_config(tmp_path: Path) -> Config:
    return Config(
        supabase_url=SUPABASE, supabase_key="publishable", agent_url=AGENT, session_path=tmp_path / "job-scout" / "session.json"
    )


def signed_in(config: Config, expires_in: float = 3600) -> None:
    session.save(config, session.Session(access_token="access", refresh_token="refresh", expires_at=time.time() + expires_in))
