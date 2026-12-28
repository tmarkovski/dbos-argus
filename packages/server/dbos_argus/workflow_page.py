"""Models and mapping behind `GET /api/workflow-names/{name}`: every run of one
workflow side by side, and what a typical one does.
"""

from __future__ import annotations

from collections import Counter, defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Literal

from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncConnection

from .db import run_reads
from .db.common import read_application_versions
from .db.rows import ApplicationVersionRow, StepRow
from .db.run_reads import PayloadRow, RerunRow, RunRecord
from .db.run_stats import percentile, summarize
from .decoding import call_label, summarize_dbos_error
from .overview import AppVersion, OverviewRange, RunStats, latest_version, to_run_stats
from .phases import MESSAGE_WAITS, Phase, PhaseKind, RunTimes, run_phases, sleep_wake_ms
from .workflow_status import ACTIVE_STATUSES, ERROR_STATUSES

# Newest runs whose steps are read. Past this a column would be thinner than a pixel.
_DETAILED_RUNS = 400
# Newest runs the figures are based on.
_MAX_RUNS = 20_000
_MAX_FAILURES = 50
_SLICES = 12
# Wait this close to the timeout and the message never came.
_LIMIT_SLACK_MS = 250


class PageRun(BaseModel):
    workflow_id: str
    status: str
    version: str | None
    created_ms: int
    started_ms: int | None
    completed_ms: int | None
    # Where all of its time went, from when it was created. Queued counts its own
    # time in a queue and time spent waiting for a child run that was still in one.
    # Whatever wasn't that or waiting is work, on record as a step or not.
    queued_ms: int
    work_ms: int
    wait_ms: int
    # The longest a single message wait took, when it ran into its timeout.
    timed_out_ms: int | None
    # The child workflow it queued behind, when that was most of the queueing.
    queued_for: str | None


class TypicalStep(BaseModel):
    name: str
    kind: Literal["step", "child", "message", "sleep"]
    # Into the run, over the runs that succeeded.
    start_p50_ms: float
    p50_ms: float
    p95_ms: float
    runs: int
    # Over every run of the window.
    failed: int


class FailedRun(BaseModel):
    workflow_id: str
    label: str | None
    status: str
    created_ms: int
    duration_ms: int | None
    # The step that raised, or the child workflow that did. None when the run
    # failed in its own code.
    stopped_at: str | None
    error_type: str | None
    message: str | None
    rerun_id: str | None
    rerun_status: str | None


class WorkflowPage(BaseModel):
    name: str
    range: OverviewRange
    since_ms: int
    until_ms: int
    stats: RunStats
    slices: list[RunStats]
    timed_out: int
    timed_out_trend: list[int]
    # The timeout those waits ran into.
    wait_limit_ms: int | None
    # Oldest first. The newest `detailed` of all the runs, with their phases.
    runs: list[PageRun]
    steps: list[TypicalStep]
    versions: list[AppVersion]
    failures: list[FailedRun]
    # Queue name of most runs, and the schedules that start it.
    queue_name: str | None
    schedules: list[str]
    parents: list[str]


@dataclass(frozen=True)
class WorkflowPageRows:
    runs: list[RunRecord]
    steps: Mapping[str, list[StepRow]]
    child_starts: Mapping[str, int | None]
    child_names: Mapping[str, str | None]
    parent_names: list[str]
    payloads: Mapping[str, PayloadRow]
    reruns: Mapping[str, RerunRow]
    versions: list[ApplicationVersionRow]


EMPTY_WORKFLOW_PAGE_ROWS = WorkflowPageRows([], {}, {}, {}, [], {}, {}, [])


async def read_workflow_page(
    conn: AsyncConnection, p: str, name: str, since_ms: int
) -> WorkflowPageRows:
    runs = await run_reads.read_runs_of(conn, p, name, since_ms, _MAX_RUNS)
    detailed = [r.workflow_uuid for r in runs[:_DETAILED_RUNS]]
    failed = [r.workflow_uuid for r in runs if r.status in ERROR_STATUSES][:_MAX_FAILURES]
    steps = await run_reads.read_steps(conn, p, list(dict.fromkeys([*detailed, *failed])))
    children = sorted(
        {s.child_workflow_id for own in steps.values() for s in own if s.child_workflow_id}
    )
    # A fan-out can have thousands of children. Their names repeat long before that.
    child_runs = await run_reads.read_runs_by_id(conn, p, children[:10_000])
    parents = sorted({r.parent_workflow_id for r in runs[:_DETAILED_RUNS] if r.parent_workflow_id})
    parent_runs = await run_reads.read_runs_by_id(conn, p, parents)
    return WorkflowPageRows(
        runs=runs,
        steps=steps,
        child_starts={c.workflow_uuid: c.dispatched_ms for c in child_runs},
        child_names={c.workflow_uuid: c.name for c in child_runs},
        parent_names=[
            n for n, _ in Counter(r.name for r in parent_runs if r.name is not None).most_common()
        ],
        payloads=await run_reads.read_payloads(conn, p, failed),
        reruns=await run_reads.read_reruns(conn, p, failed),
        versions=await read_application_versions(conn, p),
    )


