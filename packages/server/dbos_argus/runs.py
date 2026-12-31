"""Models and mapping behind `GET /api/runs`: runs nobody else started, with what
they were called with, what they did over time, and how they ended.

Runs that are alike stand on one line with a count: queued ones of one workflow,
failures with one error, runs of one schedule.
"""

from __future__ import annotations

import json
from collections import defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Literal

from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncConnection

from .db import run_reads
from .db.common import read_application_names, read_application_versions
from .db.rows import ApplicationVersionRow, StepRow
from .db.run_reads import (
    MessageRow,
    PayloadRow,
    QueuedRecord,
    RerunRow,
    RunRecord,
    RunScope,
)
from .db.run_stats import group_by, percentile
from .decoding import call_label, summarize_dbos_error, value_label
from .live import last_own_step, latest_version
from .overview import OverviewRange, error_signature
from .phases import RunTimes, Segment, Wait, current_wait, run_phases, run_shape
from .usual import Usual, UsualTimes
from .workflow_status import ACTIVE_STATUSES, ERROR_STATUSES, EXECUTING_STATUSES

_EXECUTING_LIMIT = 200
_QUEUED_PER_KIND = 20
_FAILED_LIMIT = 1000
_FAILED_PER_GROUP = 20
_FINISHED_LIMIT = 100
_SCHEDULED_LIMIT = 5000
_UNREAD_LIMIT = 200
# Newest runs a search reads the arguments of.
_SEARCH_LIMIT = 4000
_MATCH_LIMIT = 300
# Marks a strip of the last day has room for.
_MAX_TIMES = 400


class RunRow(BaseModel):
    workflow_id: str
    name: str | None
    label: str | None
    status: str
    user: str | None
    queue_name: str | None
    partition: str | None
    priority: int | None
    version: str | None
    application_name: str | None
    created_ms: int
    started_ms: int | None
    completed_ms: int | None
    delay_until_ms: int | None
    deadline_ms: int | None
    attempts: int
    shape: list[Segment]
    last_step: str | None
    wait: Wait | None
    # What it returned, or how it failed. None while unfinished.
    outcome: str | None
    error_type: str | None
    unread: int
    # The latest run forked from it.
    rerun_id: str | None
    # The message a search found, when nothing else about the run matched.
    matched_message: str | None = None


class PartitionCount(BaseModel):
    key: str | None
    count: int


class RunFold(BaseModel):
    # The same for the same kind of runs from one reading to the next.
    key: str
    kind: Literal["queued", "delayed", "failed", "scheduled"]
    name: str | None
    count: int
    queue_name: str | None
    partitions: list[PartitionCount]
    schedule_name: str | None
    versions: list[str | None]
    latest_version: str | None
    # Of the latest one, for failures.
    outcome: str | None
    error_type: str | None
    first_ms: int
    last_ms: int
    next_ms: int | None
    # When they started, newest first.
    times: list[int]
    duration_p50_ms: float | None
    failed: int
    # The first few, or none for a schedule.
    runs: list[RunRow]


class RunSection(BaseModel):
    count: int
    # How many runs the rows below stand for.
    shown: int
    runs: list[RunRow]
    folds: list[RunFold]


class UnreadMessage(BaseModel):
    message_id: str
    topic: str | None
    text: str | None
    created_ms: int
    run: RunRow


class RunList(BaseModel):
    range: OverviewRange
    since_ms: int
    unfinished: RunSection
    failed: RunSection
    finished: RunSection
    unread: list[UnreadMessage]
    versions: list[str]
    # Every application sharing the database, whichever one the list is about.
    applications: list[str]
    deploys: list[tuple[str, int]]
    # Workflow name -> how long it usually takes, for the unfinished ones.
    usual: dict[str, Usual]
    # Set when a search couldn't look at every run: it went back to here.
    searched_since_ms: int | None = None


