import re
from importlib.util import find_spec
from typing import Any
from urllib.parse import parse_qsl, unquote, urlencode, urlparse, urlunparse

from pydantic import ValidationInfo, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from .aws import rds_iam_password


def _parse_libpq_options(opts: str) -> dict[str, str]:
    # libpq's `options` flag is a string like `-c key=value -c key2=value2`
    # (the `-c` may also be glued to the key, e.g. `-csearch_path=...`).
    # asyncpg has no equivalent, so we lift each `-c` pair into server_settings.
    return dict(re.findall(r"-c\s*([^=\s]+)=(\S+)", opts))


def _is_azure_postgres_host(hostname: str | None) -> bool:
    return bool(hostname) and hostname.endswith(".postgres.database.azure.com")


# The schema name is interpolated into SQL (identifiers can't be bound as
# parameters), so it is restricted to a plain identifier. Postgres truncates
# identifiers past 63 bytes, which would silently point Argus at another schema.
_PLAIN_IDENTIFIER = re.compile(r"[A-Za-z_][A-Za-z0-9_]{0,62}")

# The values of `sslmode` that never fall back to an unencrypted connection.
_TLS_MODES = ("require", "verify-ca", "verify-full")


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="ARGUS_", env_file=".env", extra="ignore")

    database_url: str = "postgresql+asyncpg://argus:argus@localhost:5432/argus"
    # Sign in to Amazon RDS or Aurora with a short-lived IAM token, made from the
    # AWS credentials Argus runs with, instead of the password in the URL.
    aws_iam_auth: bool = False
    # Argus is an unauthenticated read-only dev tool, typically bound to
    # localhost. The default opens CORS / WebSocket origins so the bundled
    # console works on any port and any custom Vite dev port works without
    # extra config. Operators who expose Argus beyond localhost should
    # narrow this to their console origin(s).
    cors_origins: str = "*"
    log_level: str = "INFO"
    # Postgres schema holding the DBOS system tables. Mirrors DBOS's own
    # `dbos_system_schema` config key: copy that value here if the app sets it.
    # Matched case-sensitively, because DBOS quotes the name when it creates
    # the schema. Ignored on SQLite, which has no schema namespace.
    dbos_system_schema: str = "dbos"

    # Realtime (WebSocket) layer. The /ws endpoint runs server-side polling
    # tasks and broadcasts deltas to subscribed clients. Disable to fall back
    # to client-side REST polling.
    realtime_enabled: bool = True
    # Default tick interval for data channels (workflows, stats, schedules,
    # notifications). Health uses its own slower interval. Pollers gate the
    # heavy query behind a cheap "did anything change?" cursor query, so this
    # is roughly the upper bound on update latency, not query rate.
    realtime_interval_ms: int = 2000
    realtime_health_interval_ms: int = 5000
    # Cap subscriptions per client connection. A misbehaving (or compromised)
    # client otherwise could open one socket and spin up unlimited keyed
    # pollers by sending distinct param hashes.
    realtime_max_subs_per_conn: int = 64

    @field_validator("database_url")
    @classmethod
    def _force_async_driver(cls, v: str) -> str:
        # Argus ships asyncpg + aiosqlite. Rewrite bare scheme URLs so users
        # can paste a standard libpq / DBOS-style connection string without
        # hitting a sync-driver ImportError from SQLAlchemy's default pick.
        for prefix in ("postgresql://", "postgres://"):
            if v.startswith(prefix):
                return "postgresql+asyncpg://" + v[len(prefix) :]
        if v.startswith("sqlite://") and not v.startswith("sqlite+"):
            return "sqlite+aiosqlite://" + v[len("sqlite://") :]
        return v

    @field_validator("aws_iam_auth")
    @classmethod
    def _require_what_iam_auth_needs(cls, v: bool, info: ValidationInfo) -> bool:
        # A database_url that is itself invalid is missing here, and reported anyway.
        url = info.data.get("database_url")
        if not v or url is None:
            return v
        parsed = urlparse(url)
        if not parsed.scheme.startswith("postgresql"):
            raise ValueError("aws_iam_auth needs a Postgres database_url")
        if not parsed.hostname or not parsed.username:
            raise ValueError("aws_iam_auth needs a host and a user in database_url")
        sslmode = dict(parse_qsl(parsed.query)).get("sslmode", "require")
        if sslmode not in _TLS_MODES:
            raise ValueError(
                f"aws_iam_auth sends a token that must be encrypted, so sslmode has to be "
                f"one of {', '.join(_TLS_MODES)}; got {sslmode!r}"
            )
        if find_spec("botocore") is None:
            raise ValueError("aws_iam_auth needs botocore: pip install 'dbos-argus[aws]'")
        return v

    @field_validator("dbos_system_schema")
    @classmethod
    def _require_plain_identifier(cls, v: str) -> str:
        if not _PLAIN_IDENTIFIER.fullmatch(v):
            raise ValueError(
                f"dbos_system_schema must be a plain identifier (letters, digits and "
                f"underscores, not starting with a digit, at most 63 characters); got {v!r}"
            )
        return v

    @property
    def quoted_dbos_system_schema(self) -> str:
        # Safe to wrap in quotes without escaping: the validator above rules
        # out every character that could close the quoted identifier.
        return f'"{self.dbos_system_schema}"'

    def asyncpg_engine_args(self) -> tuple[str, dict[str, Any]]:
        # Translate libpq-style query params on the URL into asyncpg connect
        # kwargs, since asyncpg.connect() rejects unknown kwargs (e.g. it has
        # no `options=` and uses `ssl=` instead of `sslmode=`).
        parsed = urlparse(self.database_url)
        params = dict(parse_qsl(parsed.query))
        connect_args: dict[str, Any] = {}

        if "options" in params:
            server_settings = _parse_libpq_options(params.pop("options"))
            if server_settings:
                connect_args["server_settings"] = server_settings

        if "sslmode" in params:
            connect_args["ssl"] = params.pop("sslmode")
        elif _is_azure_postgres_host(parsed.hostname):
            # Azure Database for PostgreSQL requires TLS. Default to libpq's
            # common `sslmode=require` behavior so pasted Azure URLs work
            # without an extra query param, while still letting explicit
            # sslmode=... override this default.
            connect_args["ssl"] = "require"

        if self.aws_iam_auth and parsed.hostname and parsed.username:
            connect_args.setdefault("ssl", "require")
            connect_args["password"] = rds_iam_password(
                parsed.hostname, parsed.port or 5432, unquote(parsed.username)
            )

        cleaned = urlunparse(parsed._replace(query=urlencode(params)))
        return cleaned, connect_args

    @property
    def cors_origins_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]


settings = Settings()
