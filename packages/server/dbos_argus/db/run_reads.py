"""Reads that look at individual runs: the run list, a workflow's own page, and
what queues and schedules have been doing.

Like `common`, the SQL here is plain enough for both dialects and takes the table
prefix. Callers go through `ArgusDB.read`, which owns the connection.

`workflow_status` has no index on `name` or `queue_name` alone, so every read of
finished runs is bounded by `created_at` and by a row limit. Payloads are cut off
in SQL: a page of runs must not drag megabytes of arguments along to print the
first few words of them.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

from sqlalchemy import bindparam, text
from sqlalchemy.engine import Row
from sqlalchemy.ext.asyncio import AsyncConnection

from ..cron import due_time_in
from ..workflow_status import ACTIVE_STATUSES_SQL, ERROR_STATUSES_SQL, EXECUTING_STATUSES_SQL
from .rows import StepRow
from .run_stats import Run

# Longer payloads are left out of lists. Each has an endpoint that returns it whole.
_INPUT_LIMIT = 20_000
_ERROR_LIMIT = 200_000
# A strip a hundred steps wide can't show more than this many anyway.
_STEPS_PER_RUN = 500


@dataclass(frozen=True)
class RunRecord(Run):
    parent_workflow_id: str | None
    queue_partition_key: str | None
    priority: int | None
    user: str | None
    schedule_name: str | None
    deadline_ms: int | None
    forked_from: str | None


@dataclass(frozen=True)
class QueuedRecord:
    """One of the first runs of its kind waiting in a queue, with how many of that
    kind there are."""

    run: RunRecord
    total: int
    oldest_ms: int


@dataclass(frozen=True)
class PayloadRow:
    workflow_uuid: str
    serialization: str | None
    inputs: str | None
    output: str | None
    error: str | None


@dataclass(frozen=True)
class MessageRow:
    message_uuid: str
    workflow_uuid: str
    topic: str | None
    message: str | None
    serialization: str | None
    created_ms: int
    consumed: bool


@dataclass(frozen=True)
class StartRow:
    """The latest start of any run with this queue and version."""

    queue_name: str | None
    version: str | None
    application_name: str | None
    count: int
    last_ms: int


@dataclass(frozen=True)
class ScheduleHistoryRow:
    schedule_name: str
    runs: int
    failed: int
    last_failed_ms: int | None
    first_ms: int


_RUN_COLUMNS = """
    ws.workflow_uuid, ws.parent_workflow_id, ws.name, ws.status, ws.queue_name,
    ws.queue_partition_key, ws.priority, ws.application_version, ws.application_name,
    ws.authenticated_user, ws.schedule_name, ws.recovery_attempts, ws.created_at,
    ws.started_at_epoch_ms, ws.completed_at, ws.delay_until_epoch_ms,
    ws.workflow_deadline_epoch_ms, ws.forked_from