@dataclass(frozen=True)
class RunListRows:
    counts: Mapping[str, int] = field(default_factory=dict)
    executing: list[RunRecord] = field(default_factory=list)
    queued: list[QueuedRecord] = field(default_factory=list)
    failed: list[RunRecord] = field(default_factory=list)
    finished: list[RunRecord] = field(default_factory=list)
    scheduled: list[RunRecord] = field(default_factory=list)
    unread: list[MessageRow] = field(default_factory=list)
    # Runs that unread messages went to, wherever they are.
    addressed: list[RunRecord] = field(default_factory=list)
    payloads: Mapping[str, PayloadRow] = field(default_factory=dict)
    steps: Mapping[str, list[StepRow]] = field(default_factory=dict)
    child_starts: Mapping[str, int | None] = field(default_factory=dict)
    messages: list[MessageRow] = field(default_factory=list)
    reruns: Mapping[str, RerunRow] = field(default_factory=dict)
    versions: list[ApplicationVersionRow] = field(default_factory=list)
    applications: list[str] = field(default_factory=list)
    matched_messages: Mapping[str, str] = field(default_factory=dict)
    searched_since_ms: int | None = None


def child_ids(steps: Mapping[str, list[StepRow]]) -> list[str]:
    return sorted(
        {
            s.child_workflow_id
            for own in steps.values()
            for s in own
            if s.function_name == "DBOS.getResult" and s.child_workflow_id
        }
    )


async def read_run_list(
    conn: AsyncConnection, p: str, scope: RunScope, since_ms: int, finished_limit: int
) -> RunListRows:
    counts = await run_reads.read_top_level_counts(conn, p, scope, since_ms)
    executing = await run_reads.read_executing(conn, p, scope, _EXECUTING_LIMIT)
    queued = await run_reads.read_queued(conn, p, scope, _QUEUED_PER_KIND)
    failed = await run_reads.read_failed(conn, p, scope, since_ms, _FAILED_LIMIT)
    finished = await run_reads.read_finished(conn, p, scope, since_ms, False, finished_limit)
    scheduled = await run_reads.read_finished(conn, p, scope, since_ms, True, _SCHEDULED_LIMIT)
    return await _read_details(
        conn,
        p,
        since_ms,
        RunListRows(
            counts=counts,
            executing=executing,
            queued=queued,
            failed=failed,
            finished=finished,
            scheduled=scheduled,
        ),
    )


async def _read_details(
    conn: AsyncConnection, p: str, since_ms: int, rows: RunListRows
) -> RunListRows:
    """Fill in what the listed runs were called with, did, and were sent."""
    unread = await run_reads.read_unread_messages(conn, p, since_ms, _UNREAD_LIMIT)
    addressed = await run_reads.read_runs_by_id(conn, p, sorted({m.workflow_uuid for m in unread}))
    # Every failure is grouped by its error, but only the first few of a group are
    # ever shown, so their steps can wait until the groups are known.
    drawn = [
        *rows.executing,
        *(q.run for q in rows.queued),
        *rows.failed[: _FINISHED_LIMIT * 3],
        *rows.finished,
    ]
    ids = list({r.workflow_uuid for r in drawn})
    stepping = [r.workflow_uuid for r in {*drawn} if r.status not in ("ENQUEUED", "DELAYED")]
    steps = await run_reads.read_steps(conn, p, stepping)
    payload_ids = {
        *ids,
        *(r.workflow_uuid for r in rows.failed),
        *(a.workflow_uuid for a in addressed),
    }
    return RunListRows(
        counts=rows.counts,
        executing=rows.executing,
        queued=rows.queued,
        failed=rows.failed,
        finished=rows.finished,
        scheduled=rows.scheduled,
        unread=unread,
        addressed=addressed,
        payloads=await run_reads.read_payloads(conn, p, sorted(payload_ids)),
        steps=steps,
        child_starts=await run_reads.read_start_times(conn, p, child_ids(steps)),
        messages=await run_reads.read_messages_to(conn, p, ids),
        reruns=await run_reads.read_reruns(
            conn,
            p,
            [r.workflow_uuid for r in [*rows.failed, *addressed] if r.status in ERROR_STATUSES],
        ),
        versions=await read_application_versions(conn, p),
        applications=await read_application_names(conn, p),
        matched_messages=rows.matched_messages,
        searched_since_ms=rows.searched_since_ms,
    )


