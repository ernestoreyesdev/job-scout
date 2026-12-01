import base64
import json
from typing import Any

import httpx

from job_scout_mcp import session
from job_scout_mcp.config import Config

# Seconds a request may take; analyzing a job calls Claude, so the agent gets longer.
TIMEOUT = httpx.Timeout(30, read=120)
JOB_POSSIBLE_DUPLICATE = "job_possible_duplicate"


class JobScoutError(Exception):
    """A request Job Scout refused; the message is what it said, with the job it named when there is one."""


class JobScout:
    """
    Reads and writes the user's data as the signed-in user: the database through Supabase, where row-level security
    applies as it does in the browser, and the agent's routes with the same access token.
    """

    def __init__(self, config: Config, http: httpx.Client | None = None):
        self.config = config
        self.http = http or httpx.Client(timeout=TIMEOUT)

    def select(self, table: str, params: dict[str, str]) -> list[dict[str, Any]]:
        res = self.http.get(f"{self.config.supabase_url}/rest/v1/{table}", params=params, headers=self.headers())
        return checked(res)

    def update(self, table: str, filters: dict[str, str], patch: dict[str, Any]) -> list[dict[str, Any]]:
        res = self.http.patch(
            f"{self.config.supabase_url}/rest/v1/{table}",
            params=filters,
            json=patch,
            headers={**self.headers(), "Prefer": "return=representation"},
        )
        return checked(res)

    def agent(self, path: str, body: dict[str, Any] | None = None) -> dict[str, Any]:
        res = self.http.post(
            f"{self.config.agent_url}{path}",
            json=body or {},
            headers={"Authorization": f"Bearer {session.access_token(self.config, self.http)}"},
        )
        return checked(res)

    def headers(self) -> dict[str, str]:
        token = session.access_token(self.config, self.http)
        return {"apikey": self.config.supabase_key, "Authorization": f"Bearer {token}"}

    def delete(self, table: str, filters: dict[str, str]) -> list[dict[str, Any]]:
        res = self.http.delete(
            f"{self.config.supabase_url}/rest/v1/{table}",
            params=filters,
            headers={**self.headers(), "Prefer": "return=representation"},
        )
        return checked(res)

    def insert(
        self, table: str, rows: dict[str, Any], params: dict[str, str] | None = None, resolution: str | None = None
    ) -> list[dict[str, Any]]:
        """Inserts rows; `resolution` (merge-duplicates or ignore-duplicates) makes it an upsert."""
        prefer = "return=representation" + (f",resolution={resolution}" if resolution else "")
        res = self.http.post(
            f"{self.config.supabase_url}/rest/v1/{table}",
            params=params or {},
            json=rows,
            headers={**self.headers(), "Prefer": prefer},
        )
        return checked(res)

    def user_id(self) -> str:
        """The signed-in user's id, from the session's access token."""
        payload = session.access_token(self.config, self.http).split(".")[1]
        return json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))["sub"]


def checked(res: httpx.Response) -> Any:
    if res.is_success:
        return res.json()
    try:
        body = res.json()
    except ValueError:
        raise JobScoutError(f"Job Scout answered {res.status_code}: {res.text[:300]}") from None
    if body.get("code") == JOB_POSSIBLE_DUPLICATE and body.get("application_id"):
        raise JobScoutError(
            f"This job may already be in Jobs as job {body['application_id']}. Show that job to the user, and add this "
            "one with add_anyway only if they confirm."
        )
    message = str(body.get("detail") or body.get("message") or res.status_code)
    if body.get("application_id"):
        message += f" (job id {body['application_id']})"
    raise JobScoutError(message)
