"""Postgres `ArgusDB` adapter.

Owns the asyncpg engine and every Postgres-flavored SQL string the endpoints
need. The SQL is transcribed verbatim from the pre-adapter `main.py`; the only
difference is that results are mapped into `rows.py` dataclasses rather than
fed directly into Pydantic models.

Missing-schema handling: if the `dbos.*` tables don't exist yet (no DBOS app
has connected), reads return empty/sentinel values instead of raising. That
matches the original behavior — the console renders an empty state.

The schema is `dbos` by default and configurable through
`Settings.dbos_system_schema`; comments below say `dbos.*` for brevity.
"""

from __future__ import annotations

import math
from collections.abc import Awaitable, Callable, Sequence
from typing import Literal

from sqlalchemy import Row, text
from sqlalchemy.exc import ProgrammingError, SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncConnection, create_async_engine

from ..schema_dump import SchemaDump, dump_live_schema
from ..settings import Settings
from ..workflow_status import (
    ACTIVE_STATUSES_SQL,
    ERROR_STATUSES_SQL,
    EXECUTING_STATUSES_SQL,
)
from . import common
from .base import ArgusDB
from .rows import (
    AncestorRow,
    EventRow,
    InputRow,
    NameStatsRow,
    NotificationFilters,
    NotificationRow,
    NotificationsRows,
    OverviewQuery,
    OverviewRows,
    QueueRow,
    ResultRow,
    RunBucketRow,
    RunCellRow,
    RunPointRow,
    RunStatsRow,
    ScheduleRow,
    StatsRow,
    StepRow,
    StreamValueRow,
    ThroughputRow,
    VersionStatsRow,
    WorkflowDetailRows,
    WorkflowFamilyRow,
    WorkflowFilters,
    WorkflowListRow,
    normalize_json_value,
)
from .run_stats import CELL_MAX_MS, CELL_MIN_MS, CELL_ROWS, bucket_starts, sample_every

# The `_*_SQL` constants below are templates: `{schema}` stands for the quoted
# DBOS system schema and is filled in once, when `PostgresArgusDB` is
# constructed. Queries stay schema-qualified (rather than leaning on
# `search_path`) because that is what DBOS itself does, and `search_path` is
# unreliable behind connection poolers.

# Bucket → date_trunc unit (interpolated into SQL — closed set).
_BUCKET_UNIT: dict[str, str] = {"hour": "hour", "day": "day"}