async def search_runs(
    conn: AsyncConnection, p: str, scope: RunScope, since_ms: int, query: str
) -> RunListRows:
    """Runs with `query` in their ID, name, arguments, user, error, result, queue,
    partition or messages. DBOS stores payloads encoded, so they are decoded and
    searched here rather than in SQL."""
    needle = query.casefold()
    candidates = await run_reads.read_searchable(conn, p, scope, since_ms, _SEARCH_LIMIT)
    # An ID somebody pasted is looked up wherever it is.
    exact = await run_reads.read_runs_by_id(conn, p, [query])
    known = {r.workflow_uuid for r in candidates}
    candidates += [r for r in exact if r.workflow_uuid not in known]

    ids = [r.workflow_uuid for r in candidates]
    said: dict[str, list[str]] = defaultdict(list)
    for m in await run_reads.read_messages_to(conn, p, ids):
        said[m.workflow_uuid].append(
            f"{m.topic or ''} {value_label(m.message, m.serialization) or ''}".strip()
        )
    payloads = await run_reads.read_payloads(conn, p, ids)

    def says(r: RunRecord) -> bool:
        own = (
            r.workflow_uuid, r.name, r.user, r.queue_name, r.queue_partition_key,
            r.application_version, r.schedule_name,
        )  # fmt: skip
        if any(needle in v.casefold() for v in own if v):
            return True
        x = payloads.get(r.workflow_uuid)
        if x is None:
            return False
        if needle in (call_label(x.inputs, x.serialization) or "").casefold():
            return True
        if x.error is not None:
            error = summarize_dbos_error(x.error, x.serialization)
            return needle in f"{error.type or ''} {error.message or ''}".casefold()
        return needle in (value_label(x.output, x.serialization) or "").casefold()

    matches: list[RunRecord] = []
    via_message: dict[str, str] = {}
    for r in candidates:
        if says(r):
            matches.append(r)
        elif heard := next((t for t in said[r.workflow_uuid] if needle in t.casefold()), None):
            matches.append(r)
            via_message[r.workflow_uuid] = heard

    counts: dict[str, int] = defaultdict(int)
    for r in matches:
        counts[r.status] += 1
    matches = matches[:_MATCH_LIMIT]
    executing = [r for r in matches if r.status in EXECUTING_STATUSES]
    executing.sort(key=lambda r: r.dispatched_ms or r.created_ms)
    waiting = [r for r in matches if r.status in ("ENQUEUED", "DELAYED")]
    waiting.sort(key=lambda r: (r.priority or 0, r.created_ms))
    kinds = group_by(
        waiting,
        lambda r: (r.status, r.queue_name, r.queue_partition_key, r.name, r.application_version),
    )
    cut_short = len(ids) >= _SEARCH_LIMIT
    return await _read_details(
        conn,
        p,
        since_ms,
        RunListRows(
            counts=counts,
            executing=executing,
            queued=[
                QueuedRecord(r, len(members), min(m.created_ms for m in members))
                for members in kinds.values()
                for r in members
            ],
            failed=[r for r in matches if r.status in ERROR_STATUSES],
            # A search result is worth seeing one by one, scheduled or not.
            finished=[r for r in matches if r.status in ("SUCCESS", "CANCELLED")],
            matched_messages=via_message,
            searched_since_ms=candidates[_SEARCH_LIMIT - 1].created_ms if cut_short else None,
        ),
    )


def _fold_key(*parts: str | None) -> str:
    return json.dumps(parts, ensure_ascii=False)