"""


def _to_run(r: Row) -> RunRecord:
    return RunRecord(
        workflow_uuid=r.workflow_uuid,
        name=r.name,
        status=r.status,
        queue_name=r.queue_name,
        application_version=r.application_version,
        application_name=r.application_name,
        recovery_attempts=r.recovery_attempts,
        created_ms=r.created_at,
        dispatched_ms=r.started_at_epoch_ms,
        completed_ms=r.completed_at,
        delay_until_ms=r.delay_until_epoch_ms,
        parent_workflow_id=r.parent_workflow_id,
        queue_partition_key=r.queue_partition_key,
        priority=r.priority,
        user=r.authenticated_user,
        schedule_name=r.schedule_name,
        deadline_ms=r.workflow_deadline_epoch_ms,
        forked_from=r.forked_from,
    )


async def _runs(
    conn: AsyncConnection, p: str, where: str, params: dict[str, object], limit: int
) -> list[RunRecord]:
    """Newest first."""
    rows = await conn.execute(
        text(
            f"""
            SELECT {_RUN_COLUMNS} FROM {p}workflow_status ws
            WHERE {where}
            ORDER BY ws.created_at DESC, ws.workflow_uuid
            LIMIT :limit
            """
        ),
        params | {"limit": limit},
    )
    return [_to_run(r) for r in rows]


# Which runs a list is about, beyond the time range. Each is an exact match.
@dataclass(frozen=True)
class RunScope:
    name: str | None = None
    queue_name: str | None = None
    version: str | None = None
    application_name: str | None = None

    @property
    def sql(self) -> str:
        columns = {
            "name": self.name,
            "queue_name": self.queue_name,
            "application_version": self.version,
            "application_name": self.application_name,
        }
        return "".join(f" AND ws.{c} = :scope_{c}" for c, v in columns.items() if v is not None)

    @property
    def params(self) -> dict[str, object]:
        values = {
            "scope_name": self.name,
            "scope_queue_name": self.queue_name,
            "scope_application_version": self.version,
            "scope_application_name": self.application_name,
        }
        return {k: v for k, v in values.items() if v is not None}


# A run whose parent is still going is the parent's business. One that outlived
# its parent stands on its own, or it would never be listed anywhere.
_NOT_INSIDE_ACTIVE_PARENT = f"""
    NOT EXISTS (
        SELECT 1 FROM {{p}}workflow_status parent
        WHERE parent.workflow_uuid = ws.parent_workflow_id
          AND parent.status IN {ACTIVE_STATUSES_SQL}
    )
"""


async def read_executing(
    conn: AsyncConnection, p: str, scope: RunScope, limit: int
) -> list[RunRecord]:
    """Runs a worker has started, longest-running first."""
    rows = await conn.execute(
        text(
            f"""
            SELECT {_RUN_COLUMNS} FROM {p}workflow_status ws
            WHERE ws.status IN {EXECUTING_STATUSES_SQL}
              AND {_NOT_INSIDE_ACTIVE_PARENT.format(p=p)} {scope.sql}
            ORDER BY COALESCE(ws.started_at_epoch_ms, ws.created_at), ws.workflow_uuid
            LIMIT :limit
            """
        ),
        scope.params | {"limit": limit},
    )
    return [_to_run(r) for r in rows]


# Queued runs of one kind stand or fall together: same queue and partition, same
# workflow, same version.
_QUEUED_KIND = """
    ws.status, ws.queue_name, ws.queue_partition_key, ws.name,
    ws.application_name, ws.application_version
