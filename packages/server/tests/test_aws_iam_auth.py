"""Signing in with an IAM token. Tokens are signed locally, so made-up credentials
are enough to see what one is for; no test here calls AWS."""

from __future__ import annotations

from urllib.parse import parse_qs, urlparse

import pytest
from dbos_argus import aws, settings
from dbos_argus.db.postgres import PostgresArgusDB
from dbos_argus.settings import Settings
from pydantic import ValidationError

HOST = "app.cluster-abc123.eu-west-1.rds.amazonaws.com"


@pytest.fixture(autouse=True)
def _aws_credentials(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", "AKIDEXAMPLE")
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", "not-a-real-secret")
    monkeypatch.setenv("AWS_DEFAULT_REGION", "us-east-2")
    for name in ("AWS_SESSION_TOKEN", "AWS_PROFILE", "AWS_REGION"):
        monkeypatch.delenv(name, raising=False)
    aws._rds_client.cache_clear()


async def token(url: str) -> tuple[str, dict[str, list[str]]]:
    """The host and port a token is for, and its parameters."""
    _, connect_args = Settings(database_url=url, aws_iam_auth=True).asyncpg_engine_args()
    parsed = urlparse("https://" + await connect_args["password"]())
    return parsed.netloc, parse_qs(parsed.query)


async def test_token_is_for_the_host_port_and_user_of_the_url() -> None:
    where, params = await token(f"postgresql://argus%40ro@{HOST}:6432/app")
    assert where == f"{HOST}:6432"
    assert params["Action"] == ["connect"]
    assert params["DBUser"] == ["argus@ro"]
    assert params["X-Amz-Expires"] == ["900"]
    # The region of the database, not the one AWS is configured with.
    assert "/eu-west-1/rds-db/" in params["X-Amz-Credential"][0]


async def test_port_and_region_have_defaults(monkeypatch: pytest.MonkeyPatch) -> None:
    where, params = await token("postgresql://argus@db.internal/app")
    assert where == "db.internal:5432"
    assert "/us-east-2/rds-db/" in params["X-Amz-Credential"][0]

    monkeypatch.setenv("AWS_REGION", "ap-south-1")
    _, params = await token("postgresql://argus@db.internal/app")
    assert "/ap-south-1/rds-db/" in params["X-Amz-Credential"][0]


async def test_every_connection_gets_a_token_of_its_own(monkeypatch: pytest.MonkeyPatch) -> None:
    made: list[str] = []

    class Client:
        def generate_db_auth_token(self, **_: object) -> str:
            made.append(f"token-{len(made)}")
            return made[-1]

    monkeypatch.setattr(aws, "_rds_client", lambda _region: Client())
    password = aws.rds_iam_password(HOST, 5432, "argus")
    assert [await password(), await password()] == ["token-0", "token-1"]


async def test_engine_signs_in_with_the_token_over_tls(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: dict[str, object] = {}

    async def connect(**kwargs: object) -> None:
        seen.update(kwargs)
        raise ConnectionRefusedError

    monkeypatch.setattr("asyncpg.connect", connect)
    db = PostgresArgusDB(
        Settings(database_url=f"postgresql://argus:stale@{HOST}/app", aws_iam_auth=True)
    )
    with pytest.raises(ConnectionRefusedError):
        await db.healthcheck()
    assert (seen["host"], seen["user"], seen["ssl"]) == (HOST, "argus", "require")
    assert callable(seen["password"]), "not the password in the URL"


def test_off_by_default(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("ARGUS_AWS_IAM_AUTH", raising=False)
    _, connect_args = Settings(
        database_url=f"postgresql://argus:pw@{HOST}/app"
    ).asyncpg_engine_args()
    assert connect_args == {}


def test_a_stricter_sslmode_is_kept() -> None:
    s = Settings(
        database_url=f"postgresql://argus@{HOST}/app?sslmode=verify-full", aws_iam_auth=True
    )
    assert s.asyncpg_engine_args()[1]["ssl"] == "verify-full"


@pytest.mark.parametrize(
    ("url", "problem"),
    [
        ("sqlite:////data/app.sqlite", "Postgres"),
        (f"postgresql://{HOST}/app", "user"),
        ("postgresql://argus@/app", "host"),
        (f"postgresql://argus@{HOST}/app?sslmode=disable", "sslmode"),
        (f"postgresql://argus@{HOST}/app?sslmode=prefer", "sslmode"),
    ],
)
def test_rejects_a_url_it_cannot_work_with(url: str, problem: str) -> None:
    with pytest.raises(ValidationError, match=problem):
        Settings(database_url=url, aws_iam_auth=True)


def test_says_which_extra_is_missing(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "find_spec", lambda _name: None)
    with pytest.raises(ValidationError, match=r"dbos-argus\[aws\]"):
        Settings(database_url=f"postgresql://argus@{HOST}/app", aws_iam_auth=True)
