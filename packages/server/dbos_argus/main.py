import logging
import os
from datetime import UTC, datetime
from importlib.resources import files
from pathlib import Path
from typing import Annotated, Any, Literal

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy.exc import SQLAlchemyError

from . import __version__
from .activity import EMPTY_ACTIVITY_ROWS, Activity, build_activity, read_activity_rows
from .compat import required_revision
from .db import db, run_reads
from .db.common import read_application_versions
from .db.rows import (
    NotificationFilters,
    NotificationsRows,
    QueueRow,
    ScheduleRow,
    StatsRow,
    StepRow,
    ThroughputRow,
    WorkflowDetailRows,
    WorkflowFilters,
    WorkflowListRow,
)
from .decoding import (
    call_label,
    decode_dbos_value,
    decode_workflow_input,
    summarize_dbos_error,
    value_label,
)
from .live import EMPTY_LIVE_ROWS, Live, build_live, latest_version, read_live_rows
from .overview import (
    Overview,
    OverviewRange,
    build_overview,
    overview_query,
    range_since_ms,
    read_unread,
)
from .phases import (
    Phase,
    RunTimes,
    Wait,
    current_wait,
    is_copied,
    run_phases,
    sleep_wake_ms,
)
from .runs import (
    RunList,
    RunListRows,
    build_run_list,
    read_run_list,
    search_runs,
)
from .schema_dump import load_full_dump
from .settings import settings
from .sql_diagnostics import inspect_dbos_schema
from .usual import LOOKBACK_MS, RUNS_PER_NAME, TimedCache, Usual, UsualTimes, usual_times
from .workflow_page import (
    EMPTY_WORKFLOW_PAGE_ROWS,
    WorkflowPage,
    build_workflow_page,
    read_workflow_page,
)
from .workflow_status import EXECUTING_STATUSES

logging.basicConfig(level=settings.log_level)
logger = logging.getLogger("dbos_argus")


class _HealthzAccessFilter(logging.Filter):
    """Drop uvicorn access-log lines for /healthz.

    The console polls /healthz every 5s for the DB connection indicator —
    without this the access log is mostly healthz spam. Real failures still
    surface via the response body (`database: down`) and any uncaught error
    is logged separately by uvicorn's error logger.
    """

    def filter(self, record: logging.LogRecord) -> bool:
        args = record.args
        if not isinstance(args, tuple) or len(args) < 3:
            return True
        path = args[2]
        return not (isinstance(path, str) and path.startswith("/healthz"))


logging.getLogger("uvicorn.access").addFilter(_HealthzAccessFilter())