"""


async def read_queued(
    conn: AsyncConnection, p: str, scope: RunScope, per_group: int, top_level: bool = True
) -> list[QueuedRecord]:
    """Runs waiting in a queue or for their start time, in the order DBOS takes
    them: at most `per_group` of each kind."""
    inside = f"AND {_NOT_INSIDE_ACTIVE_PARENT.format(p=p)}" if top_level else ""
    rows = await conn.execute(
        text(
            f"""
            SELECT * FROM (
                SELECT {_RUN_COLUMNS},
                    ROW_NUMBER() OVER (
                        PARTITION BY {_QUEUED_KIND}
                        ORDER BY ws.priority, ws.created_at, ws.workflow_uuid
                    ) AS place,
                    COUNT(*) OVER (PARTITION BY {_QUEUED_KIND}) AS total,
                    MIN(ws.created_at) OVER (PARTITION BY {_QUEUED_KIND}) AS oldest
                FROM {p}workflow_status ws
                WHERE ws.status IN ('ENQUEUED', 'DELAYED') {inside} {scope.sql}
            ) waiting
            WHERE place <= :per_group
            ORDER BY status, queue_name, priority, created_at, workflow_uuid
            """
        ),
        scope.params | {"per_group": per_group},
    )
    return [QueuedRecord(_to_run(r), int(r.total), int(r.oldest)) for r in rows]


async def read_failed(
    conn: AsyncConnection, p: str, scope: RunScope, since_ms: int, limit: int
) -> list[RunRecord]:
    return await _runs(
        conn,
        p,
        f"ws.status IN {ERROR_STATUSES_SQL} AND ws.created_at >= :since_ms"
        f" AND ws.parent_workflow_id IS NULL {scope.sql}",
        scope.params | {"since_ms": since_ms},
        limit,
    )


async def read_finished(
    conn: AsyncConnection, p: str, scope: RunScope, since_ms: int, scheduled: bool, limit: int
) -> list[RunRecord]:
    kind = "ws.schedule_name IS NOT NULL" if scheduled else "ws.schedule_name IS NULL"
    return await _runs(
        conn,
        p,
        f"ws.status IN ('SUCCESS', 'CANCELLED') AND ws.created_at >= :since_ms"
        f" AND ws.parent_workflow_id IS NULL AND {kind} {scope.sql}",
        scope.params | {"since_ms": since_ms},
        limit,
    )


async def read_top_level_counts(
    conn: AsyncConnection, p: str, scope: RunScope, since_ms: int
) -> dict[str, int]:
    """Finished runs in the range by status, and everything unfinished."""
    finished = await conn.execute(
        text(
            f"""
            SELECT ws.status, COUNT(*) AS n FROM {p}workflow_status ws
            WHERE ws.created_at >= :since_ms AND ws.parent_workflow_id IS NULL
              AND ws.status NOT IN {ACTIVE_STATUSES_SQL} {scope.sql}
            GROUP BY ws.status
            """
        ),
        scope.params | {"since_ms": since_ms},
    )
    counts = {r.status: int(r.n) for r in finished}
    active = await conn.execute(
        text(
            f"""
            SELECT ws.status, COUNT(*) AS n FROM {p}workflow_status ws
            WHERE ws.status IN {ACTIVE_STATUSES_SQL}
              AND {_NOT_INSIDE_ACTIVE_PARENT.format(p=p)} {scope.sql}
            GROUP BY ws.status
            """
        ),
        scope.params,
    )
    return counts | {r.status: int(r.n) for r in active}


async def read_searchable(
    conn: AsyncConnection, p: str, scope: RunScope, since_ms: int, limit: int
) -> list[RunRecord]:
    """Every run a search looks through: the ones in the range, and unfinished
    ones of any age."""
    return await _runs(
        conn,
        p,
        f"ws.parent_workflow_id IS NULL"
        f" AND (ws.created_at >= :since_ms OR ws.status IN {ACTIVE_STATUSES_SQL}) {scope.sql}",
        scope.params | {"since_ms": since_ms},
        limit,
    )


async def read_runs_by_id(
    conn: AsyncConnection, p: str, workflow_ids: Sequence[str]
) -> list[RunRecord]:
    if not workflow_ids:
        return []
    rows = await conn.execute(
        text(
            f"SELECT {_RUN_COLUMNS} FROM {p}workflow_status ws WHERE ws.workflow_uuid IN :ids"
        ).bindparams(bindparam("ids", expanding=True)),
        {"ids": list(workflow_ids)},
    )
    return [_to_run(r) for r in rows]


async def read_runs_of(
    conn: AsyncConnection, p: str, name: str, since_ms: int, limit: int
) -> list[RunRecord]:
    """Runs of one workflow, children included, plus unfinished ones of any age."""
    return await _runs(
        conn,
        p,
        f"ws.name = :name AND (ws.created_at >= :since_ms OR ws.status IN {ACTIVE_STATUSES_SQL})",
        {"name": name, "since_ms": since_ms},
        limit,
    )


async def read_steps(
    conn: AsyncConnection, p: str, workflow_ids: Sequence[str]
) -> dict[str, list[StepRow]]:
    """The steps of each run by function id. Of a run with a great many, the first
    `_STEPS_PER_RUN` and the last two, which tell what it is doing now. Without those
    a fork took over (see `phases.is_copied`)."""
    out: dict[str, list[StepRow]] = {i: [] for i in workflow_ids}
    if not workflow_ids:
        return out
    rows = await conn.execute(
        text(
            f"""
            SELECT
                o.workflow_uuid, o.function_id, o.function_name, o.child_workflow_id,
                o.started_at_epoch_ms, o.completed_at_epoch_ms,
                o.output IS NOT NULL AS has_output,
                o.error IS NOT NULL AS has_error,
                CASE WHEN o.function_name = 'DBOS.sleep' THEN o.output END AS sleep_output_raw
            FROM {p}operation_outputs o
            JOIN {p}workflow_status ws ON ws.workflow_uuid = o.workflow_uuid
            WHERE o.workflow_uuid IN :ids
              AND (
                  ws.forked_from IS NULL
                  OR o.completed_at_epoch_ms IS NULL
                  OR o.completed_at_epoch_ms > ws.created_at
              )
              AND (
                  o.function_id <= {_STEPS_PER_RUN}
                  OR o.function_id >= (
                      SELECT MAX(m.function_id) - 1 FROM {p}operation_outputs m
                      WHERE m.workflow_uuid = o.workflow_uuid
                  )
              )
            ORDER BY o.workflow_uuid, o.function_id
            """
        ).bindparams(bindparam("ids", expanding=True)),
        {"ids": list(workflow_ids)},
    )
    for r in rows:
        out[r.workflow_uuid].append(
            StepRow(
                workflow_uuid=r.workflow_uuid,
                function_id=r.function_id,
                function_name=r.function_name,
                has_output=bool(r.has_output),
                has_error=bool(r.has_error),
                child_workflow_id=r.child_workflow_id,
                started_at_epoch_ms=r.started_at_epoch_ms,
                completed_at_epoch_ms=r.completed_at_epoch_ms,
                event_key=None,
                sleep_output_raw=r.sleep_output_raw,
            )
        )
    return out


async def read_start_times(
    conn: AsyncConnection, p: str, workflow_ids: Sequence[str]
) -> dict[str, int | None]:
    if not workflow_ids:
        return {}
    rows = await conn.execute(
        text(
            f"""
            SELECT workflow_uuid, started_at_epoch_ms FROM {p}workflow_status
            WHERE workflow_uuid IN :ids
            """
        ).bindparams(bindparam("ids", expanding=True)),
        {"ids": list(workflow_ids)},
    )
    return {r.workflow_uuid: r.started_at_epoch_ms for r in rows}


async def read_payloads(
    conn: AsyncConnection, p: str, workflow_ids: Sequence[str]
) -> dict[str, PayloadRow]:
    if not workflow_ids:
        return {}
    rows = await conn.execute(
        text(
            f"""
            SELECT
                workflow_uuid, serialization,
                CASE WHEN LENGTH(inputs) <= {_INPUT_LIMIT} THEN inputs END AS inputs,
                CASE WHEN LENGTH(output) <= {_INPUT_LIMIT} THEN output END AS output,
                CASE WHEN LENGTH(error) <= {_ERROR_LIMIT} THEN error END AS error
            FROM (
                SELECT
                    ws.workflow_uuid, ws.serialization,
                    COALESCE(wi.inputs, ws.inputs) AS inputs,
                    COALESCE(wo.output, ws.output) AS output,
                    COALESCE(wo.error, ws.error) AS error
                FROM {p}workflow_status ws
                LEFT JOIN {p}workflow_input wi ON wi.workflow_uuid = ws.workflow_uuid
                LEFT JOIN {p}workflow_output wo ON wo.workflow_uuid = ws.workflow_uuid
                WHERE ws.workflow_uuid IN :ids
            ) payloads
            """
        ).bindparams(bindparam("ids", expanding=True)),
        {"ids": list(workflow_ids)},
    )
    return {
        r.workflow_uuid: PayloadRow(r.workflow_uuid, r.serialization, r.inputs, r.output, r.error)
        for r in rows
    }


async def read_step_errors(
    conn: AsyncConnection, p: str, workflow_ids: Sequence[str]
) -> dict[tuple[str, int], tuple[str, str | None]]:
    """(workflow id, function id) -> (error, serialization)."""
    if not workflow_ids:
        return {}
    rows = await conn.execute(
        text(
            f"""
            SELECT workflow_uuid, function_id, error, serialization
            FROM {p}operation_outputs
            WHERE workflow_uuid IN :ids AND error IS NOT NULL
              AND LENGTH(error) <= {_ERROR_LIMIT}
            """
        ).bindparams(bindparam("ids", expanding=True)),
        {"ids": list(workflow_ids)},
    )
    return {(r.workflow_uuid, r.function_id): (r.error, r.serialization) for r in rows}


def _to_message(r: Row) -> MessageRow:
    return MessageRow(
        message_uuid=r.message_uuid,
        workflow_uuid=r.destination_uuid,
        topic=r.topic,
        message=r.message,
        serialization=r.serialization,
        created_ms=r.created_at_epoch_ms,
        consumed=bool(r.consumed),
    )


_MESSAGE_COLUMNS = f"""
    n.message_uuid, n.destination_uuid, n.topic, n.serialization, n.created_at_epoch_ms,
    n.consumed, CASE WHEN LENGTH(n.message) <= {_INPUT_LIMIT} THEN n.message END AS message
