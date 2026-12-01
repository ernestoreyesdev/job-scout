import sys

import httpx

from job_scout_mcp import session
from job_scout_mcp.client import TIMEOUT, JobScout
from job_scout_mcp.config import Config, load_config
from job_scout_mcp.server import build_server

USAGE = "Usage: job-scout-mcp [login]. With no command it serves the tools over stdio."


def main() -> None:
    config = load_config()
    command = sys.argv[1:]
    if command == ["login"]:
        login(config)
    elif not command:
        build_server(JobScout(config)).run()
    else:
        raise SystemExit(USAGE)


def login(config: Config) -> None:
    """Signs in with the link from Job Scout's sign-in email, pasted without opening it."""
    with httpx.Client(timeout=TIMEOUT) as http:
        try:
            session.send_link(config, input("Job Scout email: ").strip(), http)
            print("Check your email. Copy the sign-in link without opening it, since opening it uses it up.")
            session.sign_in_with_link(config, input("Paste the link: "), http)
        except session.SignInError as error:
            raise SystemExit(str(error)) from None
    print(f"Signed in. The session is saved in {config.session_path}.")


if __name__ == "__main__":
    main()
