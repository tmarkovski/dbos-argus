"""Typed row & filter shapes that the `ArgusDB` adapter exposes.

Adapters return these dataclasses; `main.py` maps them to the public Pydantic
response models. They mirror the columns each endpoint actually needs — the
`*_ms` integers are unix epoch milliseconds (DBOS' native time unit), so
adapters can stay dialect-neutral about timestamp conversion.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from datetime import datetime


@dataclass(frozen=True)
class WorkflowFilters:
    limit: int = 50
    q: str | None = None
    started_after_ms: int | None = None
    started_before_ms: int | None = None
    statuses: list[str] | None = None
    queue_name: str | None = None
    # Exact matches, unlike `q`: what a dashboard row links to.
    name: str | None = None
    version: str | None = None
    hide_scheduled: bool = False
    grouped: bool = True


@dataclass(frozen=True)
class NotificationFilters:
    limit: int = 200
    consumed: bool | None = None
    destination_uuid: str | None = None
    topic: str | None = None


@dataclass(frozen=True)
class WorkflowListRow:
    workflow_uuid: str
    parent_workflow_id: str | None
    name: str | None
    status: str | None
    queue_name: str | None
    executor_id: str | None
    priority: int | None
    application_version: str | None
    created_ms: int
    started_ms: int
    updated_ms: int
    # Wall-clock completion time (workflow_status.completed_at). None while the
    # workflow is still running/enqueued, or null on rows DBOS wrote before it
    # stamped completions.
    completed_ms: int | None
    depth: int
    op_count: int


@dataclass(frozen=True)
class WorkflowFamilyRow:
    workflow_uuid: str
    parent_workflow_id: str | None
    name: str | None
    status: str | None
    queue_name: str | None
    executor_id: str | None
    schedule_name: str | None
    attributes: object | None
    recovery_attempts: int | None
    workflow_timeout_ms: int | None
    # Set when a worker starts the workflow, so a queued one with a timeout has
    # no deadline yet.
    deadline_ms: int | None
    # Earliest dequeue time of a workflow enqueued with a delay or debounced.
    delay_until_ms: int | None
    application_version: str | None
    priority: int | None
    deduplication_id: str | None
    queue_partition_key: str | None
    # The workflow this one was forked from. Unrelated to `parent_workflow_id`:
    # a fork is a second attempt, not a child.
    forked_from: str | None
    authenticated_user: str | None
    assumed_role: str | None
    class_name: str | None
    config_name: str | None
    has_input: bool
    has_output: bool
    has_error: bool
    created_ms: int
    # Falls back to created_ms, so it is never None. `dispatched_ms` is the raw
    # column: None until a worker picks the workflow up.
    started_ms: int
    dispatched_ms: int | None
    updated_ms: int
    # Wall-clock completion time (workflow_status.completed_at); None until the
    # workflow reaches a terminal state.
    completed_ms: int | None
    depth: int


@dataclass(frozen=True)
class StepRow:
    workflow_uuid: str
    function_id: int
    function_name: str | None
    has_output: bool
    has_error: bool
    child_workflow_id: str | None
    started_at_epoch_ms: int | None
    completed_at_epoch_ms: int | None
    event_key: str | None
    # Raw `output` for `DBOS.sleep` rows — main.py turns it into the
    # originally-requested duration. Always None for non-sleep rows.
    sleep_output_raw: str | None


@dataclass(frozen=True)
class EventRow:
    workflow_uuid: str
    key: str
    current_value: str
    current_serialization: str | None
    function_id: int | None
    history_value: str | None
    history_serialization: str | None
    completed_at_epoch_ms: int | None


@dataclass(frozen=True)
class StreamRow:
    """One stream (a workflow + key), summarized. Values are read separately."""

    workflow_uuid: str
    key: str
    # Values written, not counting the marker that closes the stream.
    entries: int
    closed: bool


@dataclass(frozen=True)
class StreamValueRow:
    offset: int
    value: str
    serialization: str | None
    function_id: int
    written_ms: int | None


@dataclass(frozen=True)
class ForkRow:
    workflow_uuid: str
    forked_from: str
    status: str | None
    created_ms: int


@dataclass(frozen=True)
class WorkflowDetailRows:
    family: list[WorkflowFamilyRow]
    steps: list[StepRow]
    events: list[EventRow]
    streams: list[StreamRow] = field(default_factory=list)
    # Forks of any workflow in the family, newest first.
    forks: list[ForkRow] = field(default_factory=list)


@dataclass(frozen=True)
class InputRow:
    inputs: str | None
    serialization: str | None


@dataclass(frozen=True)
class ResultRow:
    output: str | None
    error: str | None
    serialization: str | None


@dataclass(frozen=True)
class StatsRow:
    total: int
    in_flight: int
    enqueued: int
    failed_recent: int
    pending_notifications: int
    active_schedules: int
    total_queues: int


@dataclass(frozen=True)
class ThroughputRow:
    ts: datetime
    succeeded: int
    errored: int
    running: int


@dataclass(frozen=True)
class ScheduleRow:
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


@dataclass(frozen=True)
class QueueRow:
    queue_id: str
    name: str
    concurrency: int | None
    worker_concurrency: int | None
    rate_limit_max: int | None
    rate_limit_period_sec: float | None
    priority_enabled: bool
    partition_queue: bool
    polling_interval_sec: float
    created_at_epoch_ms: int
    updated_at_epoch_ms: int
    # Live counts joined from workflow_status — workflows currently sitting in
    # this queue waiting for a worker (ENQUEUED) and ones a worker has picked
    # up but hasn't finished (PENDING). The link is by name (workflow_status
    # carries no FK to queues), so a count can refer to a queue_name that
    # doesn't appear in `dbos.queues` if no worker has registered it; those
    # rows are dropped by the inner join in the SQL.
    enqueued: int
    running: int
    delayed: int
    # When the longest-waiting ENQUEUED workflow was created.
    oldest_enqueued_ms: int | None
    # Limits applied to each partition key separately, on top of the queue-wide
    # ones above.
    partition_concurrency: int | None
    partition_worker_concurrency: int | None
    partition_rate_limit_max: int | None
    partition_rate_limit_period_sec: float | None
    # Live depth per partition key. Empty for queues that don't partition.
    partitions: list[QueuePartitionRow] = field(default_factory=list)


@dataclass(frozen=True)
class QueuePartitionRow:
    key: str
    enqueued: int
    running: int


@dataclass(frozen=True)
class NotificationRow:
    message_uuid: str
    destination_uuid: str
    topic: str | None
    consumed: bool
    created_at_epoch_ms: int
    message: str | None
    serialization: str | None


@dataclass(frozen=True)
class AncestorRow:
    seed_id: str
    workflow_uuid: str
    name: str | None
    status: str | None
    lvl: int


@dataclass(frozen=True)
class NotificationsRows:
    notifications: list[NotificationRow]
    ancestors: list[AncestorRow]


@dataclass(frozen=True)
class OverviewQuery:
    """What `get_overview` aggregates. A run belongs to the window its
    `created_at` falls in; `until_ms` is exclusive."""

    since_ms: int
    until_ms: int
    bucket_ms: int
    # Equal slices of the window behind every sparkline.
    slices: int
    max_names: int
    max_points: int
    max_failures: int

    @property
    def previous_since_ms(self) -> int:
        """Start of the equally long window before this one."""
        return self.since_ms - (self.until_ms - self.since_ms)

    @property
    def slice_ms(self) -> int:
        # Rounded up, so the last run in the window can't land past the last slice.
        return -(-(self.until_ms - self.since_ms) // self.slices)


@dataclass(frozen=True)
class RunStatsRow:
    """Outcome counts and timings for one group of runs.

    Durations cover successful runs only: a run that fails fast would otherwise
    read as the app getting quicker. Waits cover runs that went through a queue,
    from the moment they could have been dequeued."""

    started: int = 0
    succeeded: int = 0
    failed: int = 0
    cancelled: int = 0
    active: int = 0
    # Runs a worker had to start more than once.
    restarted: int = 0
    duration_p50_ms: float | None = None
    duration_p95_ms: float | None = None
    wait_p95_ms: float | None = None


@dataclass(frozen=True)
class RunBucketRow:
    ts_ms: int
    succeeded: int
    failed: int
    cancelled: int
    active: int


@dataclass(frozen=True)
class NameStatsRow:
    name: str | None
    stats: RunStatsRow
    last_started_ms: int
    last_failed_ms: int | None
    # One entry per slice.
    started_trend: list[int]
    failed_trend: list[int]


@dataclass(frozen=True)
class VersionStatsRow:
    version: str | None
    application_name: str | None
    started: int
    failed: int
    active: int


@dataclass(frozen=True)
class RunPointRow:
    workflow_uuid: str
    name: str | None
    status: str
    created_ms: int
    # None while the run is still going.
    duration_ms: int | None


@dataclass(frozen=True)
class FailureRow:
    workflow_uuid: str
    name: str | None
    status: str
    created_ms: int
    error: str | None
    serialization: str | None


@dataclass(frozen=True)
class ApplicationVersionRow:
    version: str
    application_name: str | None
    deployed_ms: int


@dataclass(frozen=True)
class RunCellRow:
    """Successful runs of one workflow that started in the same time bucket and
    took about as long."""

    bucket: int
    row: int
    name: str | None
    count: int


@dataclass(frozen=True)
class OverviewRows:
    current: RunStatsRow
    previous: RunStatsRow
    slices: list[RunStatsRow]
    buckets: list[RunBucketRow]
    names: list[NameStatsRow]
    versions: list[VersionStatsRow]
    points: list[RunPointRow]
    # 1 = every failure is in `points`; n = one in n.
    failure_sample: int
    # Successful runs, when there are too many for a point each. Else empty.
    cells: list[RunCellRow]
    failures: list[FailureRow]
    application_versions: list[ApplicationVersionRow]


def normalize_json_value(value: object | None) -> object | None:
    if not isinstance(value, str):
        return value
    try:
        return json.loads(value)
    except json.JSONDecodeError:
        return value
