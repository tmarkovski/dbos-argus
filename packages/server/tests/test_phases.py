"""Reading what a run did, and for how long, off its recorded steps."""

from __future__ import annotations

from dbos_argus.db.rows import StepRow
from dbos_argus.phases import RunTimes, is_copied, run_phases, run_shape

T0 = 1_750_000_000_000


def step(
    fn: int,
    name: str,
    start: int,
    end: int | None = None,
    *,
    wake: int | None = None,
    child: str | None = None,
    error: bool = False,
) -> StepRow:
    return StepRow(
        workflow_uuid="wf",
        function_id=fn,
        function_name=name,
        has_output=not error,
        has_error=error,
        child_workflow_id=child,
        started_at_epoch_ms=T0 + start,
        completed_at_epoch_ms=None if end is None else T0 + end,
        event_key=None,
        sleep_output_raw=None if wake is None else str((T0 + wake) / 1000),
    )


def phases(run: RunTimes, steps: list[StepRow], now: int = 0, children=None):
    out = run_phases(run, steps, children or {}, T0 + now)
    return [(p.kind, p.start_ms - T0, None if p.end_ms is None else p.end_ms - T0) for p in out]


def done(created: int, started: int | None, completed: int, status: str = "SUCCESS") -> RunTimes:
    return RunTimes(status, T0 + created, None if started is None else T0 + started, T0 + completed)


def running(started: int | None = 10, status: str = "PENDING") -> RunTimes:
    return RunTimes(status, T0, None if started is None else T0 + started, None)


def test_queue_then_steps() -> None:
    steps = [step(1, "a", 100, 200), step(2, "b", 200, 900, error=True)]
    assert phases(done(0, 100, 900, "ERROR"), steps) == [
        ("queued", 0, 100),
        ("work", 100, 200),
        ("failed", 200, 900),
    ]


def test_a_step_of_a_fork_is_copied_if_it_was_done_before_the_fork() -> None:
    before, across = step(1, "load", 100, 200), step(2, "DBOS.sleep", 300, 5_000, wake=5_000)
    assert [is_copied(s, T0 + 1_000) for s in (before, across)] == [True, False]
    assert not is_copied(step(3, "send", 100), T0 + 1_000)
    # Clocks of workers differ. Without a fork that proves nothing.
    assert not is_copied(before, None)


def test_nothing_happened_before_the_run_was_created() -> None:
    # A fork goes on with a sleep of the run it was forked from.
    steps = [step(2, "DBOS.sleep", 300, 5_000, wake=5_000), step(3, "send", 5_000, 5_400)]
    assert phases(done(1_000, 1_000, 5_400), steps) == [
        ("sleep", 1_000, 5_000),
        ("work", 5_000, 5_400),
    ]


def test_run_without_steps_worked_the_whole_time() -> None:
    assert phases(done(0, 50, 400), []) == [("queued", 0, 50), ("work", 50, 400)]
    assert phases(done(0, 0, 400, "ERROR"), []) == [("failed", 0, 400)]


def test_run_nobody_started() -> None:
    assert phases(running(None, "ENQUEUED"), [], 500) == [("queued", 0, None)]
    # Cancelled while still in the queue.
    assert phases(done(0, None, 300, "CANCELLED"), []) == [("queued", 0, 300)]


def test_restarted_run_counts_from_its_first_step() -> None:
    # The dispatch time is the second attempt's.
    steps = [step(1, "a", 100, 200), step(2, "b", 9_000, 9_100)]
    assert phases(done(0, 8_900, 9_100), steps)[:2] == [("queued", 0, 100), ("work", 100, 200)]


def test_message_wait_swallows_its_timeout() -> None:
    steps = [step(1, "DBOS.recv", 100, 700), step(2, "DBOS.sleep", 101, 101, wake=60_100)]
    assert phases(done(0, 100, 800), [*steps, step(3, "a", 700, 800)]) == [
        ("queued", 0, 100),
        ("message", 100, 700),
        ("work", 700, 800),
    ]


def test_pending_wait_goes_on() -> None:
    # Nothing is recorded at id 2, where the recv will be once it returns.
    steps = [step(1, "a", 10, 20), step(3, "DBOS.sleep", 25, 25, wake=60_000)]
    assert phases(running(), steps, 5_000) == [
        ("queued", 0, 10),
        ("work", 10, 20),
        ("message", 25, None),
    ]
    # Past its timeout and nothing recorded since: working again.
    assert phases(running(), steps, 61_000)[-1] == ("running", 60_000, None)


