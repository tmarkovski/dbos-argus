"""Reads whose SQL is identical on Postgres and SQLite.

The two adapters diverge where the dialects do (percentiles, array operators,
DFS ordering). Everything here is plain enough to run on both, so it is written
once and takes the table prefix: `"dbos".` on Postgres, empty on SQLite. The
adapters own the connection and decide what a missing schema means.
"""

from __future__ import annotations

from collections.abc import Sequence

from sqlalchemy import bindparam, text
from sqlalchemy.ext.asyncio import AsyncConnection

from ..workflow_status import (
    ACTIVE_STATUSES_SQL,
    ERROR_STATUSES_SQL,
)
from .rows import (
    ApplicationVersionRow,
    FailureRow,
    ForkRow,
    InputRow,
    OverviewQuery,
    QueuePartitionRow,
    StreamRow,
    StreamValueRow,
)

# What DBOS writes to a stream to close it: `_dbos_stream_closed_sentinel` in
# `dbos/_sys_db.py`, always serialized as portable JSON.
_STREAM_CLOSED_SQL = "'\"__DBOS_STREAM_CLOSED__\"'"


async def read_workflow_input(conn: AsyncConnection, p: str, workflow_id: str) -> InputRow | None:
    row = (
        await conn.execute(
            text(
                f"""
                SELECT COALESCE(wi.inputs, ws.inputs) AS inputs, ws.serialization
                FROM {p}workflow_status ws
                LEFT JOIN {p}workflow_input wi ON wi.workflow_uuid = ws.workflow_uuid
                WHERE ws.workflow_uuid = :workflow_id
                """
            ),
            {"workflow_id": workflow_id},
        )
    ).fetchone()
    return None if row is None else InputRow(inputs=row.inputs, serialization=row.serialization)


async def read_streams(
    conn: AsyncConnection, p: str, workflow_ids: Sequence[str]
) -> list[StreamRow]:
    rows = (
        await conn.execute(
            text(
                f"""
                SELECT
                    workflow_uuid,
                    key,
                    SUM(CASE WHEN value = {_STREAM_CLOSED_SQL} THEN 0 ELSE 1 END) AS entries,
                    MAX(CASE WHEN value = {_STREAM_CLOSED_SQL} THEN 1 ELSE 0 END) AS closed
                FROM {p}streams
                WHERE workflow_uuid IN :workflow_ids
                GROUP BY workflow_uuid, key
                ORDER BY workflow_uuid, key
                """
            ).bindparams(bindparam("workflow_ids", expanding=True)),
            {"workflow_ids": list(workflow_ids)},
        )
    ).fetchall()
    return [
        StreamRow(
            workflow_uuid=r.workflow_uuid,
            key=r.key,
            entries=int(r.entries),
            closed=bool(r.closed),
        )
        for r in rows
    ]


async def read_stream_values(
    conn: AsyncConnection, p: str, workflow_id: str, key: str, limit: int
) -> list[StreamValueRow]:
    rows = (
        await conn.execute(
            text(
                f"""
                SELECT
                    s."offset" AS stream_offset,
                    s.value,
                    s.serialization,
                    s.function_id,
                    o.completed_at_epoch_ms AS written_ms
                FROM {p}streams s
                LEFT JOIN {p}operation_outputs o
                    ON o.workflow_uuid = s.workflow_uuid AND o.function_id = s.function_id
                WHERE s.workflow_uuid = :workflow_id
                  AND s.key = :key
                  AND s.value <> {_STREAM_CLOSED_SQL}
                ORDER BY s."offset" DESC
                LIMIT :limit
                """
            ),
            {"workflow_id": workflow_id, "key": key, "limit": limit},
        )
    ).fetchall()
    return [
        StreamValueRow(
            offset=r.stream_offset,
            value=r.value,
            serialization=r.serialization,
            function_id=r.function_id,
            written_ms=r.written_ms,
        )
        for r in reversed(rows)
    ]


async def read_forks(conn: AsyncConnection, p: str, workflow_ids: Sequence[str]) -> list[ForkRow]:
    rows = (
        await conn.execute(
            text(
                f"""
                SELECT workflow_uuid, forked_from, status, created_at
                FROM {p}workflow_status
                WHERE forked_from IN :workflow_ids
                ORDER BY created_at DESC, workflow_uuid
                """
            ).bindparams(bindparam("workflow_ids", expanding=True)),
            {"workflow_ids": list(workflow_ids)},
        )
    ).fetchall()
    return [
        ForkRow(
            workflow_uuid=r.workflow_uuid,
            forked_from=r.forked_from,
            status=r.status,
            created_ms=r.created_at,
        )
        for r in rows
    ]


