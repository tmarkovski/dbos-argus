"""Aggregates `workflow_status` rows for the overview, in Python.

SQLite has no percentile function and no `FILTER`, so its adapter reads one
light row per run and folds them here. The Postgres adapter does the same work
in SQL. `tests/integration/test_overview.py` runs against both, so the two can't
drift apart unnoticed.
"""

from __future__ import annotations

import math
from collections import defaultdict
from collections.abc import Callable, Hashable, Iterable
from dataclasses import dataclass

from ..workflow_status import ACTIVE_STATUSES, ERROR_STATUSES, EXECUTING_STATUSES
from .rows import (
    NameStatsRow,
    OverviewQuery,
    RunBucketRow,
    RunCellRow,
    RunPointRow,
    RunStatsRow,
    VersionStatsRow,
)


@dataclass(frozen=True)
class Run:
    workflow_uuid: str
    name: str | None
    status: str
    queue_name: str | None
    application_version: str | None
    application_name: str | None
    recovery_attempts: int | None
    created_ms: int
    dispatched_ms: int | None
    completed_ms: int | None
    delay_until_ms: int | None

    @property
    def duration_ms(self) -> int | None:
        if self.completed_ms is None:
            return None
        start = self.dispatched_ms if self.dispatched_ms is not None else self.created_ms
        return max(0, self.completed_ms - start)

    @property
    def wait_ms(self) -> int | None:
        # A restarted run's dispatch time is its latest one, which would count
        # the earlier attempts as waiting.
        if (
            self.queue_name is None
            or self.dispatched_ms is None
            or (self.recovery_attempts or 0) > 1
        ):
            return None
        return max(0, self.dispatched_ms - max(self.created_ms, self.delay_until_ms or 0))