def test_message_wait_began_before_its_worker_was_restarted() -> None:
    # Recovered at 90 s, the recv returned at once: the message was there by then. DBOS
    # records it with the start of that attempt. The timeout is still the first one's.
    steps = [
        step(1, "a", 10, 20),
        step(2, "DBOS.recv", 90_000, 90_010),
        step(3, "DBOS.sleep", 30, 30, wake=120_030),
        step(4, "b", 90_010, 90_200),
    ]
    assert phases(done(0, 89_990, 90_200), steps) == [
        ("queued", 0, 10),
        ("work", 10, 20),
        ("message", 30, 90_010),
        ("work", 90_010, 90_200),
    ]
    # The same when nothing came before it.
    alone = [step(1, "DBOS.recv", 90_000, 90_010), step(2, "DBOS.sleep", 30, 30, wake=120_030)]
    assert phases(done(0, 89_990, 90_010), alone) == [("queued", 0, 30), ("message", 30, 90_010)]


def test_message_wait_that_was_cut_off() -> None:
    steps = [step(1, "a", 10, 20), step(3, "DBOS.sleep", 25, 25, wake=60_000)]
    assert phases(done(0, 10, 9_000, "CANCELLED"), steps)[-1] == ("message", 25, 9_000)
    # A sleep has an id of its own and nothing missing before it.
    steps = [step(1, "a", 10, 20), step(2, "DBOS.sleep", 25, 60_000, wake=60_000)]
    assert phases(done(0, 10, 9_000, "CANCELLED"), steps)[-1] == ("sleep", 25, 9_000)


def test_a_message_that_came_ends_the_wait_before_its_timeout() -> None:
    steps = [step(1, "DBOS.recv", 10, 500), step(2, "DBOS.sleep", 11, 11, wake=60_000)]
    assert phases(running(), steps, 5_000)[1:] == [("message", 10, 500), ("running", 500, None)]


def test_sleep_ends_when_the_next_step_begins() -> None:
    steps = [step(1, "DBOS.sleep", 10, 5_000, wake=5_000), step(2, "a", 3_000, 3_100)]
    assert phases(running(), steps, 4_000)[1:] == [
        ("sleep", 10, 3_000),
        ("work", 3_000, 3_100),
        ("running", 3_100, None),
    ]


def test_waiting_for_a_queued_child_is_queueing() -> None:
    steps = [step(1, "DBOS.getResult", 100, 1_000, child="kid")]
    assert phases(done(0, 100, 1_000), steps, children={"kid": T0 + 700}) == [
        ("queued", 0, 100),
        ("queued", 100, 700),
        ("child", 700, 1_000),
    ]
    # It had started before anybody waited for it.
    assert phases(done(0, 100, 1_000), steps, children={"kid": T0 + 50})[1:] == [
        ("child", 100, 1_000)
    ]


def test_waiting_for_whichever_child_is_first() -> None:
    steps = [step(1, "DBOS.waitFirst", 100, 1_000)]
    assert phases(done(0, 100, 1_000), steps)[1:] == [("child", 100, 1_000)]


def shape(run: RunTimes, steps: list[StepRow], now: int = 0):
    return run_shape(run_phases(run, steps, {}, T0 + now), run.status, T0 + now)


def test_shape_is_in_percent() -> None:
    steps = [step(1, "a", 200, 600), step(2, "DBOS.recv", 600, 1_000)]
    assert shape(done(0, 200, 1_000), steps) == [
        ("q", 0.0, 20.0),
        ("k", 20.0, 40.0),
        ("h", 60.0, 40.0),
    ]


def test_shape_joins_slivers_and_drops_bookkeeping() -> None:
    slivers = [step(i, "a", i * 10, i * 10 + 10) for i in range(1, 11)]
    assert shape(done(0, 10, 1_000), [*slivers, step(11, "b", 110, 1_000)]) == [
        ("q", 0.0, 1.0),
        ("k", 1.0, 10.0),
        ("k", 11.0, 89.0),
    ]
    event = step(2, "DBOS.setEvent", 500, 501)
    assert [s[0] for s in shape(done(0, 0, 1_000), [step(1, "a", 0, 500), event])] == ["k"]


def test_shape_of_a_failed_run_ends_in_the_failure() -> None:
    # The run raised after its last step, so no step carries the error.
    [work, failed] = shape(done(0, 0, 1_000, "ERROR"), [step(1, "a", 0, 1_000)])
    assert (work[0], failed[0]) == ("k", "f")
    assert round(failed[1] + failed[2]) == 100