"""


async def read_messages_to(
    conn: AsyncConnection, p: str, workflow_ids: Sequence[str]
) -> list[MessageRow]:
    """Messages sent to these runs, oldest first."""
    if not workflow_ids:
        return []
    rows = await conn.execute(
        text(
            f"""
            SELECT {_MESSAGE_COLUMNS} FROM {p}notifications n
            WHERE n.destination_uuid IN :ids
            ORDER BY n.created_at_epoch_ms, n.message_uuid
            """
        ).bindparams(bindparam("ids", expanding=True)),
        {"ids": list(workflow_ids)},
    )
    return [_to_message(r) for r in rows]


async def read_unread_messages(
    conn: AsyncConnection, p: str, since_ms: int, limit: int
) -> list[MessageRow]:
    """Newest first. A run's DBOS internals talk to each other through the same
    table, so only messages to runs that exist are counted."""
    rows = await conn.execute(
        text(
            f"""
            SELECT {_MESSAGE_COLUMNS} FROM {p}notifications n
            JOIN {p}workflow_status ws ON ws.workflow_uuid = n.destination_uuid
            WHERE NOT n.consumed
              AND (n.created_at_epoch_ms >= :since_ms OR ws.status IN {ACTIVE_STATUSES_SQL})
            ORDER BY n.created_at_epoch_ms DESC, n.message_uuid
            LIMIT :limit
            """
        ),
        {"since_ms": since_ms, "limit": limit},
    )
    return [_to_message(r) for r in rows]


async def read_recent_successes(
    conn: AsyncConnection, p: str, since_ms: int, per_name: int
) -> list[RunRecord]:
    """The latest successful runs of each workflow, to tell what is usual."""
    rows = await conn.execute(
        text(
            f"""
            SELECT * FROM (
                SELECT {_RUN_COLUMNS},
                    ROW_NUMBER() OVER (
                        PARTITION BY ws.name ORDER BY ws.created_at DESC
                    ) AS place
                FROM {p}workflow_status ws
                WHERE ws.created_at >= :since_ms AND ws.status = 'SUCCESS'
            ) recent
            WHERE place <= :per_name
            """
        ),
        {"since_ms": since_ms, "per_name": per_name},
    )
    return [_to_run(r) for r in rows]


async def read_last_starts(conn: AsyncConnection, p: str, since_ms: int) -> list[StartRow]:
    rows = await conn.execute(
        text(
            f"""
            SELECT
                queue_name, application_version, application_name,
                COUNT(*) AS n, MAX(started_at_epoch_ms) AS last_ms
            FROM {p}workflow_status
            WHERE started_at_epoch_ms >= :since_ms
            GROUP BY queue_name, application_version, application_name
            """
        ),
        {"since_ms": since_ms},
    )
    return [
        StartRow(r.queue_name, r.application_version, r.application_name, int(r.n), r.last_ms)
        for r in rows
    ]


async def read_queue_runs(
    conn: AsyncConnection, p: str, since_ms: int, limit: int
) -> list[RunRecord]:
    """Runs queued in the range, newest first."""
    return await _runs(
        conn,
        p,
        "ws.queue_name IS NOT NULL AND ws.created_at >= :since_ms",
        {"since_ms": since_ms},
        limit,
    )


async def read_queue_holders(conn: AsyncConnection, p: str, per_queue: int) -> list[RunRecord]:
    """Runs taking up slots now, longest first."""
    rows = await conn.execute(
        text(
            f"""
            SELECT * FROM (
                SELECT {_RUN_COLUMNS},
                    ROW_NUMBER() OVER (
                        PARTITION BY ws.queue_name
                        ORDER BY ws.started_at_epoch_ms, ws.workflow_uuid
                    ) AS place
                FROM {p}workflow_status ws
                WHERE ws.status = 'PENDING' AND ws.queue_name IS NOT NULL
            ) holding
            WHERE place <= :per_queue
            ORDER BY queue_name, place
            """
        ),
        {"per_queue": per_queue},
    )
    return [_to_run(r) for r in rows]


async def read_known_queues(conn: AsyncConnection, p: str, since_ms: int) -> dict[str, int]:
    """Queue name -> when it was last used, for every queue used in the range."""
    rows = await conn.execute(
        text(
            f"""
            SELECT queue_name, MAX(created_at) AS last_ms FROM {p}workflow_status
            WHERE queue_name IS NOT NULL AND created_at >= :since_ms
            GROUP BY queue_name
            """
        ),
        {"since_ms": since_ms},
    )
    return {r.queue_name: r.last_ms for r in rows}


@dataclass(frozen=True)
class ScheduledRunRow:
    workflow_uuid: str
    schedule_name: str
    # None when somebody triggered it.
    due_ms: int | None
    status: str
    created_ms: int
    duration_ms: int | None


async def read_schedule_runs(
    conn: AsyncConnection, p: str, oldest_ms: int, since_ms: int, last: int, limit: int
) -> list[ScheduledRunRow]:
    """For each schedule its runs since `since_ms`, up to the newest `limit`, and in any
    case its `last` ones. None from before `oldest_ms`. Newest first."""
    rows = await conn.execute(
        text(
            f"""
            SELECT * FROM (
                SELECT ws.workflow_uuid, ws.schedule_name, ws.status, ws.created_at,
                    ws.started_at_epoch_ms, ws.completed_at,
                    ROW_NUMBER() OVER (
                        PARTITION BY ws.schedule_name
                        ORDER BY ws.created_at DESC, ws.workflow_uuid
                    ) AS place
                FROM {p}workflow_status ws
                WHERE ws.schedule_name IS NOT NULL AND ws.created_at >= :oldest_ms
            ) scheduled
            WHERE place <= :last OR (created_at >= :since_ms AND place <= :limit)
            ORDER BY schedule_name, place
            """
        ),
        {"oldest_ms": oldest_ms, "since_ms": since_ms, "last": last, "limit": limit},
    )
    return [
        ScheduledRunRow(
            workflow_uuid=r.workflow_uuid,
            schedule_name=r.schedule_name,
            due_ms=due_time_in(r.workflow_uuid, r.schedule_name),
            status=r.status,
            created_ms=r.created_at,
            duration_ms=max(0, r.completed_at - (r.started_at_epoch_ms or r.created_at))
            if r.completed_at is not None
            else None,
        )
        for r in rows
    ]


async def read_schedule_history(
    conn: AsyncConnection, p: str, since_ms: int
) -> dict[str, ScheduleHistoryRow]:
    rows = await conn.execute(
        text(
            f"""
            SELECT
                schedule_name,
                COUNT(*) AS runs,
                SUM(CASE WHEN status IN {ERROR_STATUSES_SQL} THEN 1 ELSE 0 END) AS failed,
                MAX(CASE WHEN status IN {ERROR_STATUSES_SQL} THEN created_at END)
                    AS last_failed_ms,
                MIN(created_at) AS first_ms
            FROM {p}workflow_status
            WHERE schedule_name IS NOT NULL AND created_at >= :since_ms
            GROUP BY schedule_name
            """
        ),
        {"since_ms": since_ms},
    )
    return {
        r.schedule_name: ScheduleHistoryRow(
            r.schedule_name, int(r.runs), int(r.failed), r.last_failed_ms, r.first_ms
        )
        for r in rows
    }


@dataclass(frozen=True)
class SourceRow:
    """Where a queue's runs came from: a schedule, a parent workflow, or neither,
    which means the application enqueued them itself."""

    queue_name: str
    schedule_name: str | None
    parent_name: str | None
    count: int


async def read_queue_sources(conn: AsyncConnection, p: str, since_ms: int) -> list[SourceRow]:
    rows = await conn.execute(
        text(
            f"""
            SELECT ws.queue_name, ws.schedule_name, parent.name AS parent_name, COUNT(*) AS n
            FROM {p}workflow_status ws
            LEFT JOIN {p}workflow_status parent ON parent.workflow_uuid = ws.parent_workflow_id
            WHERE ws.queue_name IS NOT NULL AND ws.created_at >= :since_ms
            GROUP BY ws.queue_name, ws.schedule_name, parent.name
            ORDER BY COUNT(*) DESC, ws.schedule_name, parent.name
            """
        ),
        {"since_ms": since_ms},
    )
    return [SourceRow(r.queue_name, r.schedule_name, r.parent_name, int(r.n)) for r in rows]


@dataclass(frozen=True)
class RerunRow:
    workflow_uuid: str
    status: str


async def read_reruns(
    conn: AsyncConnection, p: str, workflow_ids: Sequence[str]
) -> dict[str, RerunRow]:
    """Run id -> its latest fork."""
    if not workflow_ids:
        return {}
    rows = await conn.execute(
        text(
            f"""
            SELECT workflow_uuid, forked_from, status FROM {p}workflow_status
            WHERE forked_from IN :ids
            ORDER BY created_at, workflow_uuid
            """
        ).bindparams(bindparam("ids", expanding=True)),
        {"ids": list(workflow_ids)},
    )
    return {r.forked_from: RerunRow(r.workflow_uuid, r.status) for r in rows}


@dataclass(frozen=True)
class QueueCountRow:
    queue_name: str | None
    partition: str | None
    status: str
    count: int


async def read_queue_counts(conn: AsyncConnection, p: str) -> list[QueueCountRow]:
    """Every unfinished run, counted by queue, partition and status."""
    rows = await conn.execute(
        text(
            f"""
            SELECT queue_name, queue_partition_key, status, COUNT(*) AS n
            FROM {p}workflow_status
            WHERE status IN {ACTIVE_STATUSES_SQL}
            GROUP BY queue_name, queue_partition_key, status
            """
        )
    )
    return [QueueCountRow(r.queue_name, r.queue_partition_key, r.status, int(r.n)) for r in rows]


async def read_active_children(
    conn: AsyncConnection, p: str, workflow_ids: Sequence[str]
) -> dict[str, int]:
    if not workflow_ids:
        return {}
    rows = await conn.execute(
        text(
            f"""
            SELECT parent_workflow_id, COUNT(*) AS n FROM {p}workflow_status
            WHERE parent_workflow_id IN :ids AND status IN {ACTIVE_STATUSES_SQL}
            GROUP BY parent_workflow_id
            """
        ).bindparams(bindparam("ids", expanding=True)),
        {"ids": list(workflow_ids)},
    )
    return {r.parent_workflow_id: int(r.n) for r in rows}