def sample_every(count: int, limit: int) -> int:
    """Keep one run in this many to get from `count` down to `limit`."""
    return max(1, -(-count // limit))


def percentile(values: list[int], q: float) -> float | None:
    """Same interpolation as Postgres' `percentile_cont`. `values` is sorted."""
    if not values:
        return None
    position = q * (len(values) - 1)
    low = int(position)
    high = min(low + 1, len(values) - 1)
    return values[low] + (values[high] - values[low]) * (position - low)


def summarize(runs: Iterable[Run]) -> RunStatsRow:
    counts = dict.fromkeys(("started", "succeeded", "failed", "cancelled", "active"), 0)
    restarted = 0
    durations: list[int] = []
    waits: list[int] = []
    for run in runs:
        counts["started"] += 1
        counts[outcome(run.status)] += 1
        if (run.recovery_attempts or 0) > 1:
            restarted += 1
        if run.status == "SUCCESS" and run.duration_ms is not None:
            durations.append(run.duration_ms)
        if run.wait_ms is not None:
            waits.append(run.wait_ms)
    durations.sort()
    waits.sort()
    return RunStatsRow(
        **counts,
        restarted=restarted,
        duration_p50_ms=percentile(durations, 0.5),
        duration_p95_ms=percentile(durations, 0.95),
        wait_p95_ms=percentile(waits, 0.95),
    )


def outcome(status: str) -> str:
    if status == "SUCCESS":
        return "succeeded"
    if status in ERROR_STATUSES:
        return "failed"
    if status in ACTIVE_STATUSES:
        return "active"
    return "cancelled"


def group_by[K: Hashable](runs: Iterable[Run], key: Callable[[Run], K]) -> dict[K, list[Run]]:
    groups: dict[K, list[Run]] = defaultdict(list)
    for run in runs:
        groups[key(run)].append(run)
    return groups


def slice_index(created_ms: int, query: OverviewQuery) -> int:
    return (created_ms - query.since_ms) // query.slice_ms


def slice_stats(runs: list[Run], query: OverviewQuery) -> list[RunStatsRow]:
    by_slice = group_by(runs, lambda r: slice_index(r.created_ms, query))
    return [summarize(by_slice.get(i, [])) for i in range(query.slices)]


def bucket_starts(query: OverviewQuery) -> range:
    first = query.since_ms // query.bucket_ms * query.bucket_ms
    return range(first, query.until_ms, query.bucket_ms)


def bucket_counts(runs: list[Run], query: OverviewQuery) -> list[RunBucketRow]:
    counts: dict[int, dict[str, int]] = {
        ts: {"succeeded": 0, "failed": 0, "cancelled": 0, "active": 0}
        for ts in bucket_starts(query)
    }
    for run in runs:
        counts[run.created_ms // query.bucket_ms * query.bucket_ms][outcome(run.status)] += 1
    return [RunBucketRow(ts_ms=ts, **c) for ts, c in counts.items()]


def name_stats(runs: list[Run], query: OverviewQuery) -> list[NameStatsRow]:
    by_name = group_by(runs, lambda r: r.name)
    # Name breaks ties so the order holds still between refreshes.
    busiest = sorted(by_name.items(), key=lambda kv: (-len(kv[1]), kv[0] or ""))
    out: list[NameStatsRow] = []
    for name, group in busiest[: query.max_names]:
        started = [0] * query.slices
        failed = [0] * query.slices
        failed_at: list[int] = []
        for run in group:
            i = slice_index(run.created_ms, query)
            started[i] += 1
            if outcome(run.status) == "failed":
                failed[i] += 1
                failed_at.append(run.created_ms)
        out.append(
            NameStatsRow(
                name=name,
                stats=summarize(group),
                last_started_ms=max(r.created_ms for r in group),
                last_failed_ms=max(failed_at, default=None),
                started_trend=started,
                failed_trend=failed,
            )
        )
    return out


def version_stats(runs: list[Run]) -> list[VersionStatsRow]:
    groups = group_by(runs, lambda r: (r.application_version, r.application_name))
    return [
        VersionStatsRow(
            version=version,
            application_name=app,
            started=len(group),
            failed=sum(outcome(r.status) == "failed" for r in group),
            active=sum(outcome(r.status) == "active" for r in group),
        )
        for (version, app), group in groups.items()
    ]


# The duration scale of `duration_cells`: rows of equal height on a log scale, from
# a fifth of a second to a day and a half. Anything outside sits in the end rows.
CELL_ROWS = 34
CELL_MIN_MS = 200
CELL_MAX_MS = 130_000_000


def cell_row(duration_ms: int) -> int:
    position = math.log(max(CELL_MIN_MS, duration_ms) / CELL_MIN_MS)
    return min(CELL_ROWS - 1, int(position / math.log(CELL_MAX_MS / CELL_MIN_MS) * CELL_ROWS))


def duration_cells(runs: Iterable[Run], query: OverviewQuery) -> list[RunCellRow]:
    counts: dict[tuple[int, int, str | None], int] = defaultdict(int)
    for run in runs:
        if outcome(run.status) in ("succeeded", "cancelled") and run.duration_ms is not None:
            bucket = (run.created_ms - query.since_ms) // query.bucket_ms
            counts[bucket, cell_row(run.duration_ms), run.name] += 1
    # Name last and None first, the way Postgres is told to sort them.
    ordered = sorted(counts.items(), key=lambda kv: (kv[0][0], kv[0][1], kv[0][2] or ""))
    return [RunCellRow(bucket, row, name, n) for (bucket, row, name), n in ordered]


def run_points(runs: list[Run], successes: bool, failure_sample: int) -> list[RunPointRow]:
    """Runs to draw one by one: the running ones, failures, and the rest if
    `successes`."""
    points: list[RunPointRow] = []
    failures = 0
    for run in sorted(runs, key=lambda r: (r.created_ms, r.workflow_uuid)):
        kind = outcome(run.status)
        if kind == "active":
            # Queued work has no duration to plot, so it is counted but not drawn.
            if run.status not in EXECUTING_STATUSES:
                continue
        elif kind == "failed":
            failures += 1
            if failures % failure_sample:
                continue
        elif not successes:
            continue
        points.append(
            RunPointRow(
                workflow_uuid=run.workflow_uuid,
                name=run.name,
                status=run.status,
                created_ms=run.created_ms,
                duration_ms=None if kind == "active" else run.duration_ms,
            )
        )
    return points
