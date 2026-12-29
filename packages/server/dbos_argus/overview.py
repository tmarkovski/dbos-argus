"""Models and mapping behind `GET /api/overview`: how the application has been
doing over a window of time.

What it is doing right now is `live`'s business. The two are separate because they
cost differently: live reads only unfinished runs, through partial indexes, and can
be polled often, while the overview scans every run in the window.

Timestamps are epoch milliseconds here (not ISO strings as in the rest of the
API): these payloads are mostly numbers a chart plots directly.
"""

from __future__ import annotations

import re
from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal

from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncConnection

from .db import run_reads
from .db.rows import (
    ApplicationVersionRow,
    FailureRow,
    OverviewQuery,
    OverviewRows,
    RunStatsRow,
    VersionStatsRow,
)
from .db.run_reads import MessageRow, PayloadRow, RerunRow, RunRecord
from .db.run_stats import CELL_MAX_MS, CELL_MIN_MS, CELL_ROWS
from .decoding import call_label, summarize_dbos_error, value_label
from .live import latest_version

OverviewRange = Literal["1h", "24h", "7d", "30d"]

_MINUTE = 60_000
_HOUR = 60 * _MINUTE
_DAY = 24 * _HOUR


@dataclass(frozen=True)
class RangeSpec:
    lookback_ms: int
    # Sized to give 48-60 columns, whatever the range.
    bucket_ms: int
    # How often the realtime channel may re-run the aggregates. A month of runs
    # is expensive to scan and barely moves in a few seconds.
    refresh_ms: int


RANGES: dict[OverviewRange, RangeSpec] = {
    "1h": RangeSpec(_HOUR, _MINUTE, 5_000),
    "24h": RangeSpec(_DAY, 30 * _MINUTE, 10_000),
    "7d": RangeSpec(7 * _DAY, 3 * _HOUR, 30_000),
    "30d": RangeSpec(30 * _DAY, 12 * _HOUR, 60_000),
}

SPARKLINE_POINTS = 12
_MAX_NAMES = 200
# Finished runs are drawn one by one up to here, and as shaded cells beyond.
_MAX_POINTS = 2000
_MAX_FAILURES = 500
_MAX_FAILURE_GROUPS = 20