def _spent(phases: Sequence[Phase], kind: PhaseKind, now_ms: int) -> int:
    return sum(
        max(0, (p.end_ms if p.end_ms is not None else now_ms) - p.start_ms)
        for p in phases
        if p.kind == kind
    )


def _message_wait(steps: Sequence[StepRow], index: int) -> tuple[int | None, int | None]:
    """(how long this message wait took, its timeout). The timeout is on record as
    a sleep that begins inside the wait."""
    s = steps[index]
    if s.started_at_epoch_ms is None or s.completed_at_epoch_ms is None:
        return None, None
    took = s.completed_at_epoch_ms - s.started_at_epoch_ms
    if index + 1 < len(steps):
        wake = sleep_wake_ms(steps[index + 1])
        following = steps[index + 1].started_at_epoch_ms
        if wake is not None and following is not None and following <= s.completed_at_epoch_ms:
            return took, wake - s.started_at_epoch_ms
    return took, None


def _page_run(r: RunRecord, rows: WorkflowPageRows, now_ms: int) -> tuple[PageRun, int | None]:
    steps = rows.steps.get(r.workflow_uuid, [])
    phases = run_phases(
        RunTimes(r.status, r.created_ms, r.dispatched_ms, r.completed_ms),
        steps,
        rows.child_starts,
        now_ms,
    )
    timed_out: int | None = None
    limit: int | None = None
    for i, s in enumerate(steps):
        if s.function_name in MESSAGE_WAITS:
            took, timeout = _message_wait(steps, i)
            if took is not None and timeout is not None and took >= timeout - _LIMIT_SLACK_MS:
                timed_out, limit = max(timed_out or 0, took), max(limit or 0, timeout)

    behind: dict[str | None, int] = defaultdict(int)
    child_of = {s.function_id: s.child_workflow_id for s in steps}
    for p in phases:
        if p.kind == "queued" and p.function_id is not None and p.end_ms is not None:
            child = child_of.get(p.function_id)
            behind[rows.child_names.get(child or "")] += p.end_ms - p.start_ms
    queued, waited = _spent(phases, "queued", now_ms), _spent(phases, "wait", now_ms)
    ended = r.completed_ms if r.completed_ms and r.status not in ACTIVE_STATUSES else now_ms
    most = max(behind.items(), key=lambda kv: kv[1], default=None)
    return (
        PageRun(
            workflow_id=r.workflow_uuid,
            status=r.status,
            version=r.application_version,
            created_ms=r.created_ms,
            started_ms=r.dispatched_ms,
            completed_ms=r.completed_ms,
            queued_ms=queued,
            work_ms=max(0, ended - r.created_ms - queued - waited),
            wait_ms=waited,
            timed_out_ms=timed_out,
            queued_for=most[0] if most is not None and most[1] * 2 > queued else None,
        ),
        limit,
    )


_BOOKKEEPING = ("DBOS.setEvent", "DBOS.writeStream", "DBOS.closeStream", "DBOS.sleep")


def _typical_steps(rows: WorkflowPageRows, detailed: Sequence[RunRecord]) -> list[TypicalStep]:
    """What most runs do, in order. A step is told apart by its name and by how many
    times that name came before it in the run, so a loop shows each round."""
    starts: dict[tuple[str, int], list[int]] = defaultdict(list)
    lengths: dict[tuple[str, int], list[int]] = defaultdict(list)
    kinds: dict[tuple[str, int], Literal["step", "child", "message", "sleep"]] = {}
    failed: Counter[tuple[str, int]] = Counter()
    succeeded = sum(r.status == "SUCCESS" for r in detailed)
    for r in detailed:
        steps = rows.steps.get(r.workflow_uuid, [])
        began = min(
            (t for t in (r.dispatched_ms, *(s.started_at_epoch_ms for s in steps[:1])) if t),
            default=r.created_ms,
        )
        seen: Counter[str] = Counter()
        started_child: dict[str, int] = {}
        for i, s in enumerate(steps):
            name = s.function_name or "?"
            kind: Literal["step", "child", "message", "sleep"] = "step"
            begin, end = s.started_at_epoch_ms, s.completed_at_epoch_ms
            if begin is None:
                continue
            if name in MESSAGE_WAITS:
                kind = "message"
            elif name == "DBOS.sleep":
                wake = sleep_wake_ms(s)
                inside = i > 0 and steps[i - 1].function_name in MESSAGE_WAITS
                if inside or wake is None or wake - begin < 1000:
                    continue
                kind, end = "sleep", wake
            elif s.child_workflow_id and name != "DBOS.getResult":
                # Starting a child takes no time. What counts is until its result.
                started_child[s.child_workflow_id] = begin
                continue
            elif name == "DBOS.getResult":
                kind = "child"
                name = rows.child_names.get(s.child_workflow_id or "") or name
                begin = started_child.get(s.child_workflow_id or "", begin)
            elif name in _BOOKKEEPING or name.startswith("DBOS."):
                continue
            key = (name, seen[name])
            seen[name] += 1
            kinds.setdefault(key, kind)
            if s.has_error:
                failed[key] += 1
            if r.status == "SUCCESS" and end is not None:
                starts[key].append(max(0, begin - began))
                lengths[key].append(max(0, end - begin))
    # A round that no successful run got to, such as another try, counts for the last one
    # that some did.
    for name, nth in sorted(k for k in failed if not lengths[k]):
        reached = next((i for i in range(nth - 1, -1, -1) if lengths[(name, i)]), None)
        if reached is not None:
            failed[(name, reached)] += failed.pop((name, nth))
    out: list[TypicalStep] = []
    for key, kind in kinds.items():
        took = sorted(lengths[key])
        # One run in ten or fewer isn't typical, unless that is where they fail.
        if not took or (len(took) * 10 <= succeeded and not failed[key]):
            continue
        out.append(
            TypicalStep(
                name=key[0],
                kind=kind,
                start_p50_ms=percentile(sorted(starts[key]), 0.5) or 0,
                p50_ms=percentile(took, 0.5) or 0,
                p95_ms=percentile(took, 0.95) or 0,
                runs=len(took),
                failed=failed[key],
            )
        )
    out.sort(key=lambda t: t.start_p50_ms)
    return out[:30]


