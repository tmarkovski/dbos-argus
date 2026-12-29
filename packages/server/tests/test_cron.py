"""Due times have to be the ones DBOS computes, to the millisecond: a run's ID
carries the time it was due, and a time without a run is shown as missed."""

from __future__ import annotations

from datetime import UTC, datetime
from zoneinfo import ZoneInfo

import pytest
from dbos_argus.cron import (
    describe,
    due_time_in,
    due_times,
    first_due,
    last_due,
    previous_due_times,
)


def ms(*parts: int, zone: str = "UTC") -> int:
    return round(datetime(*parts, tzinfo=ZoneInfo(zone)).timestamp() * 1000)  # type: ignore[arg-type]


def test_due_times_are_after_the_start_and_up_to_the_end() -> None:
    noon = ms(2026, 6, 1, 12)
    ten = 600_000
    assert due_times("*/10 * * * *", None, noon, noon + 2 * ten, 99) == (noon + ten, noon + 2 * ten)
    assert due_times("*/10 * * * *", None, noon - 1, noon, 99) == (noon,)
    assert due_times("*/10 * * * *", None, noon, noon + 9 * ten, 2) == (noon + ten, noon + 2 * ten)


def test_due_times_follow_the_time_zone_across_a_clock_change() -> None:
    # New York moves its clocks on 8 March 2026.
    start, end = ms(2026, 3, 7), ms(2026, 3, 10)
    assert due_times("0 9 * * *", "America/New_York", start, end, 9) == (
        ms(2026, 3, 7, 14),
        ms(2026, 3, 8, 13),
        ms(2026, 3, 9, 13),
    )


def test_seconds_come_first() -> None:
    noon = ms(2026, 6, 1, 12)
    assert due_times("30 * * * * *", None, noon, noon + 60_000, 9) == (noon + 30_000,)


def test_a_stretch_of_due_times_is_the_same_worked_out_in_pieces() -> None:
    start = ms(2025, 6, 15, 3, 30)
    end = ms(2025, 6, 16, 18, 0)
    every = list(due_times("*/7 * * * *", "Europe/Berlin", start - 1, end, 9_999))
    assert (every[0], every[-1]) == (ms(2025, 6, 15, 3, 35), ms(2025, 6, 16, 18, 0))
    assert first_due("*/7 * * * *", "Europe/Berlin", start, end, 9_999) == every
    assert last_due("*/7 * * * *", "Europe/Berlin", start, end, 9_999) == every
    assert first_due("*/7 * * * *", "Europe/Berlin", start, end, 60) == every[:60]
    assert last_due("*/7 * * * *", "Europe/Berlin", start, end, 60) == every[-60:]
    assert first_due("no such thing", None, start, end, 60) == []


def test_the_id_of_a_scheduled_run_says_when_it_was_due() -> None:
    due = ms(2025, 6, 15, 2, 0)
    assert due_time_in("sched-a-b-2025-06-15T02:00:00+00:00", "a-b") == due
    assert due_time_in("sched-a-b-2025-06-14T22:00:00-04:00", "a-b") == due
    assert due_time_in("sched-a-b-trigger-2025-06-15T02:00:00+00:00", "a-b") is None
    assert due_time_in("sched-a-b-2025-06-15T02:00:00+00:00", "a") is None
    assert due_time_in("something else", "a-b") is None


def test_previous_due_times_are_oldest_first() -> None:
    noon = ms(2026, 6, 1, 12)
    hour = 3_600_000
    assert previous_due_times("0 * * * *", None, noon, 2) == (noon - hour, noon)
    assert previous_due_times("0 * * * *", None, noon - 1, 2) == (noon - 2 * hour, noon - hour)


def test_agrees_with_dbos() -> None:
    croniter = pytest.importorskip("croniter").croniter
    start = datetime(2026, 10, 31, 23, tzinfo=ZoneInfo("Europe/Berlin"))
    times = croniter("*/45 */3 * * *", start, second_at_beginning=True)
    expected = tuple(round(times.get_next(datetime).timestamp() * 1000) for _ in range(20))
    start_ms = round(start.astimezone(UTC).timestamp() * 1000)
    assert due_times("*/45 */3 * * *", "Europe/Berlin", start_ms, 2**42, 20) == expected


def test_nonsense_is_never_due() -> None:
    assert due_times("not a cron", None, 0, 2**42, 5) == ()
    assert previous_due_times("61 * * * *", None, 2**40, 5) == ()
    # An unknown zone falls back to UTC, as no zone does.
    noon = ms(2026, 6, 1, 12)
    assert due_times("0 * * * *", "Mars/Base", noon - 1, noon, 5) == (noon,)


@pytest.mark.parametrize(
    ("expression", "words"),
    [
        ("* * * * *", "Every minute"),
        ("*/10 * * * *", "Every 10 min"),
        ("0-59/15 * * * *", "Every 15 min"),
        ("*/7 * * * *", None),
        ("0 * * * *", "Every hour"),
        ("15 * * * *", "Every hour, 15 min past"),
        ("0 */6 * * *", "Every 6 hours"),
        ("0 2 * * *", "Every day at 02:00"),
        ("30 9 * * 1-5", "Weekdays at 09:30"),
        ("0 9 * * 1", "Mondays at 09:00"),
        ("0 9 * * MON,thu", "Mondays and Thursdays at 09:00"),
        ("0 9 * * 7", "Sundays at 09:00"),
        ("0 0 1 * *", "The 1st of every month at 00:00"),
        ("0 0 22 6 *", "Every 22 June at 00:00"),
        ("0 9 1 * 1", None),
        ("*/30 * * * * *", "Every 30 seconds"),
        ("0 0 2 * * *", "Every day at 02:00"),
        ("@daily", None),
        ("", None),
    ],
)
def test_describe(expression: str, words: str | None) -> None:
    assert describe(expression) == words