def _build_workflow_sql(
    schema: str, grouped: bool, filters: WorkflowFilters
) -> tuple[str, dict[str, object]]:
    """Render the list-workflows SQL + bound params for the given filters.

    `schema` is the already-quoted DBOS system schema (see `PostgresArgusDB`).

    In grouped mode, filters apply to the `roots` CTE only — matching roots
    come along with their entire descendant tree. Each row's sort_path is the
    accumulated started_ms from root down to itself — Postgres array ordering
    then yields a DFS traversal with children sitting directly under their
    parent.

    In flat mode, filters apply to all workflows; no recursion, ordered by
    started_at DESC.
    """
    params: dict[str, object] = {"limit": filters.limit}
    # Conditions that scope what counts as a "root" in grouped mode (and match
    # rows directly in flat mode). `q` is handled separately because in grouped
    # mode we want it to match anywhere in the tree, not just at the root.
    root_conditions: list[str] = []

    if filters.started_after_ms is not None:
        root_conditions.append("COALESCE(started_at_epoch_ms, created_at) >= :started_after_ms")
        params["started_after_ms"] = filters.started_after_ms
    if filters.started_before_ms is not None:
        root_conditions.append("COALESCE(started_at_epoch_ms, created_at) <= :started_before_ms")
        params["started_before_ms"] = filters.started_before_ms
    if filters.statuses:
        root_conditions.append("status = ANY(:statuses)")
        params["statuses"] = filters.statuses
    else:
        # ENQUEUED runs are surfaced in the workflow-list page's pinned strip,
        # so the main list defaults to hiding them. An explicit `status` filter
        # opts back in (the strip uses ?status=ENQUEUED).
        root_conditions.append("status <> 'ENQUEUED'")
    if filters.queue_name:
        root_conditions.append("queue_name = :queue_name")
        params["queue_name"] = filters.queue_name
    if filters.name:
        root_conditions.append("name = :name")
        params["name"] = filters.name
    if filters.version:
        root_conditions.append("application_version = :version")
        params["version"] = filters.version
    # Scheduled workflow runs use the deterministic id `sched-<schedule_name>-<isoformat>`
    # (or `sched-<func_name>-<isoformat>` from the deprecated decorator path). DBOS does
    # not record an explicit "is scheduled" flag on workflow_status, so filtering by id
    # prefix is the canonical detection — see dbos/_scheduler.py:171.
    if filters.hide_scheduled:
        root_conditions.append("workflow_uuid NOT LIKE 'sched-%'")

    has_q = bool(filters.q)
    if has_q:
        params["q_pat"] = f"%{filters.q}%"

    where_extra = (" AND " + " AND ".join(root_conditions)) if root_conditions else ""

    # Operation counts come from a single GROUP BY scoped to the workflow_uuids
    # we're returning — much cheaper than N+1 correlated subqueries on large
    # operation_outputs tables.
    if grouped:
        # In grouped mode `q` matches at any depth: find any workflow whose
        # uuid/name matches, walk up parent_workflow_id to find its root, then
        # include that root's full subtree below. Without this, searching for
        # a child name (e.g. "dispatch") would miss roots whose own name
        # doesn't contain the term.
        if has_q:
            match_ctes = f"""
                upward AS (
                    SELECT workflow_uuid, parent_workflow_id
                    FROM {schema}.workflow_status
                    WHERE workflow_uuid ILIKE :q_pat OR name ILIKE :q_pat
                    UNION
                    SELECT ws.workflow_uuid, ws.parent_workflow_id
                    FROM {schema}.workflow_status ws
                    JOIN upward u ON u.parent_workflow_id = ws.workflow_uuid
                ),
                matched_roots AS (
                    SELECT DISTINCT workflow_uuid
                    FROM upward
                    WHERE parent_workflow_id IS NULL
                ),
            """
            match_filter = " AND workflow_uuid IN (SELECT workflow_uuid FROM matched_roots)"
        else:
            match_ctes = ""
            match_filter = ""
        sql = f"""
            WITH RECURSIVE
                {match_ctes}roots AS (
                    SELECT workflow_uuid, updated_at
                    FROM {schema}.workflow_status
                    WHERE parent_workflow_id IS NULL{where_extra}{match_filter}
                    ORDER BY updated_at DESC
                    LIMIT :limit
                ),
                tree AS (
                    SELECT
                        ws.workflow_uuid,
                        ws.parent_workflow_id,
                        ws.name,
                        ws.status,
                        ws.queue_name,
                        ws.executor_id,
                        ws.priority,
                        ws.application_version,
                        ws.created_at AS created_ms,
                        COALESCE(ws.started_at_epoch_ms, ws.created_at) AS started_ms,
                        ws.updated_at AS updated_ms,
                        ws.completed_at AS completed_ms,
                        0 AS depth,
                        r.updated_at AS root_updated_at,
                        ARRAY[COALESCE(ws.started_at_epoch_ms, ws.created_at)] AS sort_path
                    FROM {schema}.workflow_status ws
                    JOIN roots r ON ws.workflow_uuid = r.workflow_uuid

                    UNION ALL

                    SELECT
                        c.workflow_uuid,
                        c.parent_workflow_id,
                        c.name,
                        c.status,
                        c.queue_name,
                        c.executor_id,
                        c.priority,
                        c.application_version,
                        c.created_at,
                        COALESCE(c.started_at_epoch_ms, c.created_at),
                        c.updated_at,
                        c.completed_at,
                        t.depth + 1,
                        t.root_updated_at,
                        t.sort_path || COALESCE(c.started_at_epoch_ms, c.created_at)
                    FROM {schema}.workflow_status c
                    JOIN tree t ON c.parent_workflow_id = t.workflow_uuid
                ),
                op_counts AS (
                    SELECT workflow_uuid, COUNT(*)::bigint AS op_count
                    FROM {schema}.operation_outputs
                    WHERE workflow_uuid IN (SELECT workflow_uuid FROM tree)
                    GROUP BY workflow_uuid
                )
            SELECT
                t.workflow_uuid, t.parent_workflow_id, t.name, t.status,
                t.queue_name, t.executor_id, t.priority, t.application_version,
                t.created_ms, t.started_ms, t.updated_ms, t.completed_ms, t.depth,
                COALESCE(oc.op_count, 0)::bigint AS op_count
            FROM tree t
            LEFT JOIN op_counts oc ON oc.workflow_uuid = t.workflow_uuid
            ORDER BY t.root_updated_at DESC, t.sort_path ASC
        """
    else:
        # Flat mode: each row is independent, so `q` filters rows directly
        # alongside the other conditions.
        flat_conditions = list(root_conditions)
        if has_q:
            flat_conditions.append("(workflow_uuid ILIKE :q_pat OR name ILIKE :q_pat)")
        flat_where_extra = (" AND " + " AND ".join(flat_conditions)) if flat_conditions else ""
        flat_where = f"WHERE 1=1{flat_where_extra}" if flat_where_extra else ""
        sql = f"""
            WITH chosen AS (
                SELECT
                    workflow_uuid, parent_workflow_id, name, status, queue_name, executor_id,
                    priority, application_version,
                    created_at AS created_ms,
                    COALESCE(started_at_epoch_ms, created_at) AS started_ms,
                    updated_at AS updated_ms,
                    completed_at AS completed_ms
                FROM {schema}.workflow_status
                {flat_where}
                ORDER BY COALESCE(started_at_epoch_ms, created_at) DESC
                LIMIT :limit
            ),
            op_counts AS (
                SELECT workflow_uuid, COUNT(*)::bigint AS op_count
                FROM {schema}.operation_outputs
                WHERE workflow_uuid IN (SELECT workflow_uuid FROM chosen)
                GROUP BY workflow_uuid
            )
            SELECT
                c.workflow_uuid, c.parent_workflow_id, c.name, c.status,
                c.queue_name, c.executor_id, c.priority, c.application_version,
                c.created_ms, c.started_ms, c.updated_ms, c.completed_ms,
                0 AS depth,
                COALESCE(oc.op_count, 0)::bigint AS op_count
            FROM chosen c
            LEFT JOIN op_counts oc ON oc.workflow_uuid = c.workflow_uuid
            ORDER BY c.started_ms DESC
        """
    return sql, params


_FAMILY_SQL = """
    WITH RECURSIVE
        up AS (
            SELECT workflow_uuid, parent_workflow_id, 0 AS lvl
            FROM {schema}.workflow_status
            WHERE workflow_uuid = :workflow_id

            UNION ALL

            SELECT ws.workflow_uuid, ws.parent_workflow_id, u.lvl + 1
            FROM {schema}.workflow_status ws
            JOIN up u ON ws.workflow_uuid = u.parent_workflow_id
        ),
        root AS (
            SELECT workflow_uuid
            FROM up
            ORDER BY lvl DESC
            LIMIT 1
        ),
        tree AS (
            SELECT
                ws.workflow_uuid,
                ws.parent_workflow_id,
                ws.name,
                ws.status,
                ws.queue_name,
                ws.executor_id,
                ws.schedule_name,
                ws.attributes,
                ws.recovery_attempts,
                ws.workflow_timeout_ms,
                ws.workflow_deadline_epoch_ms AS deadline_ms,
                ws.delay_until_epoch_ms AS delay_until_ms,
                ws.application_version,
                ws.priority,
                ws.deduplication_id,
                ws.queue_partition_key,
                ws.forked_from,
                ws.authenticated_user,
                ws.assumed_role,
                ws.class_name,
                ws.config_name,
                COALESCE(wi.inputs, ws.inputs) IS NOT NULL AS has_input,
                COALESCE(wo.output, ws.output) IS NOT NULL AS has_output,
                COALESCE(wo.error, ws.error) IS NOT NULL AS has_error,
                ws.created_at AS created_ms,
                ws.started_at_epoch_ms AS dispatched_ms,
                COALESCE(ws.started_at_epoch_ms, ws.created_at) AS started_ms,
                ws.updated_at AS updated_ms,
                ws.completed_at AS completed_ms,
                0 AS depth,
                ARRAY[COALESCE(ws.started_at_epoch_ms, ws.created_at)] AS sort_path
            FROM {schema}.workflow_status ws
            JOIN root r ON ws.workflow_uuid = r.workflow_uuid
            LEFT JOIN {schema}.workflow_input wi ON wi.workflow_uuid = ws.workflow_uuid
            LEFT JOIN {schema}.workflow_output wo ON wo.workflow_uuid = ws.workflow_uuid

            UNION ALL

            SELECT
                c.workflow_uuid,
                c.parent_workflow_id,
                c.name,
                c.status,
                c.queue_name,
                c.executor_id,
                c.schedule_name,
                c.attributes,
                c.recovery_attempts,
                c.workflow_timeout_ms,
                c.workflow_deadline_epoch_ms,
                c.delay_until_epoch_ms,
                c.application_version,
                c.priority,
                c.deduplication_id,
                c.queue_partition_key,
                c.forked_from,
                c.authenticated_user,
                c.assumed_role,
                c.class_name,
                c.config_name,
                COALESCE(ci.inputs, c.inputs) IS NOT NULL,
                COALESCE(co.output, c.output) IS NOT NULL,
                COALESCE(co.error, c.error) IS NOT NULL,
                c.created_at,
                c.started_at_epoch_ms,
                COALESCE(c.started_at_epoch_ms, c.created_at),
                c.updated_at,
                c.completed_at,
                t.depth + 1,
                t.sort_path || COALESCE(c.started_at_epoch_ms, c.created_at)
            FROM {schema}.workflow_status c
            JOIN tree t ON c.parent_workflow_id = t.workflow_uuid
            LEFT JOIN {schema}.workflow_input ci ON ci.workflow_uuid = c.workflow_uuid
            LEFT JOIN {schema}.workflow_output co ON co.workflow_uuid = c.workflow_uuid
        )
    SELECT
        workflow_uuid, parent_workflow_id, name, status, queue_name, executor_id,
        schedule_name, attributes, recovery_attempts, workflow_timeout_ms,
        deadline_ms, delay_until_ms, application_version, priority, deduplication_id,
        queue_partition_key, forked_from, authenticated_user, assumed_role, class_name,
        config_name, has_input, has_output, has_error, created_ms, dispatched_ms,
        started_ms, updated_ms, completed_ms, depth
    FROM tree
    ORDER BY sort_path ASC
"""


