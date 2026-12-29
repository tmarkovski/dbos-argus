"""Adapter interface for the DBOS system database.

Argus reads — never writes — DBOS Transact's system tables. Different DBOS
backends use different SQL dialects (currently Postgres; SQLite coming), so
endpoints in `main.py` go through this protocol rather than emitting SQL
directly. Each implementation owns its engine and its own queries.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import Awaitable, Callable
from typing import Literal

from sqlalchemy.ext.asyncio import AsyncEngine

from ..schema_dump import SchemaDump
from .rows import (
    InputRow,
    NotificationFilters,
    NotificationsRows,
    OverviewQuery,
    OverviewRows,
    QueueRow,
    ResultRow,
    ScheduleRow,
    StatsRow,
    StreamValueRow,
    ThroughputRow,
    WorkflowDetailRows,
    WorkflowFilters,
    WorkflowListRow,
)


class ArgusDB(ABC):
    """Per-dialect adapter. Read-only — no method ever writes."""

    engine: AsyncEngine

    @property
    @abstractmethod
    def display_url(self) -> str:
        """Connection URL with credentials redacted, for `/healthz`."""

    @property
    @abstractmethod
    def dialect(self) -> Literal["postgres", "sqlite"]:
        """Backend identifier the console uses to render the connection footer."""

    @abstractmethod
    async def read[T](self, query: Callable[..., Awaitable[T]], *args: object, missing: T) -> T:
        """Run one of the reads that are written once for both dialects:
        `query(connection, table_prefix, *args)`. Returns `missing` when the DBOS
        tables, or a column the read needs, aren't there."""

    @abstractmethod
    async def healthcheck(self) -> None:
        """Run a no-op query; raise on failure."""

    @abstractmethod
    async def server_version(self) -> str | None:
        """Backend server version string (e.g. "16.4", "3.45.0"). Cached after
        the first successful read; returns `None` if the version probe fails."""

    @abstractmethod
    async def dbos_schema_revision(self) -> int | None:
        """Latest migration number from `dbos.dbos_migrations.version` — DBOS
        Transact's monotonic schema revision counter. Returns `None` if the
        table doesn't exist (no DBOS app has migrated this DB yet) or the
        probe fails. Cached after the first successful read; positive results
        are sticky so a transient outage doesn't drop the value, while a
        `None` result is re-tried on the next call."""

    @abstractmethod
    async def reflect_schema(self) -> SchemaDump:
        """Return the live DBOS system schema as a dialect-neutral `SchemaDump`.
        On Postgres that is the configured `dbos_system_schema`; SQLite has no
        schema namespace, so it reflects the whole database."""

    @abstractmethod
    async def list_workflows(self, filters: WorkflowFilters) -> list[WorkflowListRow]:
        """Workflow list page rows, with op counts. Empty when the DBOS
        schema doesn't exist yet."""

    @abstractmethod
    async def get_workflow_detail(self, workflow_id: str) -> WorkflowDetailRows:
        """Whole family tree + steps + events for a single workflow's family.
        Empty when not found / schema absent — `main.py` raises 404."""

    @abstractmethod
    async def get_workflow_result(self, workflow_id: str) -> ResultRow | None:
        """Lazy-loaded output/error payload for one workflow row."""

    @abstractmethod
    async def get_step_result(self, workflow_id: str, function_id: int) -> ResultRow | None:
        """Lazy-loaded output/error payload for one operation_outputs row."""

    @abstractmethod
    async def get_workflow_input(self, workflow_id: str) -> InputRow | None:
        """Lazy-loaded arguments the workflow was called with."""

    @abstractmethod
    async def list_stream_values(
        self, workflow_id: str, key: str, limit: int
    ) -> list[StreamValueRow]:
        """Last `limit` values of one stream, oldest first, without the marker
        that closes it."""

    @abstractmethod
    async def get_overview(self, query: OverviewQuery) -> OverviewRows:
        """Everything the dashboard aggregates over a time window. Zeroed when
        the schema is absent."""

    @abstractmethod
    async def get_stats(self, since_ms: int) -> StatsRow:
        """Dashboard rollup. Returns a zeroed `StatsRow` when schema absent."""

    @abstractmethod
    async def get_throughput(
        self, since_ms: int, until_ms: int, bucket: Literal["hour", "day"]
    ) -> list[ThroughputRow]:
        """Time-bucketed succeeded/errored/running counts."""

    @abstractmethod
    async def list_schedules(self) -> list[ScheduleRow]: ...

    @abstractmethod
    async def list_queues(self) -> list[QueueRow]:
        """Registered DBOS queues + their persisted config. Empty when the
        `dbos.queues` table doesn't exist yet (older DBOS app)."""

    @abstractmethod
    async def list_notifications(self, filters: NotificationFilters) -> NotificationsRows:
        """Notifications + per-destination ancestor chains, fetched together."""

    # Cursors are cheap "did anything change?" probes used by the realtime
    # layer's pollers — they gate the heavier snapshot query behind a cursor
    # change. Each returns a comparable tuple. ("empty",) when the dbos.*
    # schema isn't there yet (preserves the pre-connect empty state without
    # raising). Must be orders of magnitude cheaper than the snapshot.

    @abstractmethod
    async def workflows_cursor(self) -> tuple:
        """Coarse global probe over workflow_status + operation_outputs."""

    @abstractmethod
    async def stats_cursor(self) -> tuple:
        """Probe for the dashboard rollup."""

    @abstractmethod
    async def schedules_cursor(self) -> tuple:
        """Probe for the schedules list (advances on each cron tick)."""

    @abstractmethod
    async def queues_cursor(self) -> tuple:
        """Probe for the queues list (advances on register/update/delete)."""

    @abstractmethod
    async def notifications_cursor(self) -> tuple:
        """Probe over notifications (new rows or consumed-state flips)."""

    @abstractmethod
    async def timeseries_cursor(self) -> tuple:
        """Probe for the throughput chart (excluding the time-window tick)."""

    @abstractmethod
    async def overview_cursor(self) -> tuple:
        """Probe for the overview: a run was created, started or finished.
        Index-only, so it stays cheap on a database with a long history."""

    @abstractmethod
    async def live_cursor(self) -> tuple:
        """Probe for in-flight work: a status change or a newly recorded step."""
