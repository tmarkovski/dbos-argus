"""Signing in to Amazon RDS and Aurora with an IAM token instead of a password."""

import asyncio
import os
import re
from collections.abc import Awaitable, Callable
from functools import cache
from typing import Any

_RDS_HOST = re.compile(r"\.([a-z0-9-]+)\.rds\.amazonaws\.com$")


@cache
def _rds_client(region: str | None) -> Any:
    # Imported here because botocore comes with the `aws` extra. The client is kept
    # because it is slow to build and renews its own credentials.
    from botocore.session import get_session

    return get_session().create_client("rds", region_name=region)


def rds_iam_password(host: str, port: int, user: str) -> Callable[[], Awaitable[str]]:
    """What to give asyncpg as the password: it calls this for every connection it
    opens. A token is good for 15 minutes, but only signing in needs it, so a
    connection outlives the token it was opened with."""
    # Any other host is in the region AWS is configured with. botocore doesn't read
    # AWS_REGION, which is the variable that EKS, ECS and Lambda set.
    match = _RDS_HOST.search(host)
    region = match[1] if match else os.environ.get("AWS_REGION")

    def token() -> str:
        return _rds_client(region).generate_db_auth_token(
            DBHostname=host, Port=port, DBUsername=user
        )

    # Finding the credentials can take a network call.
    async def password() -> str:
        return await asyncio.to_thread(token)

    return password