def range_since_ms(range_: OverviewRange, now_ms: int) -> int:
    """Where a range starts, on every screen, so that a number and the page it leads to
    agree. That is on a bucket boundary: a first column that covers only part of a
    bucket would always look like a dip."""
    spec = RANGES[range_]
    return ((now_ms - spec.lookback_ms) // spec.bucket_ms + 1) * spec.bucket_ms


def overview_query(range_: OverviewRange, now_ms: int) -> OverviewQuery:
    spec = RANGES[range_]
    return OverviewQuery(
        since_ms=range_since_ms(range_, now_ms),
        until_ms=now_ms,
        bucket_ms=spec.bucket_ms,
        slices=SPARKLINE_POINTS,
        max_names=_MAX_NAMES,
        max_points=_MAX_POINTS,
        max_failures=_MAX_FAILURES,
    )


class RunStats(BaseModel):
    started: int
    succeeded: int
    failed: int
    cancelled: int
    active: int
    # Runs a worker had to start more than once, i.e. recovered after a crash.
    restarted: int
    # Successful runs only.
    duration_p50_ms: float | None
    duration_p95_ms: float | None
    # Time from "could have been dequeued" to "was". Queued runs only.
    wait_p95_ms: float | None


class RunBucket(BaseModel):
    ts_ms: int
    succeeded: int
    failed: int
    cancelled: int
    active: int


class NameStats(BaseModel):
    name: str | None
    stats: RunStats
    last_started_ms: int
    last_failed_ms: int | None
    started_trend: list[int]
    failed_trend: list[int]


class AppVersion(BaseModel):
    version: str
    application_name: str | None
    # None for a version seen on workflows but absent from application_versions.
    deployed_ms: int | None
    is_latest: bool
    started: int
    failed: int
    active: int


class FailureGroup(BaseModel):
    workflow_name: str | None
    status: str
    error_type: str | None
    message: str | None
    count: int
    first_ms: int
    last_ms: int
    last_workflow_id: str
    trend: list[int]


class RunField(BaseModel):
    """What the chart of individual runs is drawn from.

    `points` rows are (workflow_id, index into `names`, status, created_ms,
    duration_ms or null while running). Tuples rather than objects because there
    are thousands of them in every push.

    When there are too many successful runs to tell apart, they come as `cells`
    instead: (time bucket, duration row, index into `names`, how many runs). The
    rows split the span from `cell_min_ms` to `cell_max_ms` evenly on a log scale.
    Failed and running ones keep a point each."""

    names: list[str | None]
    points: list[tuple[str, int, str, int, int | None]]
    # 1 = every failure is here; n = one in n.
    failure_sample: int
    cells: list[tuple[int, int, int, int]]
    cell_rows: int = CELL_ROWS
    cell_min_ms: int = CELL_MIN_MS
    cell_max_ms: int = CELL_MAX_MS


class OverviewMessage(BaseModel):
    """A message nobody has read, and the run it was sent to."""

    topic: str | None
    text: str | None
    created_ms: int
    workflow_id: str
    name: str | None
    label: str | None
    status: str
    completed_ms: int | None
    # The latest run forked from it.
    rerun_id: str | None


class Overview(BaseModel):
    range: OverviewRange
    since_ms: int
    until_ms: int
    bucket_ms: int
    current: RunStats
    # The equally long window right before this one.
    previous: RunStats
    slices: list[RunStats]
    buckets: list[RunBucket]
    names: list[NameStats]
    versions: list[AppVersion]
    runs: RunField
    failures: list[FailureGroup]
    # Failures the groups were built from: the newest ones, when capped.
    failures_grouped: int
    # Sent in this window, or to a run that is still going. Newest first.
    unread: list[OverviewMessage]


_UNREAD_LIMIT = 100


@dataclass(frozen=True)
class UnreadRow:
    message: MessageRow
    run: RunRecord
    payload: PayloadRow | None
    rerun: RerunRow | None


async def read_unread(conn: AsyncConnection, p: str, since_ms: int) -> list[UnreadRow]:
    messages = await run_reads.read_unread_messages(conn, p, since_ms, _UNREAD_LIMIT)
    ids = sorted({m.workflow_uuid for m in messages})
    runs = {r.workflow_uuid: r for r in await run_reads.read_runs_by_id(conn, p, ids)}
    payloads = await run_reads.read_payloads(conn, p, ids)
    reruns = await run_reads.read_reruns(conn, p, ids)
    return [
        UnreadRow(
            m,
            runs[m.workflow_uuid],
            payloads.get(m.workflow_uuid),
            reruns.get(m.workflow_uuid),
        )
        for m in messages
        if m.workflow_uuid in runs
    ]


def _message(row: UnreadRow) -> OverviewMessage:
    m, run, payload = row.message, row.run, row.payload
    return OverviewMessage(
        topic=m.topic,
        text=value_label(m.message, m.serialization),
        created_ms=m.created_ms,
        workflow_id=run.workflow_uuid,
        name=run.name,
        label=call_label(payload.inputs, payload.serialization) if payload else None,
        status=run.status,
        completed_ms=run.completed_ms,
        rerun_id=row.rerun.workflow_uuid if row.rerun else None,
    )


def build_overview(
    range_: OverviewRange, query: OverviewQuery, rows: OverviewRows, unread: Sequence[UnreadRow]
) -> Overview:
    name_index: dict[str | None, int] = {}
    points = [
        (
            p.workflow_uuid,
            name_index.setdefault(p.name, len(name_index)),
            p.status,
            p.created_ms,
            p.duration_ms,
        )
        for p in rows.points
    ]
    cells = [
        (c.bucket, c.row, name_index.setdefault(c.name, len(name_index)), c.count)
        for c in rows.cells
    ]
    return Overview(
        range=range_,
        since_ms=query.since_ms,
        until_ms=query.until_ms,
        bucket_ms=query.bucket_ms,
        current=to_run_stats(rows.current),
        previous=to_run_stats(rows.previous),
        slices=[to_run_stats(s) for s in rows.slices],
        buckets=[
            RunBucket(
                ts_ms=b.ts_ms,
                succeeded=b.succeeded,
                failed=b.failed,
                cancelled=b.cancelled,
                active=b.active,
            )
            for b in rows.buckets
        ],
        names=[
            NameStats(
                name=n.name,
                stats=to_run_stats(n.stats),
                last_started_ms=n.last_started_ms,
                last_failed_ms=n.last_failed_ms,
                started_trend=n.started_trend,
                failed_trend=n.failed_trend,
            )
            for n in rows.names
        ],
        versions=merge_versions(rows.application_versions, rows.versions, query.since_ms),
        runs=RunField(
            names=list(name_index),
            points=points,
            failure_sample=rows.failure_sample,
            cells=cells,
        ),
        failures=group_failures(rows.failures, query),
        failures_grouped=len(rows.failures),
        unread=[_message(u) for u in unread],
    )


def to_run_stats(r: RunStatsRow) -> RunStats:
    return RunStats(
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


def merge_versions(
    registered: Sequence[ApplicationVersionRow],
    stats: Sequence[VersionStatsRow],
    since_ms: int,
) -> list[AppVersion]:
    """Versions worth showing for a window, newest first: ones deployed or used
    in it, plus the current one."""
    unmatched = {(s.version, s.application_name): s for s in stats if s.version is not None}
    out: list[AppVersion] = []
    for r in registered:
        # Older rows on either side may carry no application name.
        s = unmatched.pop((r.version, r.application_name), None) or unmatched.pop(
            (r.version, None), None
        )
        is_latest = latest_version(registered, r.application_name) == r.version
        if s is None and r.deployed_ms < since_ms and not is_latest:
            continue
        out.append(
            AppVersion(
                version=r.version,
                application_name=r.application_name,
                deployed_ms=r.deployed_ms,
                is_latest=is_latest,
                started=s.started if s else 0,
                failed=s.failed if s else 0,
                active=s.active if s else 0,
            )
        )
    out.extend(
        AppVersion(
            version=s.version,
            application_name=s.application_name,
            deployed_ms=None,
            is_latest=False,
            started=s.started,
            failed=s.failed,
            active=s.active,
        )
        for s in unmatched.values()
    )
    return out


# Parts of an error message that change from run to run: ids, addresses, quoted
# values, numbers. Blanked out so "order 4a980b15 not found" and "order 81 not found"
# group. A name keeps its letters, so "db1 is down" and "cache1 is down" don't.
_VARIABLE_PART = re.compile(
    r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"
    r"|'[^']*'"
    r'|"[^"]*"'
    r"|(?<![\w.+-])[\w.+-]+@[\w-]+(?:\.[\w-]+)+"
    r"|(?<![0-9a-z])(?=[a-f]*\d)[0-9a-f]{6,}(?![0-9a-z])"
    r"|(?<![0-9a-z])[a-z]*\d+(?:[.,]\d+)*[a-z][0-9a-z]*"
    r"|\d+(?:[.,]\d+)*",
    re.IGNORECASE,
)


def error_signature(message: str | None) -> str:
    """What two errors have in common when they are the same problem."""
    return _VARIABLE_PART.sub("…", (message or "")[:1000])[:200]


def group_failures(rows: Sequence[FailureRow], query: OverviewQuery) -> list[FailureGroup]:
    """Failures that look like the same problem, most frequent first. `rows` is
    newest first, so each group's message is its latest one."""
    groups: dict[tuple[str | None, ...], list[FailureRow]] = defaultdict(list)
    errors: dict[tuple[str | None, ...], tuple[str | None, str | None]] = {}
    for row in rows:
        error = summarize_dbos_error(row.error, row.serialization)
        key = (row.name, row.status, error.type, error_signature(error.message))
        groups[key].append(row)
        errors.setdefault(key, (error.type, error.message))

    out: list[FailureGroup] = []
    for key, members in groups.items():
        trend = [0] * query.slices
        for m in members:
            trend[(m.created_ms - query.since_ms) // query.slice_ms] += 1
        error_type, message = errors[key]
        out.append(
            FailureGroup(
                workflow_name=members[0].name,
                status=members[0].status,
                error_type=error_type,
                message=message,
                count=len(members),
                first_ms=members[-1].created_ms,
                last_ms=members[0].created_ms,
                last_workflow_id=members[0].workflow_uuid,
                trend=trend,
            )
        )
    out.sort(key=lambda g: (-g.count, -g.last_ms))
    return out[:_MAX_FAILURE_GROUPS]