# Sleep rows store the raw wakeup-time string in `output`. We carry it through
# under a dedicated alias so main.py can compute sleep_requested_ms in Python
# without shipping every step's payload to the client.
_STEPS_SQL = """
    SELECT
        o.workflow_uuid,
        o.function_id,
        o.function_name,
        o.output IS NOT NULL AS has_output,
        o.error IS NOT NULL AS has_error,
        o.child_workflow_id,
        o.started_at_epoch_ms,
        o.completed_at_epoch_ms,
        seh.key AS event_key,
        CASE WHEN o.function_name = 'DBOS.sleep' THEN o.output END AS sleep_output_raw
    FROM {schema}.operation_outputs o
    LEFT JOIN {schema}.workflow_events_history seh
        ON o.function_name = 'DBOS.setEvent'
        AND seh.workflow_uuid = o.workflow_uuid
        AND seh.function_id = o.function_id
    WHERE o.workflow_uuid = ANY(:workflow_ids)
    ORDER BY o.workflow_uuid, o.function_id ASC
"""


# Joins each `dbos.workflow_events` row (current value per key) to every
# corresponding `dbos.workflow_events_history` row (one per setEvent call) and
# to `dbos.operation_outputs` for the call's completed_at. One row per
# historical set; the current value repeats per row and is collapsed in
# Python below.
_EVENTS_SQL = """
    SELECT
        we.workflow_uuid,
        we.key,
        we.value AS current_value,
        we.serialization AS current_serialization,
        weh.function_id,
        weh.value AS history_value,
        weh.serialization AS history_serialization,
        o.completed_at_epoch_ms
    FROM {schema}.workflow_events we
    LEFT JOIN {schema}.workflow_events_history weh
        ON weh.workflow_uuid = we.workflow_uuid AND weh.key = we.key
    LEFT JOIN {schema}.operation_outputs o
        ON o.workflow_uuid = weh.workflow_uuid
            AND o.function_id = weh.function_id
    WHERE we.workflow_uuid = ANY(:workflow_ids)
    ORDER BY we.workflow_uuid, we.key, weh.function_id ASC
"""


_WORKFLOW_RESULT_SQL = """
    SELECT
        COALESCE(wo.output, ws.output) AS output,
        COALESCE(wo.error, ws.error) AS error,
        ws.serialization
    FROM {schema}.workflow_status ws
    LEFT JOIN {schema}.workflow_output wo ON wo.workflow_uuid = ws.workflow_uuid
    WHERE ws.workflow_uuid = :workflow_id
"""


_STEP_RESULT_SQL = """
    SELECT output, error, serialization
    FROM {schema}.operation_outputs
    WHERE workflow_uuid = :workflow_id AND function_id = :function_id
"""


_STATS_SQL = f"""
    SELECT
        (SELECT COUNT(*) FROM {{schema}}.workflow_status) AS total,
        (SELECT COUNT(*) FROM {{schema}}.workflow_status
            WHERE status IN {ACTIVE_STATUSES_SQL}) AS in_flight,
        (SELECT COUNT(*) FROM {{schema}}.workflow_status
            WHERE status = 'ENQUEUED') AS enqueued,
        (SELECT COUNT(*) FROM {{schema}}.workflow_status
            WHERE status IN {ERROR_STATUSES_SQL}
            AND COALESCE(started_at_epoch_ms, created_at) >= :since_ms) AS failed_recent,
        (SELECT COUNT(*) FROM {{schema}}.notifications
            WHERE consumed = false) AS pending_notifications,
        (SELECT COUNT(*) FROM {{schema}}.workflow_schedules
            WHERE status = 'ACTIVE') AS active_schedules,
        (SELECT COUNT(*) FROM {{schema}}.queues) AS total_queues
"""


_SCHEDULES_SQL = """
    SELECT
        schedule_id, schedule_name, workflow_name, workflow_class_name,
        schedule, status, last_fired_at, automatic_backfill,
        cron_timezone, queue_name
    FROM {schema}.workflow_schedules
    ORDER BY schedule_name ASC
"""