class _Builder:
    def __init__(self, rows: RunListRows, now_ms: int) -> None:
        self._rows = rows
        self._now_ms = now_ms
        self._unread: dict[str, int] = defaultdict(int)
        for m in rows.messages:
            self._unread[m.workflow_uuid] += not m.consumed

    def error(self, r: RunRecord) -> tuple[str | None, str | None]:
        x = self._rows.payloads.get(r.workflow_uuid)
        if x is None or x.error is None:
            return None, None
        error = summarize_dbos_error(x.error, x.serialization)
        return error.type, error.message

    def row(self, r: RunRecord) -> RunRow:
        x = self._rows.payloads.get(r.workflow_uuid)
        steps = self._rows.steps.get(r.workflow_uuid, [])
        rerun = self._rows.reruns.get(r.workflow_uuid)
        active = r.status in ACTIVE_STATUSES
        done = last_own_step(steps)
        phases = run_phases(
            RunTimes(r.status, r.created_ms, r.dispatched_ms, r.completed_ms),
            steps,
            self._rows.child_starts,
            self._now_ms,
        )
        error_type, message = self.error(r) if r.status in ERROR_STATUSES else (None, None)
        outcome = message
        if r.status == "SUCCESS" and x is not None:
            outcome = value_label(x.output, x.serialization)
        return RunRow(
            workflow_id=r.workflow_uuid,
            name=r.name,
            label=call_label(x.inputs, x.serialization) if x else None,
            status=r.status,
            user=r.user,
            queue_name=r.queue_name,
            partition=r.queue_partition_key,
            priority=r.priority,
            version=r.application_version,
            application_name=r.application_name,
            created_ms=r.created_ms,
            started_ms=r.dispatched_ms,
            completed_ms=r.completed_ms,
            delay_until_ms=r.delay_until_ms,
            deadline_ms=r.deadline_ms,
            attempts=r.recovery_attempts or 0,
            shape=run_shape(phases, r.status, self._now_ms),
            last_step=done.function_name if done else None,
            wait=current_wait(steps, self._now_ms) if active else None,
            outcome=outcome,
            error_type=error_type,
            unread=self._unread.get(r.workflow_uuid, 0),
            rerun_id=rerun.workflow_uuid if rerun else None,
            matched_message=self._rows.matched_messages.get(r.workflow_uuid),
        )

    def queued(self) -> tuple[list[RunRow], list[RunFold], int]:
        singles: list[RunRow] = []
        folds: list[RunFold] = []
        shown = 0
        kinds = group_by_queued(self._rows.queued)
        for (status, queue_name, name), members in kinds.items():
            partitions: dict[tuple, int] = {}
            for m in members:
                partitions[m.run.queue_partition_key, m.run.application_version] = m.total
            count = sum(partitions.values())
            shown += count
            if count == 1:
                singles.append(self.row(members[0].run))
                continue
            by_key: dict[str | None, int] = defaultdict(int)
            for (key, _), n in partitions.items():
                by_key[key] += n
            starts = [m.run.delay_until_ms for m in members if m.run.delay_until_ms is not None]
            versions = sorted({m.run.application_version for m in members}, key=lambda v: v or "")
            folds.append(
                RunFold(
                    key=_fold_key(status, queue_name, name),
                    kind="delayed" if status == "DELAYED" else "queued",
                    name=name,
                    count=count,
                    queue_name=queue_name,
                    partitions=[
                        PartitionCount(key=k, count=n)
                        for k, n in sorted(by_key.items(), key=lambda kv: -kv[1])
                    ],
                    schedule_name=None,
                    versions=versions,
                    latest_version=latest_version(
                        self._rows.versions, members[0].run.application_name
                    ),
                    outcome=None,
                    error_type=None,
                    first_ms=min(m.oldest_ms for m in members),
                    last_ms=max(m.run.created_ms for m in members),
                    next_ms=min(starts, default=None),
                    times=[],
                    duration_p50_ms=None,
                    failed=0,
                    runs=[
                        self.row(m.run)
                        for m in sorted(
                            members,
                            key=lambda m: (
                                m.run.delay_until_ms or 0,
                                m.run.priority or 0,
                                m.run.created_ms,
                            ),
                        )[:_QUEUED_PER_KIND]
                    ],
                )
            )
        return singles, folds, shown

    def failures(self) -> tuple[list[RunRow], list[RunFold], int]:
        errors = {r.workflow_uuid: self.error(r) for r in self._rows.failed}

        def alike(r: RunRecord) -> tuple:
            error_type, message = errors[r.workflow_uuid]
            return r.name, r.status, error_type, error_signature(message)

        singles: list[RunRow] = []
        folds: list[RunFold] = []
        for kind, members in group_by(self._rows.failed, alike).items():
            if len(members) == 1:
                singles.append(self.row(members[0]))
                continue
            latest = members[0]
            error_type, message = errors[latest.workflow_uuid]
            durations = sorted(r.duration_ms for r in members if r.duration_ms is not None)
            folds.append(
                RunFold(
                    key=_fold_key(*kind),
                    kind="failed",
                    name=latest.name,
                    count=len(members),
                    queue_name=latest.queue_name,
                    partitions=[
                        PartitionCount(key=k, count=len(g))
                        for k, g in group_by(members, lambda r: r.queue_partition_key).items()
                    ],
                    schedule_name=latest.schedule_name,
                    versions=sorted(
                        {r.application_version for r in members}, key=lambda v: v or ""
                    ),
                    latest_version=latest_version(self._rows.versions, latest.application_name),
                    outcome=message,
                    error_type=error_type,
                    first_ms=members[-1].created_ms,
                    last_ms=latest.created_ms,
                    next_ms=None,
                    times=[r.created_ms for r in members[:_MAX_TIMES]],
                    duration_p50_ms=percentile(durations, 0.5),
                    failed=len(members),
                    runs=[self.row(r) for r in members[:_FAILED_PER_GROUP]],
                )
            )
        folds.sort(key=lambda f: -f.count)
        return singles, folds, len(self._rows.failed)

    def schedules(self, failed: Mapping[str | None, int]) -> list[RunFold]:
        folds: list[RunFold] = []
        groups = group_by(self._rows.scheduled, lambda r: (r.schedule_name, r.name))
        for (schedule_name, name), members in groups.items():
            durations = sorted(
                r.duration_ms
                for r in members
                if r.status == "SUCCESS" and r.duration_ms is not None
            )
            folds.append(
                RunFold(
                    key=_fold_key("scheduled", schedule_name, name),
                    kind="scheduled",
                    name=name,
                    count=len(members),
                    queue_name=members[0].queue_name,
                    partitions=[],
                    schedule_name=schedule_name,
                    versions=sorted(
                        {r.application_version for r in members}, key=lambda v: v or ""
                    ),
                    latest_version=latest_version(self._rows.versions, members[0].application_name),
                    outcome=None,
                    error_type=None,
                    first_ms=members[-1].created_ms,
                    last_ms=members[0].created_ms,
                    next_ms=None,
                    times=[r.created_ms for r in members[:_MAX_TIMES]],
                    duration_p50_ms=percentile(durations, 0.5),
                    failed=failed.get(schedule_name, 0),
                    runs=[],
                )
            )
        folds.sort(key=lambda f: -f.last_ms)
        return folds


