import json
import os
import time
from dataclasses import asdict, dataclass
from urllib.parse import parse_qs, urlparse

import httpx

from job_scout_mcp.config import Config

# Seconds before expiry an access token is refreshed.
REFRESH_MARGIN = 60


class SignInError(Exception):
    """Signing in, or keeping the session, failed; the message says what to do."""


@dataclass
class Session:
    access_token: str
    refresh_token: str
    expires_at: float


def send_link(config: Config, email: str, http: httpx.Client) -> None:
    """Emails the account's usual sign-in link; an address with no account gets an error."""
    res = http.post(
        f"{config.supabase_url}/auth/v1/otp",
        headers={"apikey": config.supabase_key},
        json={"email": email, "create_user": False},
    )
    if res.status_code != 200:
        raise SignInError(f"Could not send the sign-in email: {auth_message(res)}")


def sign_in_with_link(config: Config, link: str, http: httpx.Client) -> Session:
    """Trades the token in a sign-in link for a session and saves it."""
    query = parse_qs(urlparse(link.strip()).query)
    if "token" not in query:
        raise SignInError("That isn't a sign-in link. Copy the whole link from the email without opening it.")
    res = http.post(
        f"{config.supabase_url}/auth/v1/verify",
        headers={"apikey": config.supabase_key},
        json={"type": query.get("type", ["magiclink"])[0], "token_hash": query["token"][0]},
    )
    if res.status_code != 200:
        raise SignInError(f"That link didn't work, it may be used or expired: {auth_message(res)}")
    session = from_auth(res.json())
    save(config, session)
    return session


def access_token(config: Config, http: httpx.Client) -> str:
    """The saved session's access token, refreshed and saved again when it's about to expire."""
    session = load(config)
    if session.expires_at - REFRESH_MARGIN > time.time():
        return session.access_token
    res = http.post(
        f"{config.supabase_url}/auth/v1/token",
        params={"grant_type": "refresh_token"},
        headers={"apikey": config.supabase_key},
        json={"refresh_token": session.refresh_token},
    )
    if res.status_code != 200:
        raise SignInError("The Job Scout session has ended. Run `job-scout-mcp login` again.")
    session = from_auth(res.json())
    save(config, session)
    return session.access_token


def load(config: Config) -> Session:
    try:
        return Session(**json.loads(config.session_path.read_text()))
    except FileNotFoundError:
        raise SignInError("Not signed in to Job Scout. Run `job-scout-mcp login` first.") from None


def save(config: Config, session: Session) -> None:
    """Writes the session readable by the user only."""
    config.session_path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(config.session_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as file:
        json.dump(asdict(session), file)


def from_auth(body: dict[str, object]) -> Session:
    return Session(
        access_token=str(body["access_token"]),
        refresh_token=str(body["refresh_token"]),
        expires_at=time.time() + float(str(body["expires_in"])),
    )


def auth_message(res: httpx.Response) -> str:
    try:
        body = res.json()
    except ValueError:
        return res.text[:200]
    return str(body.get("msg") or body.get("error_description") or body.get("message") or res.status_code)