app = FastAPI(
    title="dbos-argus",
    version=__version__,
    description="Self-hosted, read-only workflow viewer for DBOS Transact.",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# Realtime layer wiring is below the route bodies — channels lazy-import the
# `fetch_*` helpers above to break the circular dep with this module.
def _setup_realtime() -> None:
    if not settings.realtime_enabled:
        logger.info("realtime layer disabled (ARGUS_REALTIME_ENABLED=false)")
        return
    from .realtime import RealtimeHub, register_websocket_route
    from .realtime.channels import (
        ActivityChannel,
        HealthChannel,
        LiveChannel,
        NotificationsChannel,
        OverviewChannel,
        QueuesChannel,
        RunsChannel,
        SchedulesChannel,
        StatsChannel,
        StatsTimeseriesChannel,
        WorkflowChannel,
        WorkflowPageChannel,
        WorkflowsChannel,
    )

    hub = RealtimeHub(
        default_interval_ms=settings.realtime_interval_ms,
        max_subs_per_conn=settings.realtime_max_subs_per_conn,
    )
    hub.register_channel(HealthChannel(), interval_ms=settings.realtime_health_interval_ms)
    hub.register_channel(StatsChannel())
    hub.register_channel(StatsTimeseriesChannel())
    hub.register_channel(OverviewChannel())
    hub.register_channel(LiveChannel())
    hub.register_channel(ActivityChannel())
    hub.register_channel(RunsChannel())
    hub.register_channel(WorkflowPageChannel())
    hub.register_channel(WorkflowsChannel())
    hub.register_channel(WorkflowChannel())
    hub.register_channel(SchedulesChannel())
    hub.register_channel(QueuesChannel())
    hub.register_channel(NotificationsChannel())
    register_websocket_route(app, hub, allowed_origins=settings.cors_origins_list)
    app.state.realtime_hub = hub


@app.get("/healthz")
async def healthz() -> dict[str, str]:
    db_up = True
    db_error: str | None = None
    try:
        await db.healthcheck()
    except Exception as e:
        db_up = False
        db_error = str(e)
    body: dict[str, str] = {
        "status": "ok" if db_up else "degraded",
        "database": "up" if db_up else "down",
        "database_url": db.display_url,
        "database_dialect": db.dialect,
    }
    if db_up:
        version = await db.server_version()
        if version is not None:
            body["database_version"] = version
        rev = await db.dbos_schema_revision()
        if rev is not None:
            body["dbos_schema_revision"] = str(rev)
    if db_error is not None:
        body["database_error"] = db_error
    return body


@app.get("/version")
async def version() -> dict[str, str]:
    # tested_dbos_version is sourced from the packaged schema snapshot —
    # whichever DBOS version produced the dbos.* schema this build was
    # validated against. The CI watchdog refreshes the snapshot on each
    # DBOS release, so this is automatically what `git log` would show.
    snapshot = load_full_dump()
    return {
        "version": __version__,
        "tested_dbos_version": str(snapshot.meta.get("dbos_version", "unknown")),
        # Lowest dbos.dbos_migrations.version this build can read, per dialect.
        # Reported unconditionally (no DB access) so `curl /version` is enough to
        # answer "will this Argus work against my database?" offline.
        "required_dbos_schema_revision": str(required_revision(db.dialect)),
    }


class SqlDiagnosticIssue(BaseModel):
    kind: Literal["missing_table", "missing_column", "wrong_type"]
    table_name: str
    column_name: str | None
    expected_type: str | None
    actual_type: str | None
    detail: str


class DbosCompat(BaseModel):
    """DBOS schema revision grading. `compatible` is False only when the
    revision is known and below what this Argus build requires; an unreadable
    revision (`revision: null`) makes no claim and leaves `issues` as the
    authority."""

    dialect: Literal["postgres", "sqlite"]
    revision: int | None
    required_revision: int
    compatible: bool
    recommended_argus_version: str | None
    recommended_dbos_version: str | None
    missing_columns: list[str]
    message: str | None


class SqlDiagnostics(BaseModel):
    ok: bool
    issues: list[SqlDiagnosticIssue]
    compat: DbosCompat


@app.get("/api/sql-diagnostics")
async def get_sql_diagnostics() -> SqlDiagnostics:
    try:
        report = await inspect_dbos_schema(db)
    except SQLAlchemyError as e:
        raise HTTPException(status_code=503, detail="database diagnostics unavailable") from e
    compat = report.compat
    return SqlDiagnostics(
        ok=not report.issues,
        issues=[
            SqlDiagnosticIssue(
                kind=issue.kind,
                table_name=issue.table_name,
                column_name=issue.column_name,
                expected_type=issue.expected_type,
                actual_type=issue.actual_type,
                detail=issue.detail,
            )
            for issue in report.issues
        ],
        compat=DbosCompat(
            dialect=compat.dialect,
            revision=compat.revision,
            required_revision=compat.required_revision,
            compatible=compat.compatible,
            recommended_argus_version=compat.recommended_argus_version,
            recommended_dbos_version=compat.recommended_dbos_version,
            missing_columns=list(compat.missing_columns),
            message=compat.message,
        ),
    )


def _dt_from_ms(ms: int | None) -> datetime | None:
    """Epoch-ms (DBOS' native time unit) → aware UTC datetime, or None."""
    return datetime.fromtimestamp(ms / 1000, tz=UTC) if ms is not None else None


def _now_ms() -> int:
    return int(datetime.now(UTC).timestamp() * 1000)


class WorkflowListItem(BaseModel):
    workflow_id: str
    parent_workflow_id: str | None
    name: str | None
    status: str | None
    queue_name: str | None
    executor_id: str | None
    # DBOS queue priority — lower runs first. Defaults to 0 when unset.
    priority: int
    # Version of the application that ran it, or that it is waiting for.
    application_version: str | None
    created_at: datetime
    # Falls back to created_at while the workflow hasn't been started.
    started_at: datetime
    updated_at: datetime
    # Wall-clock completion (workflow_status.completed_at). None until the
    # workflow reaches a terminal state.
    completed_at: datetime | None
    depth: int
    # Number of dbos.operation_outputs rows for this workflow. Computed via
    # SQL COUNT — the list endpoint never materialises individual operations.
    operation_count: int


# Pure mapper from a list-row dataclass to the public Pydantic model. Shared
# by the REST route and the realtime `workflows` channel so the wire shape
# stays identical across transports.
def _to_workflow_list_item(r: WorkflowListRow) -> WorkflowListItem:
    return WorkflowListItem(
        workflow_id=r.workflow_uuid,
        parent_workflow_id=r.parent_workflow_id,
        name=r.name,
        status=r.status,
        queue_name=r.queue_name,
        executor_id=r.executor_id,
        priority=r.priority or 0,
        application_version=r.application_version,
        created_at=datetime.fromtimestamp(r.created_ms / 1000, tz=UTC),
        started_at=datetime.fromtimestamp(r.started_ms / 1000, tz=UTC),
        updated_at=datetime.fromtimestamp(r.updated_ms / 1000, tz=UTC),
        completed_at=_dt_from_ms(r.completed_ms),
        depth=r.depth,
        operation_count=r.op_count,
    )


async def fetch_workflow_list(filters: WorkflowFilters) -> list[WorkflowListItem]:
    """Run the workflow-list query and return Pydantic models. Used by the
    REST route and the realtime channel."""
    rows = await db.list_workflows(filters)
    return [_to_workflow_list_item(r) for r in rows]


@app.get("/api/workflows")
async def list_workflows(
    limit: int = Query(default=50, ge=1, le=200),
    q: str | None = None,
    started_after: datetime | None = None,
    started_before: datetime | None = None,
    status: Annotated[list[str] | None, Query()] = None,
    queue_name: str | None = None,
    name: str | None = None,
    version: str | None = None,
    grouped: bool = True,
    hide_scheduled: bool = False,
) -> list[WorkflowListItem]:
    filters = WorkflowFilters(
        limit=limit,
        q=q.strip() if q else None,
        started_after_ms=int(started_after.timestamp() * 1000) if started_after else None,
        started_before_ms=int(started_before.timestamp() * 1000) if started_before else None,
        statuses=status if status else None,
        queue_name=queue_name,
        name=name,
        version=version,
        hide_scheduled=hide_scheduled,
        grouped=grouped,
    )
    return await fetch_workflow_list(filters)


class WorkflowStep(BaseModel):
    # Which workflow in the family this step belongs to.
    workflow_id: str
    function_id: int
    function_name: str
    # Whether the row stored an output / error payload. The actual content
    # is fetched lazily via /api/workflows/{id}/steps/{function_id}/result —
    # outputs can be large pickled blobs we don't want on every list render.
    has_output: bool
    has_error: bool
    child_workflow_id: str | None
    started_at: datetime | None
    completed_at: datetime | None
    # For `DBOS.setEvent` rows, the event key — joined from
    # `dbos.workflow_events_history` on `(workflow_uuid, function_id)`. Always
    # null for `DBOS.getEvent` because DBOS doesn't persist the call's input
    # args (target workflow id + key) anywhere queryable, and we refuse to
    # guess. The getEvent's deserialized value is in the lazy result endpoint.
    event_key: str | None
    # For `DBOS.sleep` rows only. The originally-requested duration in ms,
    # derived from `output` (unix wakeup seconds) - `started_at`. Computed
    # server-side so we don't have to ship the raw output column.
    sleep_requested_ms: int | None
    # Whether a fork took it over instead of running it, times included.
    copied: bool
    # The error on one line, for steps that raised.
    error_type: str | None = None
    error_message: str | None = None


# Detail-page version of a workflow row. Drops the inheritance from
# WorkflowListItem because the detail endpoint doesn't compute operation_count
# (steps are returned alongside, clients count from the steps array if they
# need it). Carries flags instead of payloads — the result endpoint serves
# the actual output/error.
class WorkflowFamilyItem(BaseModel):
    workflow_id: str
    parent_workflow_id: str | None
    name: str | None
    status: str | None
    queue_name: str | None
    executor_id: str | None
    schedule_name: str | None
    attributes: Any | None
    # Times a worker has started this workflow, despite the column's name: 0
    # while it waits in a queue, 1 on a clean first run, more once an executor
    # died and another picked it up.
    recovery_attempts: int | None
    # Configured timeout in ms (workflow_status.workflow_timeout_ms). None
    # when no timeout was set on the workflow.
    workflow_timeout_ms: int | None
    # When DBOS cancels it. Unset until the workflow starts, because the timeout
    # doesn't count time spent queued.
    deadline_at: datetime | None
    # Earliest start of a workflow enqueued with a delay, or debounced.
    delay_until: datetime | None
    application_version: str | None
    # DBOS queue priority — lower runs first. Defaults to 0 when unset.
    priority: int
    deduplication_id: str | None
    queue_partition_key: str | None
    # The workflow this one was forked from: another attempt, not a parent.
    forked_from: str | None
    authenticated_user: str | None
    assumed_role: str | None
    # Set for workflows that are methods of a DBOS-decorated class.
    class_name: str | None
    config_name: str | None
    created_at: datetime
    # When a worker last started it. None while queued, and on cancelled
    # workflows, whose start time DBOS clears.
    dispatched_at: datetime | None
    # dispatched_at, or created_at when that is None.
    started_at: datetime
    updated_at: datetime
    # Wall-clock completion (workflow_status.completed_at). None until the
    # workflow reaches a terminal state.
    completed_at: datetime | None
    depth: int
    # Whether each payload is stored. The payloads have endpoints of their own.
    has_input: bool
    has_output: bool
    has_error: bool
    # Its arguments and its error on one line each, when they can be decoded.
    label: str | None = None
    error_type: str | None = None
    error_message: str | None = None
    # What an unfinished workflow is parked on.
    wait: Wait | None = None
    # What it did from start to end, as every other screen reads its steps.
    phases: list[Phase] = []


class EventSet(BaseModel):
    function_id: int
    value: str
    serialization: str | None
    value_decoded: str | None
    completed_at: datetime | None


class WorkflowEventEntry(BaseModel):
    workflow_id: str
    key: str
    # Current value (from `dbos.workflow_events`). Same as the most recent
    # entry in `history`; surfaced separately because that's what readers see.
    value: str
    serialization: str | None
    value_decoded: str | None
    # Every `setEvent(key, …)` call for this key on this workflow, ordered by
    # function_id ASC (call order). One entry on first set; multiple entries
    # when the workflow re-set the same key.
    history: list[EventSet]


class WorkflowStream(BaseModel):
    """A stream a workflow writes with `DBOS.write_stream`. Values are read
    separately: a token stream can hold thousands."""

    workflow_id: str
    key: str
    entries: int
    closed: bool


class WorkflowFork(BaseModel):
    workflow_id: str
    forked_from: str
    status: str | None
    created_at: datetime


class WorkflowMessage(BaseModel):
    """A message sent to a workflow with `DBOS.send`. DBOS doesn't record who sent
    it."""

    message_id: str
    workflow_id: str
    topic: str | None
    # On one line, and pretty-printed. None when it can't be decoded.
    text: str | None
    value_decoded: str | None
    created_at: datetime
    consumed: bool


class WorkflowDetail(BaseModel):
    workflow_id: str
    parent_workflow_id: str | None
    name: str | None
    status: str | None
    started_at: datetime
    updated_at: datetime
    # Wall-clock completion (workflow_status.completed_at). None until the
    # workflow reaches a terminal state.
    completed_at: datetime | None
    # Entire workflow family rooted at the topmost ancestor, in DFS order
    # (same shape & ordering as the grouped list endpoint). Single-entry
    # when the workflow has no parent and no children.
    family: list[WorkflowFamilyItem]
    # Steps (dbos.operation_outputs rows) for every workflow in `family`,
    # ordered by (workflow_id, function_id ASC). Clients group by
    # workflow_id to build per-workflow timelines.
    steps: list[WorkflowStep]
    # Events published by any workflow in the family via `DBOS.setEvent`.
    # Bundled here (rather than lazy-loaded) because they're typically few
    # per workflow and shown immediately on selection.
    events: list[WorkflowEventEntry]
    streams: list[WorkflowStream]
    # Forks of any workflow in the family, newest first. Not in `family`: a fork
    # is a root of its own.
    forks: list[WorkflowFork]
    # Sent to any workflow in the family, oldest first.
    messages: list[WorkflowMessage] = []
    # Workflow name -> how long it usually takes, for the names in `family`.
    usual: dict[str, Usual] = {}
    # The current version of this workflow's application.
    latest_version: str | None = None


class WorkflowResult(BaseModel):
    workflow_id: str
    output: str | None
    error: str | None
    serialization: str | None
    # Best-effort pretty-printed JSON of the decoded output/error. None when
    # the payload wasn't decodable — e.g. pickled custom classes which our
    # restricted unpickler refuses to instantiate. See decoding.py.
    output_decoded: str | None
    error_decoded: str | None


class StepResult(BaseModel):
    workflow_id: str
    function_id: int
    output: str | None
    error: str | None
    serialization: str | None
    output_decoded: str | None
    error_decoded: str | None


# Subtracting the row's `started_at` from its wake time gives the duration that
# was asked for, independent of how long the sleep actually took.
#
# Returns None for non-sleep rows and unparseable values.
def _sleep_requested_ms(step: StepRow) -> int | None:
    wake_ms = sleep_wake_ms(step)
    if wake_ms is None or step.started_at_epoch_ms is None:
        return None
    return wake_ms - step.started_at_epoch_ms


# Walks up parent_workflow_id to find the topmost ancestor (or the workflow
# itself if it has no parent), then expands that ancestor's whole subtree in
# DFS order — matching how the list endpoint groups trees.
def _build_workflow_detail(detail: WorkflowDetailRows, workflow_id: str) -> WorkflowDetail | None:
    """Map adapter rows to the detail Pydantic model. Returns None when the
    family is empty (workflow not found) — callers translate that to a 404
    or an empty snapshot, depending on transport."""
    if not detail.family:
        return None

    family = [
        WorkflowFamilyItem(
            workflow_id=r.workflow_uuid,
            parent_workflow_id=r.parent_workflow_id,
            name=r.name,
            status=r.status,
            queue_name=r.queue_name,
            executor_id=r.executor_id,
            schedule_name=r.schedule_name,
            attributes=r.attributes,
            recovery_attempts=r.recovery_attempts,
            workflow_timeout_ms=r.workflow_timeout_ms,
            deadline_at=_dt_from_ms(r.deadline_ms),
            delay_until=_dt_from_ms(r.delay_until_ms),
            application_version=r.application_version,
            priority=r.priority or 0,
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
            created_at=datetime.fromtimestamp(r.created_ms / 1000, tz=UTC),
            dispatched_at=_dt_from_ms(r.dispatched_ms),
            started_at=datetime.fromtimestamp(r.started_ms / 1000, tz=UTC),
            updated_at=datetime.fromtimestamp(r.updated_ms / 1000, tz=UTC),
            completed_at=_dt_from_ms(r.completed_ms),
            depth=r.depth,
        )
        for r in detail.family
    ]
    forked_ms = {r.workflow_uuid: r.created_ms for r in detail.family if r.forked_from is not None}
    steps = [
        WorkflowStep(
            workflow_id=s.workflow_uuid,
            function_id=s.function_id,
            function_name=s.function_name,
            has_output=s.has_output,
            has_error=s.has_error,
            child_workflow_id=s.child_workflow_id,
            started_at=(
                datetime.fromtimestamp(s.started_at_epoch_ms / 1000, tz=UTC)
                if s.started_at_epoch_ms is not None
                else None
            ),
            completed_at=(
                datetime.fromtimestamp(s.completed_at_epoch_ms / 1000, tz=UTC)
                if s.completed_at_epoch_ms is not None
                else None
            ),
            event_key=s.event_key,
            sleep_requested_ms=_sleep_requested_ms(s),
            copied=is_copied(s, forked_ms.get(s.workflow_uuid)),
        )
        for s in detail.steps
    ]

    # Group event rows by (workflow_uuid, key); each group becomes one entry
    # whose `value` is the current row from `workflow_events` and whose
    # `history` is the per-call `workflow_events_history` rows in call order.
    events_by_key: dict[tuple[str, str], WorkflowEventEntry] = {}
    for e in detail.events:
        gk = (e.workflow_uuid, e.key)
        entry = events_by_key.get(gk)
        if entry is None:
            entry = WorkflowEventEntry(
                workflow_id=e.workflow_uuid,
                key=e.key,
                value=e.current_value,
                serialization=e.current_serialization,
                value_decoded=decode_dbos_value(e.current_value, e.current_serialization),
                history=[],
            )
            events_by_key[gk] = entry
        if e.function_id is not None:
            entry.history.append(
                EventSet(
                    function_id=e.function_id,
                    value=e.history_value,
                    serialization=e.history_serialization,
                    value_decoded=decode_dbos_value(e.history_value, e.history_serialization),
                    completed_at=(
                        datetime.fromtimestamp(e.completed_at_epoch_ms / 1000, tz=UTC)
                        if e.completed_at_epoch_ms is not None
                        else None
                    ),
                )
            )
    events = list(events_by_key.values())

    self_item = next((w for w in family if w.workflow_id == workflow_id), None)
    if self_item is None:
        return None
    return WorkflowDetail(
        workflow_id=self_item.workflow_id,
        parent_workflow_id=self_item.parent_workflow_id,
        name=self_item.name,
        status=self_item.status,
        started_at=self_item.started_at,
        updated_at=self_item.updated_at,
        completed_at=self_item.completed_at,
        family=family,
        steps=steps,
        events=events,
        streams=[
            WorkflowStream(
                workflow_id=r.workflow_uuid, key=r.key, entries=r.entries, closed=r.closed
            )
            for r in detail.streams
        ],
        forks=[
            WorkflowFork(
                workflow_id=r.workflow_uuid,
                forked_from=r.forked_from,
                status=r.status,
                created_at=datetime.fromtimestamp(r.created_ms / 1000, tz=UTC),
            )
            for r in detail.forks
        ],
    )


# Payloads are decoded for this many workflows of a family. A fan-out can have
# thousands, and nobody reads the arguments of all of them.
_DESCRIBED_WORKFLOWS = 500


async def fetch_workflow_detail(workflow_id: str) -> WorkflowDetail | None:
    """Run the workflow-detail query and map to the Pydantic model. Returns
    None when the workflow doesn't exist."""
    rows = await db.get_workflow_detail(workflow_id)
    detail = _build_workflow_detail(rows, workflow_id)
    if detail is None:
        return None
    now_ms = _now_ms()
    ids = [w.workflow_id for w in detail.family]
    described = list(dict.fromkeys([workflow_id, *ids]))[:_DESCRIBED_WORKFLOWS]
    payloads = await db.read(run_reads.read_payloads, described, missing={})
    errors = await db.read(run_reads.read_step_errors, described, missing={})
    messages = await db.read(run_reads.read_messages_to, described, missing=[])
    usual = await fetch_usual(now_ms)

    steps_of: dict[str, list[StepRow]] = {}
    for step, s in zip(rows.steps, detail.steps, strict=True):
        if not s.copied:
            steps_of.setdefault(step.workflow_uuid, []).append(step)
    dispatched = {r.workflow_uuid: r.dispatched_ms for r in rows.family}
    times = {
        r.workflow_uuid: RunTimes(r.status, r.created_ms, r.dispatched_ms, r.completed_ms)
        for r in rows.family
    }
    for w in detail.family:
        w.phases = run_phases(
            times[w.workflow_id], steps_of.get(w.workflow_id, []), dispatched, now_ms
        )
        if payload := payloads.get(w.workflow_id):
            w.label = call_label(payload.inputs, payload.serialization)
            if payload.error is not None:
                error = summarize_dbos_error(payload.error, payload.serialization)
                w.error_type, w.error_message = error.type, error.message
        if w.status in EXECUTING_STATUSES:
            w.wait = current_wait(steps_of.get(w.workflow_id, []), now_ms)
    for s in detail.steps:
        if stored := errors.get((s.workflow_id, s.function_id)):
            error = summarize_dbos_error(*stored)
            s.error_type, s.error_message = error.type, error.message
    detail.messages = [
        WorkflowMessage(
            message_id=m.message_uuid,
            workflow_id=m.workflow_uuid,
            topic=m.topic,
            text=value_label(m.message, m.serialization),
            value_decoded=decode_dbos_value(m.message, m.serialization),
            created_at=datetime.fromtimestamp(m.created_ms / 1000, tz=UTC),
            consumed=m.consumed,
        )
        for m in messages
    ]
    names = {w.name for w in detail.family}
    detail.usual = {k: v for k, v in usual.workflows.items() if k in names}
    own = await db.read(run_reads.read_runs_by_id, [workflow_id], missing=[])
    versions = await db.read(read_application_versions, missing=[])
    detail.latest_version = latest_version(versions, own[0].application_name if own else None)
    return detail


# The routes below take the workflow id as a `:path` param, not the default
# segment param, and are declared most-specific-first because Starlette matches
# in declaration order.
#
# Workflow ids are app-chosen and routinely contain slashes (e.g.
# `pr-review:owner/repo#20:v1`). A client percent-encodes them, but the ASGI
# server decodes `%2F` back to `/` before routing, so a segment param never
# matches and the request falls through to the SPA catch-all at the bottom of
# this module — returning index.html with a 200, which the console then fails
# to parse as JSON. `:path` accepts the embedded slashes; the literal suffixes
# (`/result`, `/input`, ...) keep the greedy match anchored.
#
# Lazily fetches a single step row's output/error. Declared before the workflow
# `/result` route below, whose greedy `:path` would otherwise consume the
# `/steps/{function_id}` part and treat it as the tail of the workflow id.
# Same lazy-load pattern as that route — indexed by (workflow_uuid, function_id).
@app.get("/api/workflows/{workflow_id:path}/steps/{function_id}/result")
async def get_step_result(workflow_id: str, function_id: int) -> StepResult:
    row = await db.get_step_result(workflow_id, function_id)
    if row is None:
        raise HTTPException(status_code=404, detail="step not found")
    return StepResult(
        workflow_id=workflow_id,
        function_id=function_id,
        output=row.output,
        error=row.error,
        serialization=row.serialization,
        output_decoded=decode_dbos_value(row.output, row.serialization),
        error_decoded=decode_dbos_value(row.error, row.serialization),
    )


# Lazily fetches the output/error payload for a single workflow row. Split out
# from the detail endpoint so workflow detail page loads stay small even when
# a family contains many workflows with multi-MB pickled outputs.
@app.get("/api/workflows/{workflow_id:path}/result")
async def get_workflow_result(workflow_id: str) -> WorkflowResult:
    row = await db.get_workflow_result(workflow_id)
    if row is None:
        raise HTTPException(status_code=404, detail="workflow not found")
    return WorkflowResult(
        workflow_id=workflow_id,
        output=row.output,
        error=row.error,
        serialization=row.serialization,
        output_decoded=decode_dbos_value(row.output, row.serialization),
        error_decoded=decode_dbos_value(row.error, row.serialization),
    )


class WorkflowInput(BaseModel):
    workflow_id: str
    input: str | None
    serialization: str | None
    # Pretty-printed JSON: the list of positional arguments, the object of
    # keyword arguments, or both under "args" and "kwargs". None when the payload
    # couldn't be decoded.
    input_decoded: str | None


# Arguments the workflow was called with. Lazy for the same reason as `/result`.
@app.get("/api/workflows/{workflow_id:path}/input")
async def get_workflow_input(workflow_id: str) -> WorkflowInput:
    row = await db.get_workflow_input(workflow_id)
    if row is None:
        raise HTTPException(status_code=404, detail="workflow not found")
    return WorkflowInput(
        workflow_id=workflow_id,
        input=row.inputs,
        serialization=row.serialization,
        input_decoded=decode_workflow_input(row.inputs, row.serialization),
    )


class StreamValue(BaseModel):
    offset: int
    value: str
    value_decoded: str | None
    # The step that wrote it.
    function_id: int
    written_at: datetime | None


class StreamValues(BaseModel):
    workflow_id: str
    key: str
    # The last `limit` values, oldest first.
    values: list[StreamValue]


# `key` is a query param rather than a path segment because stream keys, like
# workflow ids, can contain slashes.
@app.get("/api/workflows/{workflow_id:path}/streams")
async def get_stream_values(
    workflow_id: str, key: str, limit: int = Query(default=200, ge=1, le=1000)
) -> StreamValues:
    rows = await db.list_stream_values(workflow_id, key, limit)
    return StreamValues(
        workflow_id=workflow_id,
        key=key,
        values=[
            StreamValue(
                offset=r.offset,
                value=r.value,
                value_decoded=decode_dbos_value(r.value, r.serialization),
                function_id=r.function_id,
                written_at=_dt_from_ms(r.written_ms),
            )
            for r in rows
        ],
    )


# Declared last: its `:path` param would otherwise swallow the suffixes above.
@app.get("/api/workflows/{workflow_id:path}")
async def get_workflow(workflow_id: str) -> WorkflowDetail:
    result = await fetch_workflow_detail(workflow_id)
    if result is None:
        raise HTTPException(status_code=404, detail="workflow not found")
    return result


class DashboardStats(BaseModel):
    total: int
    in_flight: int
    enqueued: int
    failed_recent: int
    pending_notifications: int
    active_schedules: int
    total_queues: int


def _to_dashboard_stats(row: StatsRow) -> DashboardStats:
    return DashboardStats(
        total=row.total,
        in_flight=row.in_flight,
        enqueued=row.enqueued,
        failed_recent=row.failed_recent,
        pending_notifications=row.pending_notifications,
        active_schedules=row.active_schedules,
        total_queues=row.total_queues,
    )


async def fetch_stats() -> DashboardStats:
    since_ms = _now_ms() - 86_400_000
    return _to_dashboard_stats(await db.get_stats(since_ms))


@app.get("/api/stats")
async def get_stats() -> DashboardStats:
    return await fetch_stats()


class ThroughputBucket(BaseModel):
    ts: datetime
    succeeded: int
    errored: int
    running: int


# Range → (bucket unit, lookback ms). The unit is interpolated directly into
# adapter SQL via a closed mapping, so the set must stay closed to these
# literals.
_THROUGHPUT_RANGES: dict[str, tuple[Literal["hour", "day"], int]] = {
    "24h": ("hour", 24 * 3_600_000),
    "7d": ("day", 7 * 86_400_000),
    "30d": ("day", 30 * 86_400_000),
}


def _to_throughput_buckets(rows: list[ThroughputRow]) -> list[ThroughputBucket]:
    return [
        ThroughputBucket(
            ts=r.ts,
            succeeded=r.succeeded,
            errored=r.errored,
            running=r.running,
        )
        for r in rows
    ]


async def fetch_throughput(range_: Literal["24h", "7d", "30d"]) -> list[ThroughputBucket]:
    bucket, lookback_ms = _THROUGHPUT_RANGES[range_]
    until_ms = _now_ms()
    since_ms = until_ms - lookback_ms
    rows = await db.get_throughput(since_ms=since_ms, until_ms=until_ms, bucket=bucket)
    return _to_throughput_buckets(rows)


@app.get("/api/stats/timeseries")
async def get_throughput(
    range: Literal["24h", "7d", "30d"] = "7d",
) -> list[ThroughputBucket]:
    return await fetch_throughput(range)


async def fetch_overview(range_: OverviewRange) -> Overview:
    query = overview_query(range_, _now_ms())
    return build_overview(
        range_,
        query,
        await db.get_overview(query),
        await db.read(read_unread, query.since_ms, missing=[]),
    )


@app.get("/api/overview")
async def get_overview(range: OverviewRange = "24h") -> Overview:
    return await fetch_overview(range)


# What is usual moves slowly and takes a week of runs to work out.
_usual: TimedCache[UsualTimes] = TimedCache(5 * 60_000)
_starts: TimedCache[list[run_reads.StartRow]] = TimedCache(10_000)


async def fetch_usual(now_ms: int) -> UsualTimes:
    async def load() -> UsualTimes:
        since_ms = now_ms - LOOKBACK_MS
        return usual_times(
            await db.read(run_reads.read_recent_successes, since_ms, RUNS_PER_NAME, missing=[])
        )

    return await _usual.get("usual", now_ms, load)


async def fetch_live() -> Live:
    now_ms = _now_ms()

    async def load_starts() -> list[run_reads.StartRow]:
        return await db.read(run_reads.read_last_starts, now_ms - 86_400_000, missing=[])

    return build_live(
        await db.read(read_live_rows, missing=EMPTY_LIVE_ROWS),
        await db.list_queues(),
        await _starts.get("starts", now_ms, load_starts),
        await fetch_usual(now_ms),
        now_ms,
    )


@app.get("/api/live")
async def get_live() -> Live:
    return await fetch_live()


async def fetch_activity(range_: OverviewRange) -> Activity:
    now_ms = _now_ms()
    since_ms = range_since_ms(range_, now_ms)
    return build_activity(
        range_,
        since_ms,
        now_ms,
        await db.read(read_activity_rows, since_ms, now_ms, missing=EMPTY_ACTIVITY_ROWS),
        await db.list_queues(),
        await db.list_schedules(),
    )


@app.get("/api/activity")
async def get_activity(range: OverviewRange = "24h") -> Activity:
    return await fetch_activity(range)


class RunListParams(BaseModel):
    range: OverviewRange = "24h"
    # Matches the ID, arguments, user, messages, error and result, and more.
    q: str | None = None
    name: str | None = None
    queue_name: str | None = None
    version: str | None = None
    application_name: str | None = None
    finished_limit: int = Field(default=60, ge=1, le=500)


async def fetch_runs(params: RunListParams) -> RunList:
    now_ms = _now_ms()
    since_ms = range_since_ms(params.range, now_ms)
    scope = run_reads.RunScope(
        name=params.name,
        queue_name=params.queue_name,
        version=params.version,
        application_name=params.application_name,
    )
    # The console shows the end of a long ID as "…d2547a97", which people paste back.
    query = (params.q or "").strip(" …")
    rows = (
        await db.read(search_runs, scope, since_ms, query, missing=RunListRows())
        if query
        else await db.read(
            read_run_list, scope, since_ms, params.finished_limit, missing=RunListRows()
        )
    )
    usual = await fetch_usual(now_ms)
    return build_run_list(params.range, since_ms, rows, usual, now_ms, params.application_name)


@app.get("/api/runs")
async def list_runs(params: Annotated[RunListParams, Query()]) -> RunList:
    return await fetch_runs(params)


async def fetch_workflow_page(name: str, range_: OverviewRange) -> WorkflowPage | None:
    """None when no run of the range, and no unfinished one, has this name."""
    now_ms = _now_ms()
    since_ms = range_since_ms(range_, now_ms)
    rows = await db.read(read_workflow_page, name, since_ms, missing=EMPTY_WORKFLOW_PAGE_ROWS)
    if not rows.runs:
        return None
    return build_workflow_page(name, range_, since_ms, now_ms, rows)


@app.get("/api/workflow-names/{name:path}")
async def get_workflow_page(name: str, range: OverviewRange = "24h") -> WorkflowPage:
    page = await fetch_workflow_page(name, range)
    if page is None:
        raise HTTPException(status_code=404, detail="no runs of this workflow")
    return page


class WorkflowSchedule(BaseModel):
    schedule_id: str
    schedule_name: str
    workflow_name: str
    workflow_class_name: str | None
    schedule: str
    status: str
    last_fired_at: str | None
    automatic_backfill: bool
    cron_timezone: str | None
    queue_name: str | None


def _to_workflow_schedule(r: ScheduleRow) -> WorkflowSchedule:
    return WorkflowSchedule(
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


async def fetch_schedules() -> list[WorkflowSchedule]:
    rows = await db.list_schedules()
    return [_to_workflow_schedule(r) for r in rows]


@app.get("/api/schedules")
async def list_schedules() -> list[WorkflowSchedule]:
    return await fetch_schedules()


class QueuePartition(BaseModel):
    key: str
    enqueued: int
    running: int


class Queue(BaseModel):
    queue_id: str
    name: str
    concurrency: int | None
    worker_concurrency: int | None
    rate_limit_max: int | None
    rate_limit_period_sec: float | None
    # Flags from before DBOS 3, when priorities and partitions were opt-in per
    # queue. Newer apps leave them at whatever they were.
    priority_enabled: bool
    partition_queue: bool
    polling_interval_sec: float
    created_at_epoch_ms: int
    updated_at_epoch_ms: int
    enqueued: int
    running: int
    delayed: int
    # When the longest-waiting enqueued workflow was created.
    oldest_enqueued_epoch_ms: int | None
    # Limits per partition key, on top of the queue-wide ones.
    partition_concurrency: int | None
    partition_worker_concurrency: int | None
    partition_rate_limit_max: int | None
    partition_rate_limit_period_sec: float | None
    # Partition keys with work in them right now.
    partitions: list[QueuePartition]


def _to_queue(r: QueueRow) -> Queue:
    return Queue(
        queue_id=r.queue_id,
        name=r.name,
        concurrency=r.concurrency,
        worker_concurrency=r.worker_concurrency,
        rate_limit_max=r.rate_limit_max,
        rate_limit_period_sec=r.rate_limit_period_sec,
        priority_enabled=r.priority_enabled,
        partition_queue=r.partition_queue,
        polling_interval_sec=r.polling_interval_sec,
        created_at_epoch_ms=r.created_at_epoch_ms,
        updated_at_epoch_ms=r.updated_at_epoch_ms,
        enqueued=r.enqueued,
        running=r.running,
        delayed=r.delayed,
        oldest_enqueued_epoch_ms=r.oldest_enqueued_ms,
        partition_concurrency=r.partition_concurrency,
        partition_worker_concurrency=r.partition_worker_concurrency,
        partition_rate_limit_max=r.partition_rate_limit_max,
        partition_rate_limit_period_sec=r.partition_rate_limit_period_sec,
        partitions=[
            QueuePartition(key=p.key, enqueued=p.enqueued, running=p.running) for p in r.partitions
        ],
    )


async def fetch_queues() -> list[Queue]:
    rows = await db.list_queues()
    return [_to_queue(r) for r in rows]


@app.get("/api/queues")
async def list_queues() -> list[Queue]:
    return await fetch_queues()


class WorkflowAncestor(BaseModel):
    workflow_id: str
    name: str | None
    status: str | None


class NotificationItem(BaseModel):
    message_uuid: str
    destination_uuid: str
    topic: str | None
    consumed: bool
    created_at: datetime
    message: str | None
    serialization: str | None
    message_decoded: str | None
    # Chain from the topmost ancestor down to the destination workflow itself
    # (last entry). Empty when the destination row doesn't exist in
    # dbos.workflow_status.
    destination_ancestors: list[WorkflowAncestor]


def _to_notification_items(result: NotificationsRows) -> list[NotificationItem]:
    ancestors_by_seed: dict[str, list[WorkflowAncestor]] = {}
    for ar in result.ancestors:
        ancestors_by_seed.setdefault(ar.seed_id, []).append(
            WorkflowAncestor(workflow_id=ar.workflow_uuid, name=ar.name, status=ar.status)
        )
    return [
        NotificationItem(
            message_uuid=r.message_uuid,
            destination_uuid=r.destination_uuid,
            topic=r.topic,
            consumed=r.consumed,
            created_at=datetime.fromtimestamp(r.created_at_epoch_ms / 1000, tz=UTC),
            message=r.message,
            serialization=r.serialization,
            message_decoded=decode_dbos_value(r.message, r.serialization),
            destination_ancestors=ancestors_by_seed.get(r.destination_uuid, []),
        )
        for r in result.notifications
    ]


async def fetch_notifications(filters: NotificationFilters) -> list[NotificationItem]:
    result = await db.list_notifications(filters)
    return _to_notification_items(result)


@app.get("/api/notifications")
async def list_notifications(
    consumed: bool | None = None,
    destination_uuid: str | None = None,
    topic: str | None = None,
    limit: int = Query(default=200, ge=1, le=500),
) -> list[NotificationItem]:
    return await fetch_notifications(
        NotificationFilters(
            limit=limit,
            consumed=consumed,
            destination_uuid=destination_uuid,
            topic=topic,
        )
    )


# Wire the WebSocket route before the SPA catch-all below — the catch-all
# `/{full_path:path}` would otherwise match `/ws` first.
_setup_realtime()


# Default to the SPA bundled inside the wheel at dbos_argus/_console/. Override
# with ARGUS_CONSOLE_DIR for dev (point at apps/console/build) or for the
# Docker image which copies the build to /app/console.
_BUNDLED_CONSOLE_DIR = Path(str(files("dbos_argus") / "_console"))
CONSOLE_DIR = Path(os.environ.get("ARGUS_CONSOLE_DIR") or _BUNDLED_CONSOLE_DIR)

if CONSOLE_DIR.is_dir() and (CONSOLE_DIR / "index.html").is_file():
    logger.info("serving console from %s", CONSOLE_DIR)

    @app.get("/{full_path:path}")
    async def console_spa(request: Request, full_path: str) -> FileResponse:
        candidate = (CONSOLE_DIR / full_path).resolve()
        try:
            candidate.relative_to(CONSOLE_DIR.resolve())
        except ValueError as e:
            raise HTTPException(status_code=404) from e
        if candidate.is_file():
            return FileResponse(candidate)
        return FileResponse(CONSOLE_DIR / "index.html")
else:
    logger.info("console static dir not found at %s; skipping SPA mount", CONSOLE_DIR)