def group_by_queued(
    queued: Sequence[QueuedRecord],
) -> dict[tuple[str, str | None, str | None], list[QueuedRecord]]:
    groups: dict[tuple[str, str | None, str | None], list[QueuedRecord]] = defaultdict(list)
    for q in queued:
        groups[q.run.status, q.run.queue_name, q.run.name].append(q)
    return groups


def build_run_list(
    range_: OverviewRange,
    since_ms: int,
    rows: RunListRows,
    usual: UsualTimes,
    now_ms: int,
    application_name: str | None = None,
) -> RunList:
    build = _Builder(rows, now_ms)
    queued_runs, queued_folds, queued_shown = build.queued()
    failed_runs, failed_folds, failed_shown = build.failures()
    failed_by_schedule: dict[str | None, int] = defaultdict(int)
    for r in rows.failed:
        failed_by_schedule[r.schedule_name] += 1

    def total(statuses: Sequence[str]) -> int:
        return sum(rows.counts.get(s, 0) for s in statuses)

    addressed = {r.workflow_uuid: r for r in rows.addressed}
    unfinished = [*rows.executing, *(q.run for q in rows.queued)]
    names = {r.name for r in unfinished}
    # As in latest_version, one without an application belongs to all of them.
    versions = [
        v
        for v in rows.versions
        if application_name is None or v.application_name in (application_name, None)
    ]
    return RunList(
        range=range_,
        since_ms=since_ms,
        unfinished=RunSection(
            count=total(ACTIVE_STATUSES),
            shown=len(rows.executing) + queued_shown,
            runs=[*(build.row(r) for r in rows.executing), *queued_runs],
            folds=queued_folds,
        ),
        failed=RunSection(
            count=total(ERROR_STATUSES),
            shown=failed_shown,
            runs=failed_runs,
            folds=failed_folds,
        ),
        finished=RunSection(
            count=total(("SUCCESS", "CANCELLED")),
            shown=len(rows.finished) + len(rows.scheduled),
            runs=[build.row(r) for r in rows.finished],
            folds=build.schedules(failed_by_schedule),
        ),
        unread=[
            UnreadMessage(
                message_id=m.message_uuid,
                topic=m.topic,
                text=value_label(m.message, m.serialization),
                created_ms=m.created_ms,
                run=build.row(addressed[m.workflow_uuid]),
            )
            for m in rows.unread
            if m.workflow_uuid in addressed
        ],
        versions=[v.version for v in versions],
        applications=rows.applications,
        deploys=[
            (v.version, v.deployed_ms) for v in reversed(versions) if v.deployed_ms >= since_ms
        ],
        usual={k: v for k, v in usual.workflows.items() if k in names},
        searched_since_ms=rows.searched_since_ms,
    )
