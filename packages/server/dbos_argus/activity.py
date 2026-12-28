"""Models and mapping behind `GET /api/activity`: what queues and schedules have
been doing over a window, and what schedules will do next.

DBOS keeps no log of either. Queue history is read off the runs that went through
the queue. Schedule history is the due times its cron expression gives, set
against the runs that carry its name. A due time with no run only means nothing
ran: pausing or editing a schedule leaves no record.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Literal

from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncConnection

from .cron import describe, due_times, previous_due_times
from .db import run_reads
from .db.common import read_application_versions
from .db.rows import ApplicationVersionRow, QueueRow, ScheduleRow
from .db.run_reads import RunRecord, ScheduleHistoryRow, SourceRow
from .db.run_stats import group_by, percentile
from .decoding import call_label
from .live import QueueLimits, latest_version, queue_limits
from .overview import RANGES, OverviewRange

_DAY = 86_400_000
_HISTORY_DAYS = 30
# Newest runs read per window. Past this the window is cut short and says so.
_MAX_QUEUE_RUNS = 20_000
# Bars a row of the chart has room for.
_MAX_BARS = 700
_MAX_DUE = 1500
_RECENT_TIMES = 40
_FAR_FUTURE_MS = 4_000_000_000_000
_HOLDERS_PER_QUEUE = 20
_SLICES = 12
SLOW_WAIT_MS = 10_000
# A run may turn up this long after its due time before the time counts as missed.
_GRACE_MS = 2 * 60_000


class Source(BaseModel):
    kind: Literal["schedule", "workflow", "app"]
    # None for "app": the application enqueued them itself.
    name: str | None
    count: int


class HeldSlot(BaseModel):
    workflow_id: str
    name: str | None
    label: str | None
    partition: str | None
    started_ms: int
    deadline_ms: int | None


class QueueActivity(BaseModel):
    name: str
    limits: QueueLimits | None
    # Runs of the window that a worker has started.
    taken: int
    # (when it could first have started, how long it then waited, index into
    # `names`), oldest first. On a busy queue, the longest wait in each stretch.
    runs: list[tuple[int, int, int]]
    wait_p50_ms: float | None
    wait_p95_ms: float | None
    wait_max_ms: int | None
    # Waited over 10 s: how many, and when the first and the last were queued.
    slow: int
    slow_first_ms: int | None
    slow_last_ms: int | None
    # Most starts within one rate limit period. None without a rate limit.
    busiest_period: int | None
    last_started_ms: int | None
    # In the last 30 days. None when nothing was queued.
    last_used_ms: int | None
    holding: list[HeldSlot]
    sources: list[Source]


class ScheduledRun(BaseModel):
    due_ms: int
    workflow_id: str | None
    # None when nothing ran.
    status: str | None
    duration_ms: int | None


class ScheduleActivity(BaseModel):
    name: str
    workflow_name: str
    cron: str
    # The cron expression in words. None when it is too unusual for that.
    words: str | None
    # None means UTC, as it does to DBOS.
    time_zone: str | None
    active: bool
    queue_name: str | None
    automatic_backfill: bool
    # Within the window, oldest first.
    runs: list[ScheduledRun]
    missed: list[int]
    upcoming: list[int]
    # However far off it is. None while paused.
    next_ms: int | None
    # The last times it was due, whether it ran or not.
    recent: list[ScheduledRun]
    usual_ms: float | None
    # Over the last 30 days.
    history_runs: int
    history_failed: int
    last_failed_ms: int | None


class ActivitySlice(BaseModel):
    peak_waiting: int
    wait_p95_ms: float | None
    taken: int
    scheduled: int


class Deploy(BaseModel):
    version: str
    deployed_ms: int
    is_latest: bool


class Activity(BaseModel):
    range: OverviewRange
    since_ms: int
    until_ms: int
    # How far ahead `upcoming` looks.
    horizon_ms: int
    # Set when there were too many runs to read them all: queue history starts here.
    truncated_ms: int | None
    names: list[str | None]
    wait_p50_ms: float | None
    wait_p95_ms: float | None
    taken: int
    slices: list[ActivitySlice]
    queues: list[QueueActivity]
    schedules: list[ScheduleActivity]
    deploys: list[Deploy]


@dataclass(frozen=True)
class ActivityRows:
    queue_runs: list[RunRecord]
    holders: list[RunRecord]
    labels: Mapping[str, str | None]
    sources: list[SourceRow]
    last_used: Mapping[str, int]
    schedule_runs: list[RunRecord]
    history: Mapping[str, ScheduleHistoryRow]
    versions: list[ApplicationVersionRow]


EMPTY_ACTIVITY_ROWS = ActivityRows([], [], {}, [], {}, [], {}, [])


async def read_activity_rows(
    conn: AsyncConnection, p: str, since_ms: int, now_ms: int
) -> ActivityRows:
    month_ago = now_ms - _HISTORY_DAYS * _DAY
    holders = await run_reads.read_queue_holders(conn, p, _HOLDERS_PER_QUEUE)
    payloads = await run_reads.read_payloads(conn, p, [h.workflow_uuid for h in holders])
    return ActivityRows(
        queue_runs=await run_reads.read_queue_runs(conn, p, since_ms, _MAX_QUEUE_RUNS),
        holders=holders,
        labels={i: call_label(x.inputs, x.serialization) for i, x in payloads.items()},
        sources=await run_reads.read_queue_sources(conn, p, since_ms),
        last_used=await run_reads.read_known_queues(conn, p, month_ago),
        schedule_runs=await run_reads.read_schedule_runs(conn, p, month_ago, _MAX_DUE),
        history=await run_reads.read_schedule_history(conn, p, month_ago),
        versions=await read_application_versions(conn, p),
    )


def scheduled_for(run: RunRecord) -> int | None:
    """The due time a scheduled run was started for, from its ID:
    `sched-<schedule>-<ISO time>`. None for one somebody triggered by hand."""
    prefix = f"sched-{run.schedule_name}-"
    if not run.workflow_uuid.startswith(prefix):
        return None
    try:
        due = datetime.fromisoformat(run.workflow_uuid[len(prefix) :])
    except ValueError:
        return None
    return round((due if due.tzinfo else due.replace(tzinfo=UTC)).timestamp() * 1000)


def _busiest_period(starts: list[int], period_ms: float) -> int:
    starts.sort()
    best = first = 0
    for i, at in enumerate(starts):
        while at - starts[first] >= period_ms:
            first += 1
        best = max(best, i - first + 1)
    return best


def _ready_ms(run: RunRecord) -> int:
    return max(run.created_ms, run.delay_until_ms or 0)


def _bars(
    runs: list[tuple[int, int, int]], since_ms: int, until_ms: int
) -> list[tuple[int, int, int]]:
    """At most `_MAX_BARS`. Bars that would share a pixel hide behind the tallest,
    so that is the one to keep."""
    if len(runs) <= _MAX_BARS:
        return runs
    width = max(1, (until_ms - since_ms) // _MAX_BARS + 1)
    tallest: dict[int, tuple[int, int, int]] = {}
    for r in runs:
        column = (r[0] - since_ms) // width
        if column not in tallest or tallest[column][1] < r[1]:
            tallest[column] = r
    return sorted(tallest.values())


def _peak_waiting(runs: Sequence[RunRecord], since_ms: int, slice_ms: int) -> list[int]:
    """The most runs waiting at once, over all queues, in each slice."""
    events: list[tuple[int, int]] = []
    for r in runs:
        if r.status == "DELAYED":
            continue
        events.append((_ready_ms(r), 1))
        if r.dispatched_ms is not None:
            events.append((max(r.dispatched_ms, _ready_ms(r)), -1))
        elif r.completed_ms is not None:
            events.append((max(r.completed_ms, _ready_ms(r)), -1))
    events.sort()
    peaks = [0] * _SLICES
    depth = at = 0
    for i in range(_SLICES):
        end = since_ms + (i + 1) * slice_ms
        peaks[i] = depth
        while at < len(events) and (events[at][0] < end or i == _SLICES - 1):
            depth += events[at][1]
            peaks[i] = max(peaks[i], depth)
            at += 1
    return peaks


def _queue_activity(
    name: str,
    runs: list[RunRecord],
    limits: QueueLimits | None,
    rows: ActivityRows,
    name_index: dict[str | None, int],
    since_ms: int,
    until_ms: int,
) -> QueueActivity:
    waited = sorted(
        (_ready_ms(r), r.wait_ms, name_index.setdefault(r.name, len(name_index)))
        for r in runs
        if r.wait_ms is not None
    )
    waits = sorted(w for _, w, _ in waited)
    slow = [at for at, w, _ in waited if w >= SLOW_WAIT_MS]
    starts = [r.dispatched_ms for r in runs if r.dispatched_ms is not None]
    period = limits.rate_limit_period_sec if limits else None
    return QueueActivity(
        name=name,
        limits=limits,
        taken=len(starts),
        runs=_bars(waited, since_ms, until_ms),
        wait_p50_ms=percentile(waits, 0.5),
        wait_p95_ms=percentile(waits, 0.95),
        wait_max_ms=waits[-1] if waits else None,
        slow=len(slow),
        slow_first_ms=min(slow, default=None),
        slow_last_ms=max(slow, default=None),
        busiest_period=_busiest_period(starts, period * 1000) if period else None,
        last_started_ms=max(starts, default=None),
        last_used_ms=rows.last_used.get(name),
        holding=[
            HeldSlot(
                workflow_id=h.workflow_uuid,
                name=h.name,
                label=rows.labels.get(h.workflow_uuid),
                partition=h.queue_partition_key,
                started_ms=h.dispatched_ms if h.dispatched_ms is not None else h.created_ms,
                deadline_ms=h.deadline_ms,
            )
            for h in rows.holders
            if h.queue_name == name
        ],
        sources=_sources([s for s in rows.sources if s.queue_name == name]),
    )


def _sources(rows: Sequence[SourceRow]) -> list[Source]:
    counts: dict[tuple[Literal["schedule", "workflow", "app"], str | None], int] = defaultdict(int)
    for s in rows:
        if s.schedule_name is not None:
            counts["schedule", s.schedule_name] += s.count
        elif s.parent_name is not None:
            counts["workflow", s.parent_name] += s.count
        else:
            counts["app", None] += s.count
    return [
        Source(kind=kind, name=name, count=n)
        for (kind, name), n in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0][1] or ""))
    ]


def _due_in_window(s: ScheduleRow, from_ms: int, now_ms: int) -> tuple[int, ...]:
    """The newest ones, when there are too many for all."""
    until_ms = _minute(now_ms)
    due = due_times(s.schedule, s.cron_timezone, _minute(from_ms) - 1, until_ms, _MAX_DUE + 1)
    if len(due) <= _MAX_DUE:
        return due
    return previous_due_times(s.schedule, s.cron_timezone, until_ms, _MAX_DUE)


def _schedule_activity(
    s: ScheduleRow,
    runs: list[RunRecord],
    history: ScheduleHistoryRow | None,
    since_ms: int,
    now_ms: int,
    horizon_ms: int,
) -> ScheduleActivity:
    ran: dict[int, RunRecord] = {}
    by_hand: list[RunRecord] = []
    for r in runs:
        due = scheduled_for(r)
        if due is None:
            by_hand.append(r)
        else:
            ran[due] = r

    # A due time can only be judged from the first known run on: before it the
    # schedule may not have existed, or its runs weren't read.
    judged_from = min(ran, default=now_ms)
    due_in_window = _due_in_window(s, max(since_ms, judged_from), now_ms)
    last_times = previous_due_times(s.schedule, s.cron_timezone, _minute(now_ms), _RECENT_TIMES)
    # What the expression says about the past only holds from the last edit on. A
    # run at a time it doesn't give was started by an earlier version of it, so
    # judge from the first run after that.
    grid = {*due_in_window, *last_times}
    off_grid = [t for t in ran if t >= min(grid, default=now_ms) and t not in grid]
    if off_grid:
        judged_from = min((t for t in ran if t > max(off_grid)), default=now_ms)

    def missed(due: int) -> bool:
        return judged_from <= due < now_ms - _GRACE_MS and due not in ran

    def entry(due: int, r: RunRecord | None) -> ScheduledRun:
        return ScheduledRun(
            due_ms=due,
            workflow_id=r.workflow_uuid if r else None,
            status=r.status if r else None,
            duration_ms=r.duration_ms if r else None,
        )

    recent = sorted({*ran, *(t for t in last_times if missed(t))})[-_RECENT_TIMES:]
    in_window = [entry(t, r) for t, r in ran.items()]
    in_window += [entry(r.created_ms, r) for r in by_hand]
    minute = _minute(now_ms)
    active = s.status == "ACTIVE"
    next_time = due_times(s.schedule, s.cron_timezone, minute, _FAR_FUTURE_MS, 1) if active else ()
    durations = sorted(
        r.duration_ms for r in runs if r.status == "SUCCESS" and r.duration_ms is not None
    )
    return ScheduleActivity(
        name=s.schedule_name,
        workflow_name=s.workflow_name,
        cron=s.schedule,
        words=describe(s.schedule),
        time_zone=s.cron_timezone,
        active=active,
        queue_name=s.queue_name,
        automatic_backfill=s.automatic_backfill,
        runs=sorted((e for e in in_window if e.due_ms >= since_ms), key=lambda e: e.due_ms),
        missed=[t for t in due_in_window if missed(t)],
        upcoming=list(
            due_times(s.schedule, s.cron_timezone, minute, _minute(now_ms + horizon_ms), 400)
            if active
            else ()
        ),
        next_ms=next_time[0] if next_time else None,
        recent=[entry(t, ran.get(t)) for t in recent],
        usual_ms=percentile(durations, 0.5),
        history_runs=history.runs if history else 0,
        history_failed=history.failed if history else 0,
        last_failed_ms=history.last_failed_ms if history else None,
    )


# Whole minutes keep the cron lookups cacheable between refreshes.
def _minute(ms: int) -> int:
    return ms // 60_000 * 60_000


def build_activity(
    range_: OverviewRange,
    since_ms: int,
    now_ms: int,
    rows: ActivityRows,
    queues: Sequence[QueueRow],
    schedules: Sequence[ScheduleRow],
) -> Activity:
    horizon_ms = RANGES[range_].lookback_ms // 4
    slice_ms = (now_ms - since_ms) // _SLICES + 1
    limits = {q.name: queue_limits(q) for q in queues}
    by_queue = group_by(rows.queue_runs, lambda r: r.queue_name)
    names = sorted({*limits, *rows.last_used, *(n for n in by_queue if n is not None)})
    name_index: dict[str | None, int] = {}

    waited = [(_ready_ms(r), r.wait_ms) for r in rows.queue_runs if r.wait_ms is not None]
    all_waits = sorted(w for _, w in waited)
    waits: list[list[int]] = [[] for _ in range(_SLICES)]
    for at, wait in waited:
        waits[min(_SLICES - 1, max(0, (at - since_ms) // slice_ms))].append(wait)
    taken = [0] * _SLICES
    for r in rows.queue_runs:
        if r.dispatched_ms is not None:
            taken[min(_SLICES - 1, max(0, (r.created_ms - since_ms) // slice_ms))] += 1

    by_schedule = group_by(rows.schedule_runs, lambda r: r.schedule_name)
    schedule_rows = [
        _schedule_activity(
            s,
            by_schedule.get(s.schedule_name, []),
            rows.history.get(s.schedule_name),
            since_ms,
            now_ms,
            horizon_ms,
        )
        for s in schedules
    ]
    scheduled = [0] * _SLICES
    for s in schedule_rows:
        for r in s.runs:
            scheduled[min(_SLICES - 1, max(0, (r.due_ms - since_ms) // slice_ms))] += 1

    peaks = _peak_waiting(rows.queue_runs, since_ms, slice_ms)
    truncated = len(rows.queue_runs) >= _MAX_QUEUE_RUNS
    return Activity(
        range=range_,
        since_ms=since_ms,
        until_ms=now_ms,
        horizon_ms=horizon_ms,
        truncated_ms=rows.queue_runs[-1].created_ms if truncated else None,
        wait_p50_ms=percentile(all_waits, 0.5),
        wait_p95_ms=percentile(all_waits, 0.95),
        taken=sum(taken),
        slices=[
            ActivitySlice(
                peak_waiting=peaks[i],
                wait_p95_ms=percentile(sorted(waits[i]), 0.95),
                taken=taken[i],
                scheduled=scheduled[i],
            )
            for i in range(_SLICES)
        ],
        queues=[
            _queue_activity(
                name, by_queue.get(name, []), limits.get(name), rows, name_index, since_ms, now_ms
            )
            for name in names
        ],
        names=list(name_index),
        schedules=schedule_rows,
        deploys=[
            Deploy(
                version=v.version,
                deployed_ms=v.deployed_ms,
                is_latest=latest_version(rows.versions, v.application_name) == v.version,
            )
            for v in reversed(rows.versions)
            if v.deployed_ms >= since_ms
        ],
    )
