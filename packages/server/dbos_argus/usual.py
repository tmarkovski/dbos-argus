"""What is usual for each workflow and queue, so that a screen can say when
something isn't.

Measured over the last week whatever range is on screen: "usually 48 s" must not
change because somebody looked at the last hour instead of the last day.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Hashable, Iterable

from pydantic import BaseModel

from .db.run_reads import RunRecord
from .db.run_stats import group_by, percentile

LOOKBACK_MS = 7 * 86_400_000
RUNS_PER_NAME = 300


class Usual(BaseModel):
    # How many runs it is based on.
    runs: int
    p50_ms: float
    p95_ms: float


class UsualTimes(BaseModel):
    # Workflow name -> how long a successful run takes.
    workflows: dict[str, Usual] = {}
    # Queue name -> how long a run waits in it.
    queues: dict[str, Usual] = {}


def usual_of(values: Iterable[int]) -> Usual | None:
    ordered = sorted(values)
    p50, p95 = percentile(ordered, 0.5), percentile(ordered, 0.95)
    if p50 is None or p95 is None:
        return None
    return Usual(runs=len(ordered), p50_ms=p50, p95_ms=p95)


def usual_times(runs: Iterable[RunRecord]) -> UsualTimes:
    runs = list(runs)
    workflows = {
        name: usual_of(r.duration_ms for r in group if r.duration_ms is not None)
        for name, group in group_by(runs, lambda r: r.name).items()
        if name is not None
    }
    queues = {
        name: usual_of(r.wait_ms for r in group if r.wait_ms is not None)
        for name, group in group_by(runs, lambda r: r.queue_name).items()
        if name is not None
    }
    return UsualTimes(
        workflows={k: v for k, v in workflows.items() if v is not None},
        queues={k: v for k, v in queues.items() if v is not None},
    )


class TimedCache[T]:
    """Remembers a value per key for a while. For reads that are expensive next to
    how slowly their answer changes."""

    def __init__(self, ttl_ms: int) -> None:
        self._ttl_ms = ttl_ms
        self._values: dict[Hashable, tuple[int, T]] = {}

    async def get(self, key: Hashable, now_ms: int, load: Callable[[], Awaitable[T]]) -> T:
        held = self._values.get(key)
        if held is not None and 0 <= now_ms - held[0] < self._ttl_ms:
            return held[1]
        value = await load()
        self._values[key] = (now_ms, value)
        return value
