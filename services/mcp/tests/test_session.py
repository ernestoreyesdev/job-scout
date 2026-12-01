import json
import stat

import httpx
import pytest
import respx

from job_scout_mcp import session
from tests.fakes import SUPABASE, fake_config, signed_in

LINK = "https://project.supabase.co/auth/v1/verify?token=hashed&type=magiclink&redirect_to=https://app"
AUTH = {"access_token": "new-access", "refresh_token": "new-refresh", "expires_in": 3600}


@respx.mock
def test_link_signs_in_and_saves_the_session_for_the_user_only(tmp_path):
    config = fake_config(tmp_path)
    verify = respx.post(f"{SUPABASE}/auth/v1/verify").mock(return_value=httpx.Response(200, json=AUTH))

    session.sign_in_with_link(config, f"  {LINK}\n", httpx.Client())

    assert json.loads(verify.calls[0].request.content) == {"type": "magiclink", "token_hash": "hashed"}
    assert json.loads(config.session_path.read_text())["refresh_token"] == "new-refresh"
    assert stat.S_IMODE(config.session_path.stat().st_mode) == 0o600


def test_text_without_a_token_is_not_a_link(tmp_path):
    with pytest.raises(session.SignInError, match="isn't a sign-in link"):
        session.sign_in_with_link(fake_config(tmp_path), "https://app/login", httpx.Client())


@respx.mock
def test_used_link_says_so(tmp_path):
    respx.post(f"{SUPABASE}/auth/v1/verify").mock(
        return_value=httpx.Response(403, json={"msg": "Email link is invalid or has expired"})
    )
    with pytest.raises(session.SignInError, match="invalid or has expired"):
        session.sign_in_with_link(fake_config(tmp_path), LINK, httpx.Client())


@respx.mock
def test_sign_in_email_is_only_for_existing_accounts(tmp_path):
    otp = respx.post(f"{SUPABASE}/auth/v1/otp").mock(return_value=httpx.Response(200, json={}))

    session.send_link(fake_config(tmp_path), "me@example.com", httpx.Client())

    assert json.loads(otp.calls[0].request.content) == {"email": "me@example.com", "create_user": False}


@respx.mock
def test_fresh_token_is_used_as_saved(tmp_path):
    config = fake_config(tmp_path)
    signed_in(config)
    refresh = respx.post(f"{SUPABASE}/auth/v1/token")

    assert session.access_token(config, httpx.Client()) == "access"
    assert not refresh.called


@respx.mock
def test_expiring_token_is_refreshed_and_the_new_session_saved(tmp_path):
    config = fake_config(tmp_path)
    signed_in(config, expires_in=10)
    refresh = respx.post(f"{SUPABASE}/auth/v1/token", params={"grant_type": "refresh_token"}).mock(
        return_value=httpx.Response(200, json=AUTH)
    )

    assert session.access_token(config, httpx.Client()) == "new-access"
    assert json.loads(refresh.calls[0].request.content) == {"refresh_token": "refresh"}
    assert session.load(config).refresh_token == "new-refresh"


@respx.mock
def test_ended_session_asks_to_log_in_again(tmp_path):
    config = fake_config(tmp_path)
    signed_in(config, expires_in=0)
    respx.post(f"{SUPABASE}/auth/v1/token").mock(return_value=httpx.Response(400, json={"msg": "Invalid Refresh Token"}))

    with pytest.raises(session.SignInError, match="login"):
        session.access_token(config, httpx.Client())


def test_no_saved_session_asks_to_log_in(tmp_path):
    with pytest.raises(session.SignInError, match="Not signed in"):
        session.access_token(fake_config(tmp_path), httpx.Client())
