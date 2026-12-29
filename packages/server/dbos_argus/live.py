"""Models and mapping behind `GET /api/live`: what the application is doing now,
and what it will do next.

Reads only unfinished runs, through partial indexes, so it can be polled often.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass

from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncConnection

from .db import run_reads
from .db.common import read_application_versions
from .db.rows import ApplicationVersionRow, QueueRow, StepRow
from .db.run_reads import QueueCountRow, QueuedRecord, RunRecord, StartRow
from .decoding import call_label
from .phases import Wait, current_wait
from .usual import Usual, UsualTimes

RUNNING_LIMIT = 60
WAITING_LIMIT = 60


class LiveRun(BaseModel):
    """A run some worker has started."""

    workflow_id: str
    parent_workflow_id: str | None
    name: str | None
    # Its arguments on one line, as in a call. None when they can't be decoded.
    label: str | None
    status: str
    queue_name: str | None
    partition: str | None
    version: str | None
    user: str | None
    created_ms: int
    started_ms: int
    deadline_ms: int | None
    # Times a worker has started it. 1 is a clean first run.
    attempts: int
    active_children: int
    # The last step it finished, leaving out DBOS's own bookkeeping.
    last_step: str | None
    last_step_ms: int | None
    wait: Wait | None
    # Messages sent to it that it hasn't read.
    unread: int


class WaitingRun(BaseModel):
    workflow_id: str
    label: str | None
    priority: int | None
    created_ms: int
    delay_until_ms: int | None


class WaitingGroup(BaseModel):
    """Runs of one kind that no worker has started: same queue and partition, same
    workflow, same version."""

    # Set to start at a later time, as opposed to waiting for a free slot.
    delayed: bool
    queue_name: str | None
    partition: str | None
    name: str | None
    application_name: str | None
    version: str | None
    # The newest version of that application. DBOS only hands a run to a worker on
    # the run's own version, so work on another one waits for an old worker.
    latest_version: str | None
    count: int
    oldest_ms: int
    # The first of them, in the order DBOS takes them.
    runs: list[WaitingRun]


class QueueLimits(BaseModel):
    concurrency: int | None
    worker_concurrency: int | None
    rate_limit_max: int | None
    rate_limit_period_sec: float | None
    prioritized: bool
    partitioned: bool
    partition_concurrency: int | None
    partition_worker_concurrency: int | None


class PartitionState(BaseModel):
    key: str
    waiting: int
    running: int


class QueueState(BaseModel):
    name: str
    # None for a queue that only shows up on runs: DBOS keeps no record of the
    # settings of a queue that was declared in code.
    limits: QueueLimits | None
    waiting: int
    running: int
    delayed: int
    partitions: list[PartitionState]
    # In the last day.
    last_started_ms: int | None
    # The same for each version its runs were started on, latest start first.
    started_on: list[tuple[str, int]]
    usual_wait: Usual | None


class VersionUse(BaseModel):
    version: str
    application_name: str | None
    deployed_ms: int | None
    is_latest: bool
    # The last time a worker started a run of this version, in the last day.
    last_started_ms: int | None


class Live(BaseModel):
    running: int
    suspended: int
    enqueued: int
    delayed: int
    # Top of each family that has started, longest-running first.
    runs: list[LiveRun]
    waiting: list[WaitingGroup]
    queues: list[QueueState]
    versions: list[VersionUse]
    # Workflow name -> how long it usually takes, for the workflows above.
    usual: dict[str, Usual]


@dataclass(frozen=True)
class LiveRows:
    counts: list[QueueCountRow]
    executing: list[RunRecord]
    steps: Mapping[str, list[StepRow]]
    active_children: Mapping[str, int]
    waiting: list[QueuedRecord]
    payloads: Mapping[str, run_reads.PayloadRow]
    unread: Mapping[str, int]
    versions: list[ApplicationVersionRow]


async def read_live_rows(conn: AsyncConnection, p: str) -> LiveRows:
    scope = run_reads.RunScope()
    executing = await run_reads.read_executing(conn, p, scope, RUNNING_LIMIT)
    waiting = await run_reads.read_queued(conn, p, scope, WAITING_LIMIT, top_level=False)
    ids = [r.workflow_uuid for r in executing]
    unread: dict[str, int] = defaultdict(int)
    for m in await run_reads.read_messages_to(conn, p, ids):
        unread[m.workflow_uuid] += not m.consumed
    return LiveRows(
        counts=await run_reads.read_queue_counts(conn, p),
        executing=executing,
        steps=await run_reads.read_steps(conn, p, ids),
        active_children=await run_reads.read_active_children(conn, p, ids),
        waiting=waiting,
        payloads=await run_reads.read_payloads(
            conn, p, [*ids, *(w.run.workflow_uuid for w in waiting[:400])]
        ),
        unread=unread,
        versions=await read_application_versions(conn, p),
    )


EMPTY_LIVE_ROWS = LiveRows([], [], {}, {}, [], {}, {}, [])


def last_own_step(steps: Sequence[StepRow]) -> StepRow | None:
    """The last step somebody wrote, as opposed to a DBOS call such as sleep."""
    for s in reversed(steps):
        if s.completed_at_epoch_ms is not None and not (s.function_name or "").startswith("DBOS."):
            return s
    return None


def latest_version(
    rows: Sequence[ApplicationVersionRow], application_name: str | None
) -> str | None:
    """The version DBOS treats as current for an application. `rows` is newest
    first. Rows without an application name belong to every application."""
    for r in rows:
        if application_name is None or r.application_name in (application_name, None):
            return r.version
    return None


def waiting_groups(
    waiting: Sequence[QueuedRecord],
    versions: Sequence[ApplicationVersionRow],
    labels: Mapping[str, str | None],
) -> list[WaitingGroup]:
    groups: dict[tuple, list[QueuedRecord]] = defaultdict(list)
    for w in waiting:
        r = w.run
        groups[
            r.status,
            r.queue_name,
            r.queue_partition_key,
            r.name,
            r.application_name,
            r.application_version,
        ].append(w)
    return [
        WaitingGroup(
            delayed=status == "DELAYED",
            queue_name=queue_name,
            partition=partition,
            name=name,
            application_name=application_name,
            version=version,
            latest_version=latest_version(versions, application_name),
            count=members[0].total,
            oldest_ms=members[0].oldest_ms,
            runs=[
                WaitingRun(
                    workflow_id=m.run.workflow_uuid,
                    label=labels.get(m.run.workflow_uuid),
                    priority=m.run.priority,
                    created_ms=m.run.created_ms,
                    delay_until_ms=m.run.delay_until_ms,
                )
                for m in members
            ],
        )
        for (
            status,
            queue_name,
            partition,
            name,
            application_name,
            version,
        ), members in groups.items()
    ]


def queue_limits(q: QueueRow) -> QueueLimits:
    return QueueLimits(
        concurrency=q.concurrency,
        worker_concurrency=q.worker_concurrency,
        rate_limit_max=q.rate_limit_max,
        rate_limit_period_sec=q.rate_limit_period_sec,
        prioritized=q.priority_enabled,
        partitioned=q.partition_queue,
        partition_concurrency=q.partition_concurrency,
        partition_worker_concurrency=q.partition_worker_concurrency,
    )


def queue_states(
    registered: Sequence[QueueRow],
    counts: Sequence[QueueCountRow],
    starts: Sequence[StartRow],
    usual: UsualTimes,
) -> list[QueueState]:
    limits = {q.name: queue_limits(q) for q in registered}
    names = set(limits)
    names.update(c.queue_name for c in counts if c.queue_name is not None)
    names.update(s.queue_name for s in starts if s.queue_name is not None)
    out: list[QueueState] = []
    for name in sorted(names):
        own = [c for c in counts if c.queue_name == name]
        started_on: dict[str, int] = {}
        for s in starts:
            if s.queue_name == name and s.version is not None:
                started_on[s.version] = max(s.last_ms, started_on.get(s.version, 0))

        def total(rows: Sequence[QueueCountRow], status: str) -> int:
            return sum(c.count for c in rows if c.status == status)

        keys = sorted({c.partition for c in own if c.partition is not None})
        by_key = {k: [c for c in own if c.partition == k] for k in keys}
        out.append(
            QueueState(
                name=name,
                limits=limits.get(name),
                waiting=total(own, "ENQUEUED"),
                running=total(own, "PENDING"),
                delayed=total(own, "DELAYED"),
                partitions=[
                    PartitionState(
                        key=k, waiting=total(rows, "ENQUEUED"), running=total(rows, "PENDING")
                    )
                    for k, rows in by_key.items()
                ],
                last_started_ms=max(
                    (s.last_ms for s in starts if s.queue_name == name), default=None
                ),
                started_on=sorted(started_on.items(), key=lambda kv: -kv[1]),
                usual_wait=usual.queues.get(name),
            )
        )
    return out


def version_use(
    registered: Sequence[ApplicationVersionRow],
    starts: Sequence[StartRow],
    waiting: Sequence[QueuedRecord],
) -> list[VersionUse]:
    """The current version of each application, and every other one with a run that
    started lately or is still waiting."""
    used: dict[tuple[str, str | None], int | None] = {
        (w.run.application_version, w.run.application_name): None
        for w in waiting
        if w.run.application_version is not None
    }
    for s in starts:
        if s.version is not None:
            key = (s.version, s.application_name)
            used[key] = max(s.last_ms, used.get(key) or 0)
    out: list[VersionUse] = []
    for r in registered:
        # Older rows on either side may carry no application name.
        keys = [k for k in used if k[0] == r.version and r.application_name in (k[1], None)]
        keys += [k for k in used if k == (r.version, None) and k not in keys]
        is_latest = latest_version(registered, r.application_name) == r.version
        if not keys and not is_latest:
            continue
        out.append(
            VersionUse(
                version=r.version,
                application_name=r.application_name,
                deployed_ms=r.deployed_ms,
                is_latest=is_latest,
                last_started_ms=max((t for k in keys if (t := used.pop(k))), default=None),
            )
        )
    out.extend(
        VersionUse(
            version=version,
            application_name=application_name,
            deployed_ms=None,
            is_latest=False,
            last_started_ms=last_ms,
        )
        for (version, application_name), last_ms in used.items()
    )
    return out


def build_live(
    rows: LiveRows,
    registered: Sequence[QueueRow],
    starts: Sequence[StartRow],
    usual: UsualTimes,
    now_ms: int,
) -> Live:
    labels = {i: call_label(x.inputs, x.serialization) for i, x in rows.payloads.items()}
    runs: list[LiveRun] = []
    for r in rows.executing:
        steps = rows.steps.get(r.workflow_uuid, [])
        done = last_own_step(steps)
        runs.append(
            LiveRun(
                workflow_id=r.workflow_uuid,
                parent_workflow_id=r.parent_workflow_id,
                name=r.name,
                label=labels.get(r.workflow_uuid),
                status=r.status,
                queue_name=r.queue_name,
                partition=r.queue_partition_key,
                version=r.application_version,
                user=r.user,
                created_ms=r.created_ms,
                started_ms=r.dispatched_ms if r.dispatched_ms is not None else r.created_ms,
                deadline_ms=r.deadline_ms,
                attempts=r.recovery_attempts or 0,
                active_children=rows.active_children.get(r.workflow_uuid, 0),
                last_step=done.function_name if done else None,
                last_step_ms=done.completed_at_epoch_ms if done else None,
                wait=current_wait(steps, now_ms),
                unread=rows.unread.get(r.workflow_uuid, 0),
            )
        )

    def total(status: str) -> int:
        return sum(c.count for c in rows.counts if c.status == status)

    names = {r.name for r in rows.executing} | {w.run.name for w in rows.waiting}
    return Live(
        running=total("PENDING"),
        suspended=total("SUSPENDED"),
        enqueued=total("ENQUEUED"),
        delayed=total("DELAYED"),
        runs=runs,
        waiting=waiting_groups(rows.waiting, rows.versions, labels),
        queues=queue_states(registered, rows.counts, starts, usual),
        versions=version_use(rows.versions, starts, rows.waiting),
        usual={k: v for k, v in usual.workflows.items() if k in names},
    )