# Aggregate ENQUEUED + PENDING per queue in a single subquery so we get both
# counts in one pass over the in-flight partial index
# (`idx_workflow_status_in_flight`, partial WHERE status IN ('ENQUEUED','PENDING')),
# then LEFT JOIN onto dbos.queues. Queues with no live workflows fall through
# as zeros via COALESCE.
_QUEUES_SQL = """
    SELECT
        q.queue_id, q.name, q.concurrency, q.worker_concurrency,
        q.rate_limit_max, q.rate_limit_period_sec,
        q.priority_enabled, q.partition_queue, q.polling_interval_sec,
        q.partition_concurrency, q.partition_worker_concurrency,
        q.partition_rate_limit_max, q.partition_rate_limit_period_sec,
        q.created_at, q.updated_at,
        COALESCE(c.enqueued, 0)::bigint AS enqueued,
        COALESCE(c.running, 0)::bigint AS running,
        COALESCE(d.delayed, 0)::bigint AS delayed,
        c.oldest_enqueued_ms
    FROM {schema}.queues q
    LEFT JOIN (
        SELECT
            queue_name,
            COUNT(*) FILTER (WHERE status = 'ENQUEUED') AS enqueued,
            COUNT(*) FILTER (WHERE status = 'PENDING') AS running,
            MIN(created_at) FILTER (WHERE status = 'ENQUEUED') AS oldest_enqueued_ms
        FROM {schema}.workflow_status
        WHERE queue_name IS NOT NULL
          AND status IN ('ENQUEUED', 'PENDING')
        GROUP BY queue_name
    ) c ON c.queue_name = q.name
    LEFT JOIN (
        SELECT queue_name, COUNT(*) AS delayed
        FROM {schema}.workflow_status
        WHERE status = 'DELAYED'
        GROUP BY queue_name
    ) d ON d.queue_name = q.name
    ORDER BY q.name ASC
"""


# Walks parent_workflow_id from each destination up to the topmost ancestor in
# one set-based recursive CTE. Tracks the seed destination so results can be
# grouped per-notification client-side.
_NOTIFICATION_ANCESTORS_SQL = """
    WITH RECURSIVE up AS (
        SELECT
            ws.workflow_uuid AS seed_id,
            ws.workflow_uuid,
            ws.parent_workflow_id,
            ws.name,
            ws.status,
            0 AS lvl
        FROM {schema}.workflow_status ws
        WHERE ws.workflow_uuid = ANY(:destination_ids)

        UNION ALL

        SELECT
            u.seed_id,
            ws.workflow_uuid,
            ws.parent_workflow_id,
            ws.name,
            ws.status,
            u.lvl + 1
        FROM {schema}.workflow_status ws
        JOIN up u ON ws.workflow_uuid = u.parent_workflow_id
    )
    SELECT seed_id, workflow_uuid, name, status, lvl
    FROM up
    ORDER BY seed_id, lvl DESC
"""


# One row per run in a window, reduced to what the overview aggregates. The
# `IS NOT NULL` guards matter: GREATEST ignores nulls, so without them a run
# that never finished would count as taking 0 ms.
_RUNS_SQL = f"""
    SELECT
        ws.workflow_uuid, ws.name, ws.status, ws.application_version, ws.application_name,
        ws.created_at,
        CASE
            WHEN ws.status = 'SUCCESS' THEN 'succeeded'
            WHEN ws.status IN {ERROR_STATUSES_SQL} THEN 'failed'
            WHEN ws.status IN {ACTIVE_STATUSES_SQL} THEN 'active'
            ELSE 'cancelled'
        END AS outcome,
        COALESCE(ws.recovery_attempts, 0) > 1 AS restarted,
        CASE WHEN ws.completed_at IS NOT NULL THEN
            GREATEST(ws.completed_at - COALESCE(ws.started_at_epoch_ms, ws.created_at), 0)
        END AS duration_ms,
        CASE
            WHEN ws.queue_name IS NOT NULL
                AND ws.started_at_epoch_ms IS NOT NULL
                AND COALESCE(ws.recovery_attempts, 0) <= 1
            THEN GREATEST(
                ws.started_at_epoch_ms
                    - GREATEST(ws.created_at, COALESCE(ws.delay_until_epoch_ms, 0)),
                0
            )
        END AS wait_ms
    FROM {{schema}}.workflow_status ws
    WHERE ws.created_at >= :from_ms AND ws.created_at < :until_ms
"""


# Aggregates over `_RUNS_SQL` that map onto `RunStatsRow`.
_RUN_STATS_COLUMNS = """
    COUNT(*) AS started,
    COUNT(*) FILTER (WHERE outcome = 'succeeded') AS succeeded,
    COUNT(*) FILTER (WHERE outcome = 'failed') AS failed,
    COUNT(*) FILTER (WHERE outcome = 'cancelled') AS cancelled,
    COUNT(*) FILTER (WHERE outcome = 'active') AS active,
    COUNT(*) FILTER (WHERE restarted) AS restarted,
    percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms)
        FILTER (WHERE outcome = 'succeeded') AS duration_p50_ms,
    percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms)
        FILTER (WHERE outcome = 'succeeded') AS duration_p95_ms,
    percentile_cont(0.95) WITHIN GROUP (ORDER BY wait_ms) AS wait_p95_ms
"""


def _to_run_stats(r) -> RunStatsRow:
    return RunStatsRow(
        started=r.started,
        succeeded=r.succeeded,
        failed=r.failed,
        cancelled=r.cancelled,
        active=r.active,
        restarted=r.restarted,
        duration_p50_ms=r.duration_p50_ms,
        duration_p95_ms=r.duration_p95_ms,
        wait_p95_ms=r.wait_p95_ms,
    )


_EMPTY_STATS = StatsRow(
    total=0,
    in_flight=0,
    enqueued=0,
    failed_recent=0,
    pending_notifications=0,
    active_schedules=0,
    total_queues=0,
)