def _failed_run(r: RunRecord, rows: WorkflowPageRows) -> FailedRun:
    x = rows.payloads.get(r.workflow_uuid)
    rerun = rows.reruns.get(r.workflow_uuid)
    error = summarize_dbos_error(x.error, x.serialization) if x else None
    raised = next((s for s in reversed(rows.steps.get(r.workflow_uuid, [])) if s.has_error), None)
    stopped_at = raised.function_name if raised else None
    if raised and raised.function_name == "DBOS.getResult":
        stopped_at = rows.child_names.get(raised.child_workflow_id or "") or stopped_at
    return FailedRun(
        workflow_id=r.workflow_uuid,
        label=call_label(x.inputs, x.serialization) if x else None,
        status=r.status,
        created_ms=r.created_ms,
        duration_ms=r.duration_ms,
        stopped_at=stopped_at,
        error_type=error.type if error else None,
        message=error.message if error else None,
        rerun_id=rerun.workflow_uuid if rerun else None,
        rerun_status=rerun.status if rerun else None,
    )


def build_workflow_page(
    name: str, range_: OverviewRange, since_ms: int, now_ms: int, rows: WorkflowPageRows
) -> WorkflowPage:
    in_window = [r for r in rows.runs if r.created_ms >= since_ms]
    slice_ms = (now_ms - since_ms) // _SLICES + 1

    def slice_of(ms: int) -> int:
        return min(_SLICES - 1, max(0, (ms - since_ms) // slice_ms))

    by_slice: list[list[RunRecord]] = [[] for _ in range(_SLICES)]
    for r in in_window:
        by_slice[slice_of(r.created_ms)].append(r)

    detailed = rows.runs[:_DETAILED_RUNS]
    pages = [_page_run(r, rows, now_ms) for r in detailed]
    trend = [0] * _SLICES
    for run, _ in pages:
        if run.timed_out_ms is not None and run.created_ms >= since_ms:
            trend[slice_of(run.created_ms)] += 1
    limits = Counter(round(limit, -2) for _, limit in pages if limit is not None)

    by_version: dict[tuple[str | None, str | None], list[RunRecord]] = defaultdict(list)
    for r in in_window:
        by_version[r.application_version, r.application_name].append(r)
    deployed = {v.version: v.deployed_ms for v in rows.versions}
    versions: list[AppVersion] = []
    for (version, application_name), members in by_version.items():
        if version is None:
            continue
        s = summarize(members)
        versions.append(
            AppVersion(
                version=version,
                application_name=application_name,
                deployed_ms=deployed.get(version),
                is_latest=latest_version(rows.versions, application_name) == version,
                started=s.started,
                failed=s.failed,
                active=s.active,
            )
        )
    versions.sort(key=lambda v: -(v.deployed_ms or 0))
    queues = Counter(r.queue_name for r in rows.runs if r.queue_name is not None)
    schedules = Counter(r.schedule_name for r in rows.runs if r.schedule_name is not None)
    return WorkflowPage(
        name=name,
        range=range_,
        since_ms=since_ms,
        until_ms=now_ms,
        stats=to_run_stats(summarize(in_window)),
        slices=[to_run_stats(summarize(s)) for s in by_slice],
        timed_out=sum(trend),
        timed_out_trend=trend,
        wait_limit_ms=limits.most_common(1)[0][0] if limits else None,
        runs=[run for run, _ in reversed(pages)],
        steps=_typical_steps(rows, detailed),
        versions=versions,
        failures=[_failed_run(r, rows) for r in in_window if r.status in ERROR_STATUSES][
            :_MAX_FAILURES
        ],
        queue_name=queues.most_common(1)[0][0] if queues else None,
        schedules=[n for n, _ in schedules.most_common()],
        parents=rows.parent_names,
    )
