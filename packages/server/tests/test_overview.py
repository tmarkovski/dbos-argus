"""Overview logic that needs no database: grouping errors, merging versions, and
reading what a parked workflow is waiting for."""

from __future__ import annotations

import base64
import json
import pickle
from datetime import UTC, datetime

import pytest
from dbos_argus.db.rows import (
    ApplicationVersionRow,
    FailureRow,
    OverviewQuery,
    StepRow,
    VersionStatsRow,
)
from dbos_argus.db.run_reads import StartRow
from dbos_argus.db.run_stats import CELL_MAX_MS, CELL_ROWS, cell_row, percentile, sample_every
from dbos_argus.decoding import (
    ErrorSummary,
    call_label,
    decode_workflow_input,
    summarize_dbos_error,
    value_label,
)
from dbos_argus.live import latest_version, queue_states
from dbos_argus.overview import error_signature, group_failures, merge_versions
from dbos_argus.phases import current_wait
from dbos_argus.realtime.channels.overview import OverviewChannel
from dbos_argus.usual import UsualTimes

T0 = 1_750_000_000_000
QUERY = OverviewQuery(T0, T0 + 12_000, 1000, slices=12, max_names=5, max_points=5, max_failures=5)


def b64(value: object) -> str:
    return base64.b64encode(pickle.dumps(value)).decode()


# --- sampling -------------------------------------------------------------------


@pytest.mark.parametrize(
    ("count", "limit", "every"), [(0, 10, 1), (10, 10, 1), (11, 10, 2), (41, 10, 5)]
)
def test_sample_every_keeps_at_most_the_limit(count: int, limit: int, every: int) -> None:
    assert sample_every(count, limit) == every


def test_cell_rows_cover_the_scale() -> None:
    assert [cell_row(ms) for ms in (0, 200, CELL_MAX_MS, 10 * CELL_MAX_MS)] == [
        0,
        0,
        CELL_ROWS - 1,
        CELL_ROWS - 1,
    ]
    assert cell_row(1_000) < cell_row(10_000) < cell_row(60_000)


def test_percentile_interpolates() -> None:
    assert percentile([], 0.5) is None
    assert percentile([7], 0.95) == 7
    assert percentile([0, 10], 0.95) == 9.5


# --- failures -------------------------------------------------------------------


def failure(id_: str, message: str | None, at: int = T0, name: str = "job") -> FailureRow:
    error = None if message is None else json.dumps({"name": "Boom", "message": message})
    return FailureRow(id_, name, "ERROR", at, error, "portable_json")


def test_group_failures_ignores_the_parts_that_vary() -> None:
    rows = [
        failure("4", "row 'b' of 9f1c2d3e-0000-4000-8000-000000000001 failed", T0 + 11_999),
        failure("3", "row 'a' of 9f1c2d3e-0000-4000-8000-000000000002 failed", T0 + 900),
        failure("2", "disk full", T0 + 800),
        failure("1", "row 'a' of 9f1c2d3e-0000-4000-8000-000000000003 failed", T0, "other"),
    ]
    groups = group_failures(rows, QUERY)
    assert [(g.workflow_name, g.count, g.last_workflow_id) for g in groups] == [
        ("job", 2, "4"),
        ("job", 1, "2"),
        ("other", 1, "1"),
    ]
    assert groups[0].trend == [1, *[0] * 10, 1]


@pytest.mark.parametrize(
    ("one", "other"),
    [
        ("order 81 not found", "order 97 not found"),
        ("charge:ord-107b77b8 declined", "charge:ord-436dc59a declined"),
        ("charge:ord-fa104923 declined", "charge:ord-436dc59a declined"),
        ("cus_Kx9f2LmQ has no card", "cus_81hTzV0a has no card"),
        ("no mailbox for ada@example.com", "no mailbox for g.hopper+dbos@mail.example.org"),
        ("timed out after 900ms", "timed out after 2.5s"),
        ("row 'b' is locked", "row 'it' is locked"),
    ],
)
def test_what_varies_from_run_to_run_is_left_out(one: str, other: str) -> None:
    assert error_signature(one) == error_signature(other)


@pytest.mark.parametrize(
    ("one", "other"),
    [
        ("could not reach db1:5432", "could not reach cache1:6379"),
        ("no card on file", "no mailbox on file"),
    ],
)
def test_what_tells_two_errors_apart_is_kept(one: str, other: str) -> None:
    assert error_signature(one) != error_signature(other)


def test_group_failures_without_a_payload() -> None:
    [group] = group_failures([failure("1", None)], QUERY)
    assert (group.error_type, group.message) == (None, None)


class CardDeclined(Exception):
    pass


class ApiError(Exception):
    """Carries an attribute, so it pickles as constructor args plus state."""

    def __init__(self, message: str, code: int) -> None:
        super().__init__(message)
        self.code = code