class PostgresArgusDB(ArgusDB):
    """asyncpg-backed adapter for DBOS Postgres system databases."""

    def __init__(self, settings: Settings) -> None:
        url, connect_args = settings.asyncpg_engine_args()
        self.engine = create_async_engine(url, echo=False, future=True, connect_args=connect_args)
        self._server_version: str | None = None
        self._schema_name = settings.dbos_system_schema
        # Identifiers can't be bound as query parameters, so the schema is
        # interpolated. It comes from config (never from a request) and
        # `Settings` has already validated it as a plain identifier.
        self._schema = settings.quoted_dbos_system_schema
        self._prefix = f"{self._schema}."
        self._runs_sql = _RUNS_SQL.format(schema=self._schema)
        self._family_sql = _FAMILY_SQL.format(schema=self._schema)
        self._steps_sql = _STEPS_SQL.format(schema=self._schema)
        self._events_sql = _EVENTS_SQL.format(schema=self._schema)
        self._workflow_result_sql = _WORKFLOW_RESULT_SQL.format(schema=self._schema)
        self._step_result_sql = _STEP_RESULT_SQL.format(schema=self._schema)
        self._stats_sql = _STATS_SQL.format(schema=self._schema)
        self._schedules_sql = _SCHEDULES_SQL.format(schema=self._schema)
        self._queues_sql = _QUEUES_SQL.format(schema=self._schema)
        self._notification_ancestors_sql = _NOTIFICATION_ANCESTORS_SQL.format(schema=self._schema)

    @property
    def display_url(self) -> str:
        return self.engine.url.render_as_string(hide_password=True)

    @property
    def dialect(self) -> Literal["postgres", "sqlite"]:
        return "postgres"

    async def read[T](self, query: Callable[..., Awaitable[T]], *args: object, missing: T) -> T:
        try:
            async with self.engine.connect() as conn:
                return await query(conn, self._prefix, *args)
        except ProgrammingError:
            return missing

    async def healthcheck(self) -> None:
        async with self.engine.connect() as conn:
            await conn.execute(text("SELECT 1"))

    async def server_version(self) -> str | None:
        if self._server_version is not None:
            return self._server_version
        try:
            async with self.engine.connect() as conn:
                result = await conn.execute(text("SHOW server_version"))
                row = result.fetchone()
        except SQLAlchemyError:
            return None
        if row is None or row[0] is None:
            return None
        # Postgres returns the full string like "16.4 (Debian …)"; trim to the
        # leading version token so the UI footer stays compact.
        version = str(row[0]).split()[0]
        self._server_version = version
        return version

    async def dbos_schema_revision(self) -> int | None:
        try:
            async with self.engine.connect() as conn:
                result = await conn.execute(
                    text(f"SELECT version FROM {self._schema}.dbos_migrations LIMIT 1")
                )
                row = result.fetchone()
        except SQLAlchemyError:
            # Table doesn't exist yet (no DBOS app migrated this DB) or the
            # probe failed for transient reasons.
            return None
        if row is None or row[0] is None:
            return None
        return int(row[0])

    async def reflect_schema(self) -> SchemaDump:
        async with self.engine.connect() as conn:
            return await dump_live_schema(conn, schema=self._schema_name)

    async def list_workflows(self, filters: WorkflowFilters) -> list[WorkflowListRow]:
        sql, params = _build_workflow_sql(self._schema, filters.grouped, filters)
        try:
            async with self.engine.connect() as conn:
                result = await conn.execute(text(sql), params)
                rows = result.fetchall()
        except ProgrammingError:
            return []
        return [
            WorkflowListRow(
                workflow_uuid=r.workflow_uuid,
                parent_workflow_id=r.parent_workflow_id,
                name=r.name,
                status=r.status,
                queue_name=r.queue_name,
                executor_id=r.executor_id,
                priority=r.priority,
                application_version=r.application_version,
                created_ms=r.created_ms,
                started_ms=r.started_ms,
                updated_ms=r.updated_ms,
                completed_ms=r.completed_ms,
                depth=r.depth,
                op_count=r.op_count,
            )
            for r in rows
        ]

    async def get_workflow_detail(self, workflow_id: str) -> WorkflowDetailRows:
        try:
            async with self.engine.connect() as conn:
                family_rows = (
                    await conn.execute(text(self._family_sql), {"workflow_id": workflow_id})
                ).fetchall()
                family_ids = [r.workflow_uuid for r in family_rows]
                step_rows = (
                    await conn.execute(text(self._steps_sql), {"workflow_ids": family_ids})
                ).fetchall()
                event_rows = (
                    await conn.execute(text(self._events_sql), {"workflow_ids": family_ids})
                ).fetchall()
                streams = await common.read_streams(conn, self._prefix, family_ids)
                forks = await common.read_forks(conn, self._prefix, family_ids)
        except ProgrammingError:
            return WorkflowDetailRows(family=[], steps=[], events=[])

        family = [
            WorkflowFamilyRow(
                workflow_uuid=r.workflow_uuid,
                parent_workflow_id=r.parent_workflow_id,
                name=r.name,
                status=r.status,
                queue_name=r.queue_name,
                executor_id=r.executor_id,
                schedule_name=r.schedule_name,
                attributes=normalize_json_value(r.attributes),
                recovery_attempts=r.recovery_attempts,
                workflow_timeout_ms=r.workflow_timeout_ms,
                deadline_ms=r.deadline_ms,
                delay_until_ms=r.delay_until_ms,
                application_version=r.application_version,
                priority=r.priority,
                deduplication_id=r.deduplication_id,
                queue_partition_key=r.queue_partition_key,
                forked_from=r.forked_from,
                authenticated_user=r.authenticated_user,
                assumed_role=r.assumed_role,
                class_name=r.class_name,
                config_name=r.config_name,
                has_input=r.has_input,
                has_output=r.has_output,
                has_error=r.has_error,
                created_ms=r.created_ms,
                dispatched_ms=r.dispatched_ms,
                started_ms=r.started_ms,
                updated_ms=r.updated_ms,
                completed_ms=r.completed_ms,
                depth=r.depth,
            )
            for r in family_rows
        ]
        steps = [
            StepRow(
                workflow_uuid=s.workflow_uuid,
                function_id=s.function_id,
                function_name=s.function_name,
                has_output=s.has_output,
                has_error=s.has_error,
                child_workflow_id=s.child_workflow_id,
                started_at_epoch_ms=s.started_at_epoch_ms,
                completed_at_epoch_ms=s.completed_at_epoch_ms,
                event_key=s.event_key,
                sleep_output_raw=s.sleep_output_raw,
            )
            for s in step_rows
        ]
        events = [
            EventRow(
                workflow_uuid=e.workflow_uuid,
                key=e.key,
                current_value=e.current_value,
                current_serialization=e.current_serialization,
                function_id=e.function_id,
                history_value=e.history_value,
                history_serialization=e.history_serialization,
                completed_at_epoch_ms=e.completed_at_epoch_ms,
            )
            for e in event_rows
        ]
        return WorkflowDetailRows(
            family=family, steps=steps, events=events, streams=streams, forks=forks
        )

    async def get_workflow_result(self, workflow_id: str) -> ResultRow | None:
        try:
            async with self.engine.connect() as conn:
                row = (
                    await conn.execute(
                        text(self._workflow_result_sql), {"workflow_id": workflow_id}
                    )
                ).fetchone()
        except ProgrammingError:
            return None
        if row is None:
            return None
        return ResultRow(output=row.output, error=row.error, serialization=row.serialization)

    async def get_step_result(self, workflow_id: str, function_id: int) -> ResultRow | None:
        try:
            async with self.engine.connect() as conn:
                row = (
                    await conn.execute(
                        text(self._step_result_sql),
                        {"workflow_id": workflow_id, "function_id": function_id},
                    )
                ).fetchone()
        except ProgrammingError:
            return None
        if row is None:
            return None
        return ResultRow(output=row.output, error=row.error, serialization=row.serialization)

    async def get_workflow_input(self, workflow_id: str) -> InputRow | None:
        try:
            async with self.engine.connect() as conn:
                return await common.read_workflow_input(conn, self._prefix, workflow_id)
        except ProgrammingError:
            return None

    async def list_stream_values(
        self, workflow_id: str, key: str, limit: int
    ) -> list[StreamValueRow]:
        try:
            async with self.engine.connect() as conn:
                return await common.read_stream_values(conn, self._prefix, workflow_id, key, limit)
        except ProgrammingError:
            return []

    async def get_overview(self, query: OverviewQuery) -> OverviewRows:
        try:
            async with self.engine.connect() as conn:
                return await self._get_overview(conn, query)
        except ProgrammingError:
            empty = RunStatsRow()
            return OverviewRows(
                current=empty,
                previous=empty,
                slices=[empty] * query.slices,
                buckets=[RunBucketRow(ts, 0, 0, 0, 0) for ts in bucket_starts(query)],
                names=[],
                versions=[],
                points=[],
                failure_sample=1,
                cells=[],
                failures=[],
                application_versions=[],
            )

    async def _get_overview(self, conn: AsyncConnection, query: OverviewQuery) -> OverviewRows:
        window = {"from_ms": query.since_ms, "until_ms": query.until_ms}
        slicing = {"since_ms": query.since_ms, "slice_ms": query.slice_ms}

        async def over_runs(sql: str, params: dict[str, object]) -> Sequence[Row]:
            stmt = text(f"WITH runs AS ({self._runs_sql}) {sql}")
            return (await conn.execute(stmt, params)).fetchall()

        periods = {
            r.is_current: _to_run_stats(r)
            for r in await over_runs(
                f"""
                SELECT created_at >= :since_ms AS is_current, {_RUN_STATS_COLUMNS}
                FROM runs GROUP BY 1
                """,
                {
                    "from_ms": query.previous_since_ms,
                    "until_ms": query.until_ms,
                    "since_ms": query.since_ms,
                },
            )
        }
        current = periods.get(True, RunStatsRow())

        slices = {
            r.slice: _to_run_stats(r)
            for r in await over_runs(
                f"""
                SELECT (created_at - :since_ms) / :slice_ms AS slice, {_RUN_STATS_COLUMNS}
                FROM runs GROUP BY 1
                """,
                window | slicing,
            )
        }

        buckets = {
            r.ts_ms: r
            for r in await over_runs(
                """
                SELECT
                    created_at / :bucket_ms * :bucket_ms AS ts_ms,
                    COUNT(*) FILTER (WHERE outcome = 'succeeded') AS succeeded,
                    COUNT(*) FILTER (WHERE outcome = 'failed') AS failed,
                    COUNT(*) FILTER (WHERE outcome = 'cancelled') AS cancelled,
                    COUNT(*) FILTER (WHERE outcome = 'active') AS active
                FROM runs GROUP BY 1
                """,
                window | {"bucket_ms": query.bucket_ms},
            )
        }

        # The C collation matches the byte order the SQLite adapter sorts by.
        names = await over_runs(
            f"""
            SELECT
                name, {_RUN_STATS_COLUMNS},
                MAX(created_at) AS last_started_ms,
                MAX(created_at) FILTER (WHERE outcome = 'failed') AS last_failed_ms
            FROM runs
            GROUP BY name
            ORDER BY COUNT(*) DESC, COALESCE(name, '') COLLATE "C"
            LIMIT :max_names
            """,
            window | {"max_names": query.max_names},
        )
        started_trend: dict[str | None, list[int]] = {r.name: [0] * query.slices for r in names}
        failed_trend: dict[str | None, list[int]] = {r.name: [0] * query.slices for r in names}
        for r in await over_runs(
            """
            SELECT
                name,
                (created_at - :since_ms) / :slice_ms AS slice,
                COUNT(*) AS started,
                COUNT(*) FILTER (WHERE outcome = 'failed') AS failed
            FROM runs GROUP BY 1, 2
            """,
            window | slicing,
        ):
            if r.name in started_trend:
                started_trend[r.name][r.slice] = r.started
                failed_trend[r.name][r.slice] = r.failed

        versions = await over_runs(
            """
            SELECT
                application_version, application_name,
                COUNT(*) AS started,
                COUNT(*) FILTER (WHERE outcome = 'failed') AS failed,
                COUNT(*) FILTER (WHERE outcome = 'active') AS active
            FROM runs GROUP BY 1, 2
            """,
            window,
        )

        one_by_one = current.succeeded + current.cancelled <= query.max_points
        failure_sample = sample_every(current.failed, query.max_points)
        points = await over_runs(
            f"""
            SELECT
                workflow_uuid, name, status, created_at,
                CASE WHEN outcome <> 'active' THEN duration_ms END AS duration_ms
            FROM (
                SELECT *, ROW_NUMBER() OVER (
                    PARTITION BY outcome ORDER BY created_at, workflow_uuid COLLATE "C"
                ) AS place
                FROM runs
            ) numbered
            WHERE status IN {EXECUTING_STATUSES_SQL}
                OR (outcome = 'failed' AND place % :failure_sample = 0)
                OR (outcome IN ('succeeded', 'cancelled') AND :one_by_one)
            ORDER BY created_at, workflow_uuid COLLATE "C"
            """,
            window | {"failure_sample": failure_sample, "one_by_one": one_by_one},
        )
        cells = (
            []
            if one_by_one
            else await over_runs(
                """
                SELECT
                    (created_at - :since_ms) / :bucket_ms AS bucket,
                    LEAST(
                        :last_row,
                        FLOOR(LN(GREATEST(:min_ms, duration_ms)::float8 / :min_ms) * :rows_per_ln)
                    )::int AS row,
                    name,
                    COUNT(*) AS n
                FROM runs
                WHERE outcome IN ('succeeded', 'cancelled') AND duration_ms IS NOT NULL
                GROUP BY 1, 2, name
                ORDER BY 1, 2, COALESCE(name, '') COLLATE "C"
                """,
                window
                | {
                    "since_ms": query.since_ms,
                    "bucket_ms": query.bucket_ms,
                    "last_row": CELL_ROWS - 1,
                    "min_ms": CELL_MIN_MS,
                    "rows_per_ln": CELL_ROWS / math.log(CELL_MAX_MS / CELL_MIN_MS),
                },
            )
        )

        return OverviewRows(
            current=current,
            previous=periods.get(False, RunStatsRow()),
            slices=[slices.get(i, RunStatsRow()) for i in range(query.slices)],
            buckets=[
                RunBucketRow(ts, b.succeeded, b.failed, b.cancelled, b.active)
                if (b := buckets.get(ts))
                else RunBucketRow(ts, 0, 0, 0, 0)
                for ts in bucket_starts(query)
            ],
            names=[
                NameStatsRow(
                    name=r.name,
                    stats=_to_run_stats(r),
                    last_started_ms=r.last_started_ms,
                    last_failed_ms=r.last_failed_ms,
                    started_trend=started_trend[r.name],
                    failed_trend=failed_trend[r.name],
                )
                for r in names
            ],
            versions=[
                VersionStatsRow(
                    version=r.application_version,
                    application_name=r.application_name,
                    started=r.started,
                    failed=r.failed,
                    active=r.active,
                )
                for r in versions
            ],
            points=[
                RunPointRow(
                    workflow_uuid=r.workflow_uuid,
                    name=r.name,
                    status=r.status,
                    created_ms=r.created_at,
                    duration_ms=r.duration_ms,
                )
                for r in points
            ],
            failure_sample=failure_sample,
            cells=[RunCellRow(int(c.bucket), c.row, c.name, c.n) for c in cells],
            failures=await common.read_failures(conn, self._prefix, query),
            application_versions=await common.read_application_versions(conn, self._prefix),
        )

    async def get_stats(self, since_ms: int) -> StatsRow:
        try:
            async with self.engine.connect() as conn:
                row = (await conn.execute(text(self._stats_sql), {"since_ms": since_ms})).fetchone()
        except ProgrammingError:
            return _EMPTY_STATS
        if row is None:
            return _EMPTY_STATS
        return StatsRow(
            total=row.total,
            in_flight=row.in_flight,
            enqueued=row.enqueued,
            failed_recent=row.failed_recent,
            pending_notifications=row.pending_notifications,
            active_schedules=row.active_schedules,
            total_queues=row.total_queues,
        )

    async def get_throughput(
        self, since_ms: int, until_ms: int, bucket: Literal["hour", "day"]
    ) -> list[ThroughputRow]:
        unit = _BUCKET_UNIT[bucket]
        # Bucket unit comes from a closed literal mapping above — safe to interpolate.
        sql = f"""
            WITH params AS (
                SELECT
                    CAST(:since_ms AS bigint) AS since_ms,
                    CAST(:until_ms AS bigint) AS until_ms
            ),
            buckets AS (
                SELECT generate_series(
                    date_trunc('{unit}', to_timestamp(p.since_ms / 1000.0)),
                    date_trunc('{unit}', to_timestamp(p.until_ms / 1000.0)),
                    '1 {unit}'::interval
                ) AS ts
                FROM params p
            ),
            events AS (
                SELECT
                    date_trunc('{unit}', to_timestamp(ws.created_at / 1000.0)) AS ts,
                    ws.status
                FROM {self._schema}.workflow_status ws, params p
                WHERE ws.created_at >= p.since_ms AND ws.created_at <= p.until_ms
            )
            SELECT
                b.ts AS ts,
                COUNT(e.*) FILTER (WHERE e.status = 'SUCCESS') AS succeeded,
                COUNT(e.*) FILTER (WHERE e.status IN {ERROR_STATUSES_SQL}) AS errored,
                COUNT(e.*) FILTER (WHERE e.status IN {ACTIVE_STATUSES_SQL}) AS running
            FROM buckets b
            LEFT JOIN events e ON e.ts = b.ts
            GROUP BY b.ts
            ORDER BY b.ts ASC
        """
        try:
            async with self.engine.connect() as conn:
                rows = (
                    await conn.execute(text(sql), {"since_ms": since_ms, "until_ms": until_ms})
                ).fetchall()
        except ProgrammingError:
            return []
        return [
            ThroughputRow(
                ts=r.ts,
                succeeded=r.succeeded,
                errored=r.errored,
                running=r.running,
            )
            for r in rows
        ]

    async def list_schedules(self) -> list[ScheduleRow]:
        try:
            async with self.engine.connect() as conn:
                rows = (await conn.execute(text(self._schedules_sql))).fetchall()
        except ProgrammingError:
            return []
        return [
            ScheduleRow(
                schedule_id=r.schedule_id,
                schedule_name=r.schedule_name,
                workflow_name=r.workflow_name,
                workflow_class_name=r.workflow_class_name,
                schedule=r.schedule,
                status=r.status,
                last_fired_at=r.last_fired_at,
                automatic_backfill=r.automatic_backfill,
                cron_timezone=r.cron_timezone,
                queue_name=r.queue_name,
            )
            for r in rows
        ]

    async def list_queues(self) -> list[QueueRow]:
        try:
            async with self.engine.connect() as conn:
                rows = (await conn.execute(text(self._queues_sql))).fetchall()
                partitions = await common.read_queue_partitions(conn, self._prefix)
        except ProgrammingError:
            return []
        return [
            QueueRow(
                queue_id=r.queue_id,
                name=r.name,
                concurrency=r.concurrency,
                worker_concurrency=r.worker_concurrency,
                rate_limit_max=r.rate_limit_max,
                rate_limit_period_sec=r.rate_limit_period_sec,
                priority_enabled=r.priority_enabled,
                partition_queue=r.partition_queue,
                polling_interval_sec=r.polling_interval_sec,
                created_at_epoch_ms=r.created_at,
                updated_at_epoch_ms=r.updated_at,
                enqueued=r.enqueued,
                running=r.running,
                delayed=r.delayed,
                oldest_enqueued_ms=r.oldest_enqueued_ms,
                partition_concurrency=r.partition_concurrency,
                partition_worker_concurrency=r.partition_worker_concurrency,
                partition_rate_limit_max=r.partition_rate_limit_max,
                partition_rate_limit_period_sec=r.partition_rate_limit_period_sec,
                partitions=partitions.get(r.name, []),
            )
            for r in rows
        ]

    async def list_notifications(self, filters: NotificationFilters) -> NotificationsRows:
        conditions: list[str] = []
        params: dict[str, object] = {"limit": filters.limit}
        if filters.consumed is not None:
            conditions.append("consumed = :consumed")
            params["consumed"] = filters.consumed
        if filters.destination_uuid:
            conditions.append("destination_uuid = :destination_uuid")
            params["destination_uuid"] = filters.destination_uuid
        if filters.topic:
            conditions.append("topic = :topic")
            params["topic"] = filters.topic
        where = (" WHERE " + " AND ".join(conditions)) if conditions else ""
        sql = f"""
            SELECT message_uuid, destination_uuid, topic, consumed, created_at_epoch_ms,
                   message, serialization
            FROM {self._schema}.notifications
            {where}
            ORDER BY created_at_epoch_ms DESC
            LIMIT :limit
        """
        try:
            async with self.engine.connect() as conn:
                rows = (await conn.execute(text(sql), params)).fetchall()
                destination_ids = list({r.destination_uuid for r in rows})
                ancestor_rows = (
                    (
                        await conn.execute(
                            text(self._notification_ancestors_sql),
                            {"destination_ids": destination_ids},
                        )
                    ).fetchall()
                    if destination_ids
                    else []
                )
        except ProgrammingError:
            return NotificationsRows(notifications=[], ancestors=[])

        notifications = [
            NotificationRow(
                message_uuid=r.message_uuid,
                destination_uuid=r.destination_uuid,
                topic=r.topic,
                consumed=r.consumed,
                created_at_epoch_ms=r.created_at_epoch_ms,
                message=r.message,
                serialization=r.serialization,
            )
            for r in rows
        ]
        ancestors = [
            AncestorRow(
                seed_id=ar.seed_id,
                workflow_uuid=ar.workflow_uuid,
                name=ar.name,
                status=ar.status,
                lvl=ar.lvl,
            )
            for ar in ancestor_rows
        ]
        return NotificationsRows(notifications=notifications, ancestors=ancestors)

    async def workflows_cursor(self) -> tuple:
        sql = f"""
            SELECT
                (SELECT MAX(updated_at) FROM {self._schema}.workflow_status) AS max_updated,
                (SELECT COUNT(*) FROM {self._schema}.workflow_status) AS wf_count,
                (SELECT COUNT(*) FROM {self._schema}.operation_outputs) AS op_count
        """
        try:
            async with self.engine.connect() as conn:
                row = (await conn.execute(text(sql))).fetchone()
        except ProgrammingError:
            return ("empty",)
        if row is None:
            return ("empty",)
        return (row.max_updated, row.wf_count, row.op_count)

    async def stats_cursor(self) -> tuple:
        sql = f"""
            SELECT
                (SELECT COUNT(*) FROM {self._schema}.workflow_status) AS total,
                (SELECT MAX(updated_at) FROM {self._schema}.workflow_status) AS max_updated,
                (SELECT COUNT(*) FROM {self._schema}.notifications
                    WHERE consumed = false) AS pending
        """
        try:
            async with self.engine.connect() as conn:
                row = (await conn.execute(text(sql))).fetchone()
        except ProgrammingError:
            return ("empty",)
        if row is None:
            return ("empty",)
        return (row.total, row.max_updated, row.pending)

    async def schedules_cursor(self) -> tuple:
        sql = f"""
            SELECT MAX(last_fired_at) AS max_fired, COUNT(*) AS count_all
            FROM {self._schema}.workflow_schedules
        """
        try:
            async with self.engine.connect() as conn:
                row = (await conn.execute(text(sql))).fetchone()
        except ProgrammingError:
            return ("empty",)
        if row is None:
            return ("empty",)
        return (row.max_fired, row.count_all)

    async def queues_cursor(self) -> tuple:
        # Cursor has to advance on workflow churn too — queue *config* may not
        # change for hours, but enqueued/running counts move with every
        # send/dequeue. Both probes ride the partial in-flight index so the
        # extra cost over a queues-only cursor is negligible.
        sql = f"""
            SELECT
                (SELECT MAX(updated_at) FROM {self._schema}.queues) AS max_q_updated,
                (SELECT COUNT(*) FROM {self._schema}.queues) AS q_count,
                (SELECT MAX(updated_at) FROM {self._schema}.workflow_status
                    WHERE queue_name IS NOT NULL
                      AND status IN ('ENQUEUED', 'PENDING')) AS max_wf_updated,
                (SELECT COUNT(*) FROM {self._schema}.workflow_status
                    WHERE queue_name IS NOT NULL
                      AND status IN ('ENQUEUED', 'PENDING')) AS wf_count
        """
        try:
            async with self.engine.connect() as conn:
                row = (await conn.execute(text(sql))).fetchone()
        except ProgrammingError:
            return ("empty",)
        if row is None:
            return ("empty",)
        return (row.max_q_updated, row.q_count, row.max_wf_updated, row.wf_count)

    async def notifications_cursor(self) -> tuple:
        sql = f"""
            SELECT
                MAX(created_at_epoch_ms) AS max_created,
                COUNT(*) AS count_all,
                COUNT(*) FILTER (WHERE consumed = false) AS count_pending
            FROM {self._schema}.notifications
        """
        try:
            async with self.engine.connect() as conn:
                row = (await conn.execute(text(sql))).fetchone()
        except ProgrammingError:
            return ("empty",)
        if row is None:
            return ("empty",)
        return (row.max_created, row.count_all, row.count_pending)

    async def timeseries_cursor(self) -> tuple:
        sql = f"""
            SELECT COUNT(*) AS count_all, MAX(created_at) AS max_created
            FROM {self._schema}.workflow_status
        """
        try:
            async with self.engine.connect() as conn:
                row = (await conn.execute(text(sql))).fetchone()
        except ProgrammingError:
            return ("empty",)
        if row is None:
            return ("empty",)
        return (row.count_all, row.max_created)

    async def overview_cursor(self) -> tuple:
        try:
            async with self.engine.connect() as conn:
                return await common.read_overview_cursor(conn, self._prefix)
        except ProgrammingError:
            return ("empty",)

    async def live_cursor(self) -> tuple:
        try:
            async with self.engine.connect() as conn:
                return await common.read_live_cursor(conn, self._prefix)
        except ProgrammingError:
            return ("empty",)
