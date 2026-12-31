"""Command-line entry point for `dbos-argus`.

Settings are loaded at module import time, so any env vars we want the running
app to see have to be in `os.environ` *before* uvicorn imports `dbos_argus.main`.
We pass the app as an import string for that reason.
"""

import asyncio
import json
import os
import sys

import click
import uvicorn

from . import __version__
from .compat import required_revision
from .schema_dump import load_full_dump


def _version_message() -> str:
    """`dbos-argus X.Y.Z (tested against DBOS Y.Y.Y, needs schema revision N)`.

    The revision is the actionable half: it's what `dbos.dbos_migrations.version`
    must reach for this build's queries to work, and it's printable without a
    database connection.
    """
    try:
        tested = load_full_dump().meta.get("dbos_version", "unknown")
    except Exception:
        tested = "unknown"
    pg = required_revision("postgres")
    sqlite = required_revision("sqlite")
    return (
        f"%(prog)s %(version)s (tested against DBOS {tested}; "
        f"needs dbos_migrations.version >= {pg} on Postgres, >= {sqlite} on SQLite)"
    )


@click.command(context_settings={"help_option_names": ["-h", "--help"]})
@click.version_option(
    __version__,
    "-V",
    "--version",
    prog_name="dbos-argus",
    message=_version_message(),
)
@click.option(
    "--db-url",
    envvar="ARGUS_DATABASE_URL",
    help=(
        "Postgres URL of the DBOS app's database "
        "(e.g. postgresql+asyncpg://user:pass@host:5432/db). "
        "Also reads ARGUS_DATABASE_URL."
    ),
)
@click.option(
    "--dbos-system-schema",
    envvar="ARGUS_DBOS_SYSTEM_SCHEMA",
    help=(
        "Postgres schema holding the DBOS system tables. Set it to the same value "
        "as your DBOS app's `dbos_system_schema` config key. Ignored on SQLite. "
        "Also reads ARGUS_DBOS_SYSTEM_SCHEMA.  [default: dbos]"
    ),
)
@click.option(
    "--aws-iam-auth",
    is_flag=True,
    envvar="ARGUS_AWS_IAM_AUTH",
    help=(
        "Sign in to Amazon RDS or Aurora with an IAM token instead of a password. "
        "Needs the `aws` extra. Also reads ARGUS_AWS_IAM_AUTH."
    ),
)
@click.option(
    "--host",
    default="127.0.0.1",
    show_default=True,
    help="Interface to bind. Use 0.0.0.0 to expose on all interfaces.",
)
@click.option(
    "--port",
    default=8090,
    show_default=True,
    type=int,
    help="Port to bind.",
)
@click.option(
    "--log-level",
    default="info",
    show_default=True,
    type=click.Choice(["critical", "error", "warning", "info", "debug", "trace"]),
)
@click.option(
    "--cors-origins",
    envvar="ARGUS_CORS_ORIGINS",
    help="Comma-separated allowed CORS origins. Also reads ARGUS_CORS_ORIGINS.",
)
@click.option(
    "--dump-schema",
    is_flag=True,
    help=(
        "Connect to --db-url, print the live DBOS system schema as JSON to stdout, "
        "and exit. Use this to regenerate the snapshot at "
        "dbos_argus/data/expected_schema.json against a fresh DBOS DB."
    ),
)
@click.option(
    "--dump-schema-name",
    help="Schema to dump when --dump-schema is set.  [default: the --dbos-system-schema value]",
)
def main(
    db_url: str | None,
    dbos_system_schema: str | None,
    aws_iam_auth: bool,
    host: str,
    port: int,
    log_level: str,
    cors_origins: str | None,
    dump_schema: bool,
    dump_schema_name: str | None,
) -> None:
    """Run the dbos-argus workflow viewer (FastAPI + bundled SPA)."""
    if db_url:
        os.environ["ARGUS_DATABASE_URL"] = db_url
    if dbos_system_schema:
        os.environ["ARGUS_DBOS_SYSTEM_SCHEMA"] = dbos_system_schema
    if aws_iam_auth:
        os.environ["ARGUS_AWS_IAM_AUTH"] = "true"
    if cors_origins:
        os.environ["ARGUS_CORS_ORIGINS"] = cors_origins
    os.environ["ARGUS_LOG_LEVEL"] = log_level.upper()
    _check_settings()

    if dump_schema:
        _dump_schema_and_exit(dump_schema_name)
        return

    uvicorn.run(
        "dbos_argus.main:app",
        host=host,
        port=port,
        log_level=log_level,
    )


def _check_settings() -> None:
    """Report an invalid setting as a usage error rather than a traceback.

    Left alone, a bad value surfaces as a pydantic `ValidationError` raised from
    deep inside uvicorn's import of the app. Must run after `main()` has exported
    the CLI flags to `os.environ`, for the reason in the module docstring.
    """
    from pydantic import ValidationError

    try:
        # Importing the module builds the `settings` singleton. `Settings()` is
        # called explicitly as well so the check doesn't depend on this being
        # the module's first import.
        from .settings import Settings

        Settings()
    except ValidationError as exc:
        # Only `loc` and `msg` are printed. The error's `input` is left out
        # because for `database_url` it would echo the password.
        problems = "\n".join(
            f"  ARGUS_{'_'.join(str(part) for part in err['loc']).upper()}: "
            f"{err['msg'].removeprefix('Value error, ')}"
            for err in exc.errors()
        )
        raise click.UsageError(f"Invalid configuration:\n{problems}") from None


def _dump_schema_and_exit(schema_name: str | None) -> None:
    # Imported lazily so server-only deps don't load when the CLI just dumps,
    # and so `settings` sees the env vars `main()` just exported.
    from .db import engine
    from .schema_dump import dump_live_schema, to_json
    from .settings import settings

    schema_name = schema_name or settings.dbos_system_schema

    async def _run() -> dict[str, object]:
        async with engine.connect() as conn:
            dump = await dump_live_schema(conn, schema=schema_name)
        await engine.dispose()
        return to_json(dump)

    payload = asyncio.run(_run())
    json.dump(payload, sys.stdout, indent=2)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
