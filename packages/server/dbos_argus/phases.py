"""What a run was doing from start to finish, read off its recorded steps.

DBOS records steps, not phases, and some of them need interpreting: a pending
`recv` leaves only its timeout behind, a sleep is written down before it is over,
and the time spent on a child run says nothing about whether that child was still
queued. Every screen that draws a run goes through here, so they agree on it.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Literal

from pydantic import BaseModel

from .db.rows import StepRow
from .workflow_status import ACTIVE_STATUSES, EXECUTING_STATUSES

PhaseKind = Literal["queued", "work", "failed", "child", "wait", "running"]

# Steps that park a workflow until something happens elsewhere.
MESSAGE_WAITS = ("DBOS.recv", "DBOS.getEvent")
# Steps that last as long as the run they wait for, if that isn't done by then.
CHILD_WAITS = ("DBOS.getResult", "DBOS.waitFirst", "DBOS.asyncio_wait")


def is_copied(step: StepRow, forked_ms: int | None) -> bool:
    """Whether a run took this step over from the run it was forked from, at
    `forked_ms`. DBOS copies such steps along with the times they had there, so they
    say nothing about what the fork itself did."""
    done = step.completed_at_epoch_ms
    return forked_ms is not None and done is not None and done <= forked_ms


class Phase(BaseModel):
    kind: PhaseKind
    start_ms: int
    # None while it is still going on.
    end_ms: int | None
    # The step behind it. None for time spent in a queue, and for whatever the
    # run has been doing since its last recorded step.
    function_id: int | None = None


class Wait(BaseModel):
    kind: Literal["sleep", "message"]
    until_ms: int


@dataclass(frozen=True)
class RunTimes:
    status: str | None
    created_ms: int
    dispatched_ms: int | None
    completed_ms: int | None


# DBOS.sleep rows store their wake time as a numeric string in `output`. The
# Python SDK writes unix seconds, the TypeScript one milliseconds. A step starts
# in milliseconds either way, so the seconds reading is the one that lands
# decades before the start when taken as milliseconds.
def sleep_wake_ms(step: StepRow) -> int | None:
    if (
        step.function_name != "DBOS.sleep"
        or not step.sleep_output_raw
        or step.started_at_epoch_ms is None
    ):
        return None
    try:
        raw = float(step.sleep_output_raw)
    except (TypeError, ValueError):
        return None
    plausible = [w for w in (raw, raw * 1000) if round(w) >= step.started_at_epoch_ms]
    return round(min(plausible)) if plausible else None


def current_wait(steps: Sequence[StepRow], now_ms: int) -> Wait | None:
    """What a workflow is parked on, judging by its last two recorded steps.

    `recv` and `get_event` take function id n, but record nothing under it until
    they return. What shows up first is their timeout, as a sleep at n + 1 that
    completes instantly. A real sleep has no such gap before it and is recorded
    as completing when it will wake."""
    if not steps:
        return None
    last = steps[-1]
    until_ms = sleep_wake_ms(last)
    if until_ms is None or until_ms <= now_ms:
        return None
    completes_on_wake = (
        last.completed_at_epoch_ms is not None and last.completed_at_epoch_ms >= until_ms - 1000
    )
    previous_recorded = last.function_id == 1 or (
        len(steps) > 1 and steps[-2].function_id == last.function_id - 1
    )
    kind = "sleep" if completes_on_wake or previous_recorded else "message"
    return Wait(kind=kind, until_ms=until_ms)


def run_phases(
    run: RunTimes,
    steps: Sequence[StepRow],
    child_started_ms: Mapping[str, int | None],
    now_ms: int,
) -> list[Phase]:
    """Phases in the order they began. `steps` is ordered by function id, without
    copied ones.

    `child_started_ms` says when each child run was picked up, so that waiting for
    one that is itself queued counts as queueing."""
    active = run.status in ACTIVE_STATUSES
    end_ms = run.completed_ms if run.completed_ms is not None else now_ms
    timed = [s for s in steps if s.started_at_epoch_ms is not None]
    if run.dispatched_ms is None and not timed:
        if run.status in EXECUTING_STATUSES:
            return [Phase(kind="running", start_ms=run.created_ms, end_ms=None)]
        return [Phase(kind="queued", start_ms=run.created_ms, end_ms=None if active else end_ms)]

    # A restarted run's dispatch time is its latest one, which lands after steps
    # that earlier attempts recorded.
    first_step = max(timed[0].started_at_epoch_ms or 0, run.created_ms) if timed else None
    began = min(
        t for t in (run.dispatched_ms, first_step, end_ms if not timed else None) if t is not None
    )
    out: list[Phase] = []
    if began > run.created_ms:
        out.append(Phase(kind="queued", start_ms=run.created_ms, end_ms=began))

    if not timed and not active and end_ms > began:
        failed = run.status not in ("SUCCESS", "CANCELLED")
        out.append(Phase(kind="failed" if failed else "work", start_ms=began, end_ms=end_ms))

    parked = current_wait(timed, now_ms) if active else None
    last_ms = began
    for i, step in enumerate(timed):
        # A fork also waits out a sleep that began before it existed.
        start = max(step.started_at_epoch_ms or 0, run.created_ms)
        stop = step.completed_at_epoch_ms if step.completed_at_epoch_ms is not None else start
        previous = timed[i - 1] if i else None
        is_last = i == len(timed) - 1

        if step.function_name == "DBOS.sleep":
            # The timeout of a message wait that has since returned.
            if (
                previous is not None
                and previous.function_name in MESSAGE_WAITS
                and (previous.started_at_epoch_ms or 0)
                <= start
                <= (previous.completed_at_epoch_ms or start)
            ):
                continue
            if is_last and parked is not None:
                out.append(
                    Phase(kind="wait", start_ms=start, end_ms=None, function_id=step.function_id)
                )
                last_ms = max(last_ms, start)
                continue
            wake = sleep_wake_ms(step)
            following = timed[i + 1].started_at_epoch_ms if not is_last else end_ms
            stop = min(max(wake if wake is not None else stop, stop), following or end_ms)
            kind: PhaseKind = "wait"
        elif step.function_name in MESSAGE_WAITS:
            kind = "wait"
        elif step.function_name in CHILD_WAITS:
            picked_up = child_started_ms.get(step.child_workflow_id or "")
            if picked_up is not None and start < picked_up < stop:
                out.append(
                    Phase(
                        kind="queued",
                        start_ms=start,
                        end_ms=picked_up,
                        function_id=step.function_id,
                    )
                )
                start = picked_up
            kind = "failed" if step.has_error else "child"
        else:
            kind = "failed" if step.has_error else "work"
        out.append(
            Phase(kind=kind, start_ms=start, end_ms=max(stop, start), function_id=step.function_id)
        )
        last_ms = max(last_ms, stop)

    if active and parked is None:
        out.append(Phase(kind="running", start_ms=min(last_ms, now_ms), end_ms=None))
    return out


# One letter each, because a list of runs carries a few thousand of these.
SegmentKind = Literal["q", "k", "h", "f", "r"]
Segment = tuple[SegmentKind, float, float]

_SEGMENT: dict[PhaseKind, SegmentKind] = {
    "queued": "q",
    "work": "k",
    "child": "k",
    "wait": "h",
    "failed": "f",
    "running": "r",
}

# Below this share of the run (in percent) a segment would be too thin to see.
_THINNEST = 0.7


def run_shape(phases: Sequence[Phase], status: str | None, now_ms: int) -> list[Segment]:
    """The run as a strip 100 wide: (kind, left, width).

    q queued, k working, h waiting, f failed, r running. Neighbours of a kind that
    are too thin to tell apart are drawn as one."""
    if not phases:
        return []
    start = phases[0].start_ms
    end = max(p.end_ms if p.end_ms is not None else now_ms for p in phases)
    span = max(1, end - start)
    out: list[list] = []
    for p in phases:
        left = min(100 - _THINNEST, max(0.0, (p.start_ms - start) / span * 100))
        stop = p.end_ms if p.end_ms is not None else now_ms
        exact = (stop - p.start_ms) / span * 100
        kind = _SEGMENT[p.kind]
        # Bookkeeping such as setting an event takes a few milliseconds. It would
        # show up as a sliver of work that nobody wrote.
        if kind == "k" and exact < 0.2 and len(phases) > 1:
            continue
        width = min(max(_THINNEST, exact), 100 - left)
        if out:
            previous = out[-1]
            touching = left - (previous[1] + previous[2]) < 0.35
            thin = min(width, previous[2]) < 1.6
            if previous[0] == kind and touching and (kind != "k" or thin):
                previous[2] = max(left + width, previous[1] + previous[2]) - previous[1]
                continue
        out.append([kind, left, width])
    # Not every failure belongs to a step. The run still ends in one.
    if status == "ERROR" and out and not any(s[0] == "f" for s in out):
        left, width = out[-1][1], out[-1][2]
        if width > 2 * _THINNEST:
            out[-1][2] = width - _THINNEST
            out.append(["f", left + width - _THINNEST, _THINNEST])
        else:
            out[-1][0] = "f"
    return [(kind, round(left, 2), round(width, 2)) for kind, left, width in out]