async def read_queue_partitions(
    conn: AsyncConnection, p: str
) -> dict[str, list[QueuePartitionRow]]:
    rows = (
        await conn.execute(
            text(
                f"""
                SELECT
                    queue_name,
                    queue_partition_key,
                    SUM(CASE WHEN status = 'ENQUEUED' THEN 1 ELSE 0 END) AS enqueued,
                    SUM(CASE WHEN status = 'PENDING' THEN 1 ELSE 0 END) AS running
                FROM {p}workflow_status
                WHERE status IN ('ENQUEUED', 'PENDING')
                  AND queue_name IS NOT NULL
                  AND queue_partition_key IS NOT NULL
                GROUP BY queue_name, queue_partition_key
                ORDER BY queue_name, queue_partition_key
                """
            )
        )
    ).fetchall()
    out: dict[str, list[QueuePartitionRow]] = {}
    for r in rows:
        out.setdefault(r.queue_name, []).append(
            QueuePartitionRow(
                key=r.queue_partition_key, enqueued=int(r.enqueued), running=int(r.running)
            )
        )
    return out


async def read_application_versions(conn: AsyncConnection, p: str) -> list[ApplicationVersionRow]:
    """Newest first. `version_timestamp`, not `created_at`, is what DBOS ranks
    versions by: re-activating an old version moves its timestamp."""
    rows = (
        await conn.execute(
            text(
                f"""
                SELECT version_name, application_name, version_timestamp
                FROM {p}application_versions
                ORDER BY version_timestamp DESC, version_name
                LIMIT 100
                """
            )
        )
    ).fetchall()
    return [
        ApplicationVersionRow(
            version=r.version_name,
            application_name=r.application_name,
            deployed_ms=r.version_timestamp,
        )
        for r in rows
    ]


async def read_application_names(conn: AsyncConnection, p: str) -> list[str]:
    """Every application that registered a version, which DBOS does when it launches."""
    rows = await conn.execute(
        text(
            f"""
            SELECT DISTINCT application_name FROM {p}application_versions
            WHERE application_name IS NOT NULL
            """
        )
    )
    return sorted(r.application_name for r in rows)


async def read_failures(conn: AsyncConnection, p: str, query: OverviewQuery) -> list[FailureRow]:
    rows = (
        await conn.execute(
            text(
                f"""
                SELECT
                    ws.workflow_uuid, ws.name, ws.status, ws.created_at, ws.serialization,
                    COALESCE(wo.error, ws.error) AS error
                FROM {p}workflow_status ws
                LEFT JOIN {p}workflow_output wo ON wo.workflow_uuid = ws.workflow_uuid
                WHERE ws.status IN {ERROR_STATUSES_SQL}
                  AND ws.created_at >= :since_ms
                  AND ws.created_at < :until_ms
                ORDER BY ws.created_at DESC, ws.workflow_uuid
                LIMIT :limit
                """
            ),
            {
                "since_ms": query.since_ms,
                "until_ms": query.until_ms,
                "limit": query.max_failures,
            },
        )
    ).fetchall()
    return [
        FailureRow(
            workflow_uuid=r.workflow_uuid,
            name=r.name,
            status=r.status,
            created_ms=r.created_at,
            error=r.error,
            serialization=r.serialization,
        )
        for r in rows
    ]


async def read_overview_cursor(conn: AsyncConnection, p: str) -> tuple:
    row = (
        await conn.execute(
            text(
                f"""
                SELECT
                    (SELECT MAX(created_at) FROM {p}workflow_status) AS created,
                    (SELECT MAX(started_at_epoch_ms) FROM {p}workflow_status) AS started,
                    (SELECT MAX(completed_at) FROM {p}workflow_status) AS completed
                """
            )
        )
    ).one()
    return (row.created, row.started, row.completed)


async def read_live_cursor(conn: AsyncConnection, p: str) -> tuple:
    rows = (
        await conn.execute(
            text(
                f"""
                SELECT status, COUNT(*) AS n, MAX(updated_at) AS updated
                FROM {p}workflow_status
                WHERE status IN {ACTIVE_STATUSES_SQL}
                GROUP BY status
                ORDER BY status
                """
            )
        )
    ).fetchall()
    last_step = (
        await conn.execute(text(f"SELECT MAX(completed_at_epoch_ms) FROM {p}operation_outputs"))
    ).scalar()
    return (*((r.status, r.n, r.updated) for r in rows), last_step)
