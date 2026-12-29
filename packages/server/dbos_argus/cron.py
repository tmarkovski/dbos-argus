"""When schedules are due, worked out the way DBOS does it, and cron expressions
in words."""

from __future__ import annotations

import re
from datetime import UTC, datetime, tzinfo
from functools import lru_cache
from zoneinfo import ZoneInfo

from croniter import croniter


def _zone(name: str | None) -> tzinfo:
    if not name:
        return UTC
    try:
        return ZoneInfo(name)
    except (KeyError, ValueError, OSError):
        # A zone this machine doesn't know. UTC is what DBOS uses without one.
        return UTC


def due_times(
    expression: str, time_zone: str | None, from_ms: int, until_ms: int, limit: int
) -> tuple[int, ...]:
    """The first `limit` due times after `from_ms`, up to and including `until_ms`.

    Same library, same options and same time zone rules as DBOS's scheduler.
    Empty for an expression it can't parse, which DBOS wouldn't have accepted."""
    start = datetime.fromtimestamp(from_ms / 1000, _zone(time_zone))
    try:
        times = croniter(expression, start, second_at_beginning=True)
        out: list[int] = []
        while len(out) < limit:
            due = round(times.get_next(datetime).timestamp() * 1000)
            if due > until_ms:
                break
            out.append(due)
        return tuple(out)
    except (ValueError, KeyError):
        return ()


_CHUNK_MS = 6 * 3_600_000


@lru_cache(maxsize=8192)
def _due_in_chunk(expression: str, time_zone: str | None, chunk: int) -> tuple[int, ...]:
    from_ms = chunk * _CHUNK_MS
    return due_times(expression, time_zone, from_ms - 1, from_ms + _CHUNK_MS - 1, _CHUNK_MS)


def first_due(
    expression: str, time_zone: str | None, from_ms: int, until_ms: int, limit: int
) -> list[int]:
    """The first `limit` due times from `from_ms` to `until_ms`, oldest first.

    Worked out six hours at a time and kept, because a month of them takes a while and
    is nearly the same month at the next refresh."""
    out: list[int] = []
    for chunk in range(from_ms // _CHUNK_MS, until_ms // _CHUNK_MS + 1):
        out += [t for t in _due_in_chunk(expression, time_zone, chunk) if from_ms <= t <= until_ms]
        if len(out) >= limit:
            break
    return out[:limit]


def last_due(
    expression: str, time_zone: str | None, from_ms: int, until_ms: int, limit: int
) -> list[int]:
    """The last `limit` of them, oldest first."""
    out: list[int] = []
    for chunk in range(until_ms // _CHUNK_MS, from_ms // _CHUNK_MS - 1, -1):
        times = _due_in_chunk(expression, time_zone, chunk)
        out += [t for t in reversed(times) if from_ms <= t <= until_ms]
        if len(out) >= limit:
            break
    return out[:limit][::-1]


def due_time_in(workflow_id: str, schedule_name: str) -> int | None:
    """The time a scheduled run was due, which DBOS puts in its ID:
    `sched-<schedule>-<ISO time>`. None for one that somebody triggered."""
    prefix = f"sched-{schedule_name}-"
    if not workflow_id.startswith(prefix):
        return None
    try:
        due = datetime.fromisoformat(workflow_id[len(prefix) :])
    except ValueError:
        return None
    return round((due if due.tzinfo else due.replace(tzinfo=UTC)).timestamp() * 1000)


@lru_cache(maxsize=512)
def previous_due_times(
    expression: str, time_zone: str | None, before_ms: int, count: int
) -> tuple[int, ...]:
    """The last `count` due times up to `before_ms`, oldest first."""
    # A moment later, so that a time falling exactly on `before_ms` counts.
    start = datetime.fromtimestamp((before_ms + 1) / 1000, _zone(time_zone))
    try:
        times = croniter(expression, start, second_at_beginning=True)
        out = [round(times.get_prev(datetime).timestamp() * 1000) for _ in range(count)]
        return tuple(reversed(out))
    except (ValueError, KeyError):
        return ()


_DAYS = ("Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays")
_DAY_NAMES = ("sun", "mon", "tue", "wed", "thu", "fri", "sat")
_MONTHS = (
    *("January", "February", "March", "April", "May", "June", "July", "August"),
    *("September", "October", "November", "December"),
)


def _every(field: str, whole: int) -> int | None:
    """n for `*/n` where n divides evenly into the hour or day; 1 for `*`."""
    if field == "*":
        return 1
    step = re.fullmatch(r"(?:\*|0-\d+)/(\d+)", field)
    if step is None or int(step[1]) == 0 or whole % int(step[1]):
        return None
    return int(step[1])


def _plural(n: int, unit: str) -> str:
    return f"Every {unit}" if n == 1 else f"Every {n} {unit if unit == 'min' else unit + 's'}"


def _day(field: str) -> int | None:
    if field.isdigit():
        return int(field) % 7 if int(field) <= 7 else None
    return _DAY_NAMES.index(field) if field in _DAY_NAMES else None


def _ordinal(n: int) -> str:
    suffix = "th" if n in (11, 12, 13) else {1: "st", 2: "nd", 3: "rd"}.get(n % 10, "th")
    return f"{n}{suffix}"


def describe(expression: str) -> str | None:
    """`Every 10 min`, `Every day at 02:00`, `Mondays at 09:00`. None for anything
    less common: the expression itself says it better than a clumsy sentence."""
    fields = expression.lower().split()
    if len(fields) == 6:
        seconds, *fields = fields
        if seconds != "0":
            n = _every(seconds, 60)
            if n is None or fields != ["*"] * 5:
                return None
            return "Every second" if n == 1 else f"Every {n} seconds"
    if len(fields) != 5:
        return None
    minute, hour, day, month, weekday = fields

    if day == month == weekday == "*":
        n = _every(minute, 60)
        if n is not None and hour == "*":
            return _plural(n, "min") if n > 1 else "Every minute"
        hours = _every(hour, 24)
        if minute.isdigit() and hours is not None:
            past = "" if int(minute) == 0 else f", {int(minute)} min past"
            return _plural(hours, "hour") + past
    if not (minute.isdigit() and hour.isdigit()):
        return None
    at = f"at {int(hour):02}:{int(minute):02}"
    if day == month == "*":
        if weekday == "*":
            return f"Every day {at}"
        if weekday in ("1-5", "mon-fri"):
            return f"Weekdays {at}"
        days = [_day(d) for d in weekday.split(",")]
        if any(d is None for d in days):
            return None
        names = [_DAYS[d] for d in days if d is not None]
        joined = names[0] if len(names) == 1 else ", ".join(names[:-1]) + f" and {names[-1]}"
        return f"{joined} {at}"
    if day.isdigit() and weekday == "*":
        if month == "*":
            return f"The {_ordinal(int(day))} of every month {at}"
        if month.isdigit() and 1 <= int(month) <= 12:
            return f"Every {int(day)} {_MONTHS[int(month) - 1]} {at}"
    return None