def test_summarize_error_payloads() -> None:
    assert summarize_dbos_error(None, None) == ErrorSummary(None, None)
    assert summarize_dbos_error("%%%", "py_pickle") == ErrorSummary(None, None)
    assert summarize_dbos_error(b64(ValueError("bad\n  input")), "py_pickle") == ErrorSummary(
        "ValueError", "bad input"
    )
    assert summarize_dbos_error(b64(CardDeclined("no funds")), "py_pickle") == ErrorSummary(
        "CardDeclined", "no funds"
    )
    assert summarize_dbos_error(b64(ApiError("gone", 410)), "py_pickle") == ErrorSummary(
        "ApiError", "gone"
    )
    # TypeScript SDK: superjson.
    wrapped = json.dumps({"json": {"name": "TypeError", "message": "x is not a function"}})
    assert summarize_dbos_error(wrapped, "js_superjson") == ErrorSummary(
        "TypeError", "x is not a function"
    )
    assert summarize_dbos_error('"plain text"', "json") == ErrorSummary(None, "plain text")


def test_summarize_error_names_the_cause_of_exhausted_retries() -> None:
    errors = pytest.importorskip("dbos._error")
    exhausted = errors.DBOSMaxStepRetriesExceeded("charge", 3, [OSError("a"), OSError("reset")])
    assert summarize_dbos_error(b64(exhausted), "py_pickle") == ErrorSummary(
        "OSError", "charge: reset"
    )
    timeout = errors.DBOSStepTimeoutError("charge", 5.0)
    assert summarize_dbos_error(b64(timeout), "py_pickle") == ErrorSummary(
        "DBOSStepTimeoutError", "charge timed out after 5.0s"
    )


def test_summarize_errors_dbos_stores_as_constructor_arguments() -> None:
    errors = pytest.importorskip("dbos._error")

    def says(error: Exception) -> str | None:
        return summarize_dbos_error(b64(error), "py_pickle").message

    assert says(errors.DBOSUnexpectedStepError("wf", 7, "reject", "refund")) == (
        "step 7 is on record as refund, but the workflow called reject"
    )
    assert says(errors.DBOSStepNondeterminismError("wf", 7)) == (
        "step 7 was recorded twice, with different results"
    )
    assert says(errors.DBOSAwaitedWorkflowCancelledError("wf-1")) == (
        "awaited workflow wf-1 was cancelled"
    )
    assert says(errors.DBOSAwaitedWorkflowMaxRecoveryAttemptsExceeded("wf-1")) == (
        "awaited workflow wf-1 was started too many times"
    )
    assert says(errors.DBOSQueueDeduplicatedError("wf", "emails", "ana")) == (
        "ana is already on the queue emails"
    )


# --- inputs ---------------------------------------------------------------------


def test_workflow_input_drops_the_unused_half() -> None:
    def decoded(args: tuple, kwargs: dict) -> object:
        native = decode_workflow_input(b64({"args": args, "kwargs": kwargs}), "py_pickle")
        portable = decode_workflow_input(
            json.dumps({"positionalArgs": args, "namedArgs": kwargs}), "portable_json"
        )
        assert native == portable
        return json.loads(native or "")

    assert decoded(("a", 1), {}) == ["a", 1]
    assert decoded((), {"x": 1}) == {"x": 1}
    assert decoded(("a",), {"x": 1}) == {"args": ["a"], "kwargs": {"x": 1}}
    assert decoded((), {}) == []
    assert decode_workflow_input('[{"any": 1}]', "json") == '[\n  {\n    "any": 1\n  }\n]'
    assert decode_workflow_input(None, "json") is None


# --- versions -------------------------------------------------------------------


def test_latest_version_is_per_application() -> None:
    rows = [
        ApplicationVersionRow("b2", "blog", T0 + 3),
        ApplicationVersionRow("s2", "shop", T0 + 2),
        ApplicationVersionRow("s1", "shop", T0 + 1),
    ]
    assert latest_version(rows, "shop") == "s2"
    assert latest_version(rows, None) == "b2"
    assert latest_version([], "shop") is None


def test_merge_versions_matches_rows_without_an_application() -> None:
    registered = [ApplicationVersionRow("1.0", "shop", T0)]
    [version] = merge_versions(registered, [VersionStatsRow("1.0", None, 5, 1, 0)], T0)
    assert (version.started, version.failed, version.is_latest) == (5, 1, True)


# --- queues ---------------------------------------------------------------------


def test_a_queue_says_on_which_versions_its_runs_were_started() -> None:
    starts = [
        StartRow("q", "1.0", "shop", 3, T0 + 5),
        StartRow("q", "1.1", "shop", 1, T0 + 9),
        StartRow("q", "1.0", None, 1, T0 + 7),
        StartRow("q", None, "shop", 1, T0 + 20),
        StartRow("other", "2.0", "shop", 1, T0 + 30),
    ]
    [other, q] = queue_states([], [], starts, UsualTimes())
    assert (q.last_started_ms, q.started_on) == (T0 + 20, [("1.1", T0 + 9), ("1.0", T0 + 7)])
    assert other.started_on == [("2.0", T0 + 30)]


