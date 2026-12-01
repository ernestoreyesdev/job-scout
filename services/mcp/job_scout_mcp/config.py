import os
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Config:
    """
    Where Job Scout runs, read from JOB_SCOUT_SUPABASE_URL, JOB_SCOUT_SUPABASE_KEY (the publishable key) and
    JOB_SCOUT_AGENT_URL, and where the signed-in session is saved.
    """

    supabase_url: str
    supabase_key: str
    agent_url: str
    session_path: Path


def load_config() -> Config:
    missing = [name for name in ("JOB_SCOUT_SUPABASE_URL", "JOB_SCOUT_SUPABASE_KEY", "JOB_SCOUT_AGENT_URL") if not os.environ.get(name)]
    if missing:
        raise SystemExit(f"Set {', '.join(missing)} first. The README shows where.")
    config_home = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")
    return Config(
        supabase_url=os.environ["JOB_SCOUT_SUPABASE_URL"].rstrip("/"),
        supabase_key=os.environ["JOB_SCOUT_SUPABASE_KEY"],
        agent_url=os.environ["JOB_SCOUT_AGENT_URL"].rstrip("/"),
        session_path=config_home / "job-scout" / "session.json",
    )