# --- waits ----------------------------------------------------------------------


def step(fn: int, name: str, *, wake: float | None = None, completed: int = T0) -> StepRow:
    return StepRow(
        workflow_uuid="wf",
        function_id=fn,
        function_name=name,
        has_output=True,
        has_error=False,
        child_workflow_id=None,
        started_at_epoch_ms=T0,
        completed_at_epoch_ms=completed,
        event_key=None,
        sleep_output_raw=None if wake is None else str(wake),
    )


WAKE = T0 + 60_000


@pytest.mark.parametrize(
    ("steps", "kind"),
    [
        # Python SDK: a sleep is recorded as completing when it will wake.
        ([step(1, "a"), step(2, "DBOS.sleep", wake=WAKE / 1000, completed=WAKE)], "sleep"),
        # TypeScript SDK: milliseconds.
        ([step(1, "a"), step(2, "DBOS.sleep", wake=WAKE)], "sleep"),
        ([step(1, "DBOS.sleep", wake=WAKE / 1000)], "sleep"),
        # Nothing recorded at id 2: that is the recv still waiting.
        ([step(3, "DBOS.sleep", wake=WAKE / 1000)], "message"),
        # A step running alongside a real sleep also leaves a gap.
        ([step(3, "DBOS.sleep", wake=WAKE / 1000, completed=WAKE)], "sleep"),
        # The recv has returned, so its timeout no longer matters.
        ([step(1, "DBOS.recv"), step(2, "DBOS.sleep", wake=WAKE / 1000)], None),
        ([step(1, "a")], None),
        ([], None),
    ],
)
def test_current_wait(steps: list[StepRow], kind: str | None) -> None:
    wait = current_wait(steps, T0 + 1)
    assert (wait and wait.kind) == kind
    if wait:
        assert wait.until_ms == WAKE
    assert current_wait(steps, WAKE) is None


# --- channel --------------------------------------------------------------------


def test_overview_channel_validates_its_range() -> None:
    channel = OverviewChannel()
    assert channel.validate_params(None) == {"range": "24h"}
    with pytest.raises(ValueError, match="range must be"):
        channel.validate_params({"range": "1y"})
    with pytest.raises(ValueError, match="unknown params"):
        channel.validate_params({"rnage": "1h"})


async def test_overview_channel_probes_once_per_refresh_period(monkeypatch) -> None:
    probes = 0
    # The start of a 30-second refresh period, which is what "7d" uses.
    now = 1_749_999_990.0

    async def overview_cursor() -> tuple:
        nonlocal probes
        probes += 1
        return (probes,)

    async def notifications_cursor() -> tuple:
        return ()

    monkeypatch.setattr("dbos_argus.db.db.overview_cursor", overview_cursor)
    monkeypatch.setattr("dbos_argus.db.db.notifications_cursor", notifications_cursor)
    monkeypatch.setattr("dbos_argus.realtime.channels._sampled.time.time", lambda: now)
    channel = OverviewChannel()
    params = {"range": "7d"}
    first = await channel.cursor(params)
    now += 20
    assert await channel.cursor(params) == first
    now += 15
    assert await channel.cursor(params) != first
    assert probes == 2


# --- one-line labels ------------------------------------------------------------


def test_call_label_reads_like_a_call() -> None:
    def label(args: tuple, kwargs: dict) -> str | None:
        native = call_label(b64({"args": args, "kwargs": kwargs}), "py_pickle")
        portable = call_label(
            json.dumps({"positionalArgs": args, "namedArgs": kwargs}), "portable_json"
        )
        assert native == portable
        return native

    assert label(("ord-1", 2), {"items": ["a", None], "gift": True}) == (
        '"ord-1", 2, items=["a", null], gift=true'
    )
    assert label((), {}) == ""
    assert call_label('{"json": ["ord-1"]}', "js_superjson") == '"ord-1"'
    assert call_label("%%%", "py_pickle") is None
    assert call_label('"not a list"', "json") is None
    assert len(label(("x" * 500,), {}) or "") == 200


def test_value_label_drops_braces_and_classes() -> None:
    assert value_label('{"fulfilled": true, "amount": 39.98}', "json") == (
        "fulfilled: true, amount: 39.98"
    )
    assert value_label(b64({"at": datetime(2026, 1, 2, tzinfo=UTC)}), "py_pickle") == (
        'at: "2026-01-02T00:00:00+00:00"'
    )
    assert value_label('"two\\n lines"', "json") == "two lines"
    assert value_label("[1, 2]", "json") == "[1, 2]"
    assert value_label("null", "json") is None
    assert value_label(None, "json") is None
