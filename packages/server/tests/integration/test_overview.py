"""Dashboard reads: the windowed overview, the live snapshot, and the workflow
columns, streams and queue partitions that came with them."""

from __future__ import annotations

import json
import random
from dataclasses import replace

import pytest
from dbos_argus.db import run_stats
from dbos_argus.db.base import ArgusDB
from dbos_argus.db.rows import OverviewQuery, OverviewRows, RunStatsRow, WorkflowFilters
from dbos_argus.live import EMPTY_LIVE_ROWS, build_live, read_live_rows
from dbos_argus.overview import build_overview, overview_query
from dbos_argus.settings import Settings
from dbos_argus.usual import UsualTimes
from sqlalchemy import text

from .conftest import DBOS_SYSTEM_SCHEMA, _make_adapter

DB = tuple[ArgusDB, dict[str, object]]

# Far from the fixture's own rows, so the windows below hold only what each test
# inserts.
T0 = 1_750_000_000_000

QUERY = OverviewQuery(
    since_ms=T0,
    until_ms=T0 + 120_000,
    bucket_ms=10_000,
    slices=12,
    max_names=50,
    max_points=1000,
    max_failures=100,
)


async def insert(db: ArgusDB, table: str, *rows: dict[str, object]) -> None:
    p = f'"{DBOS_SYSTEM_SCHEMA}".' if db.dialect == "postgres" else ""
    async with db.engine.begin() as conn:
        for row in rows:
            columns = ", ".join(f'"{c}"' for c in row)
            values = ", ".join(f":{c}" for c in row)
            await conn.execute(text(f"INSERT INTO {p}{table} ({columns}) VALUES ({values})"), row)


def workflow(id_: str, status: str, created: int, **extra: object) -> dict[str, object]:
    return {
        "workflow_uuid": id_,
        "name": "job",
        "status": status,
        "created_at": created,
        "updated_at": created,
        "recovery_attempts": 1,
        "priority": 0,
        "serialization": "portable_json",
        **extra,
    }


# --- overview -----------------------------------------------------------------


async def test_overview_outcomes_and_timings(populated_db: DB) -> None:
    db, _ = populated_db
    await insert(
        db,
        "workflow_status",
        # Two successes, 100 and 300 ms.
        workflow("ok-1", "SUCCESS", T0, started_at_epoch_ms=T0, completed_at=T0 + 100),
        workflow("ok-2", "SUCCESS", T0 + 1, started_at_epoch_ms=T0 + 1, completed_at=T0 + 301),
        # Fails after a minute: counted, but not a duration.
        workflow("bad", "ERROR", T0 + 2, started_at_epoch_ms=T0 + 2, completed_at=T0 + 60_002),
        workflow("dead", "MAX_RECOVERY_ATTEMPTS_EXCEEDED", T0 + 3, completed_at=T0 + 9),
        workflow("off", "CANCELLED", T0 + 4, completed_at=T0 + 5),
        # Delayed until +5000 and dequeued at +5040: it waited 40 ms, not 5035.
        workflow(
            "queued",
            "PENDING",
            T0 + 5,
            queue_name="q",
            delay_until_epoch_ms=T0 + 5_000,
            started_at_epoch_ms=T0 + 5_040,
        ),
        # Restarted: its start time is the second attempt's, so no wait.
        workflow(
            "again",
            "PENDING",
            T0 + 6,
            queue_name="q",
            recovery_attempts=2,
            started_at_epoch_ms=T0 + 90_000,
        ),
        workflow("waiting", "ENQUEUED", T0 + 7, queue_name="q", recovery_attempts=0),
        workflow("before", "ERROR", T0 - 1),
        workflow("too-late", "SUCCESS", T0 + 120_000),
    )

    rows = await db.get_overview(QUERY)
    assert rows.current == RunStatsRow(
        started=8,
        succeeded=2,
        failed=2,
        cancelled=1,
        active=3,
        restarted=1,
        duration_p50_ms=200,
        duration_p95_ms=290,
        wait_p95_ms=40,
    )
    assert rows.previous == RunStatsRow(started=1, failed=1)
    assert [b.ts_ms for b in rows.buckets] == [T0 + i * 10_000 for i in range(12)]
    first = rows.buckets[0]
    assert (first.succeeded, first.failed, first.cancelled, first.active) == (2, 2, 1, 3)
    assert rows.slices[0] == rows.current
    assert rows.slices[1] == RunStatsRow()

    # Queued work isn't plotted; running work is, without a duration.
    points = {p.workflow_uuid: p.duration_ms for p in rows.points}
    assert points == {
        "ok-1": 100,
        "ok-2": 300,
        "bad": 60_000,
        "dead": 6,
        "off": 1,
        "queued": None,
        "again": None,
    }


def _random_runs(count: int) -> list[run_stats.Run]:
    rng = random.Random(7)
    runs = []
    for i in range(count):
        created = T0 + rng.randrange(-120_000, 120_000)
        status = rng.choice(
            ["SUCCESS"] * 6 + ["ERROR", "CANCELLED", "PENDING", "ENQUEUED", "SUSPENDED"]
        )
        queued = rng.random() < 0.5
        started = None if status == "ENQUEUED" else created + (rng.randrange(900) if queued else 0)
        finished = status in ("SUCCESS", "ERROR", "CANCELLED")
        runs.append(
            run_stats.Run(
                workflow_uuid=f"r-{i:04}",
                name=rng.choice(["alpha", "Beta", "gamma", None]),
                status=status,
                queue_name="q" if queued else None,
                application_version=rng.choice(["1.0", "1.1", None]),
                application_name=rng.choice(["shop", None]),
                recovery_attempts=rng.choice([1, 1, 1, 2]),
                created_ms=created,
                dispatched_ms=started,
                completed_ms=(started or created) + rng.randrange(5_000) if finished else None,
                delay_until_ms=created + rng.randrange(500) if rng.random() < 0.1 else None,
            )
        )
    return runs


async def test_overview_agrees_with_the_reference_aggregation(populated_db: DB) -> None:
    """SQLite folds rows in Python and Postgres aggregates in SQL. Both must give
    what `run_stats` says for the same rows."""
    db, _ = populated_db
    runs = _random_runs(400)
    await insert(
        db,
        "workflow_status",
        *(
            workflow(
                r.workflow_uuid,
                r.status,
                r.created_ms,
                name=r.name,
                queue_name=r.queue_name,
                application_version=r.application_version,
                application_name=r.application_name,
                recovery_attempts=r.recovery_attempts,
                started_at_epoch_ms=r.dispatched_ms,
                completed_at=r.completed_ms,
                delay_until_epoch_ms=r.delay_until_ms,
            )
            for r in runs
        ),
    )
    # Small enough that successes become cells and failures get thinned.
    query = replace(QUERY, max_points=5, max_names=3)
    current = [r for r in runs if r.created_ms >= T0]
    stats = run_stats.summarize(current)
    failure_sample = run_stats.sample_every(stats.failed, 5)
    assert failure_sample > 1

    rows = await db.get_overview(query)
    assert _rounded(rows.current) == _rounded(stats)
    assert _rounded(rows.previous) == _rounded(
        run_stats.summarize(r for r in runs if r.created_ms < T0)
    )
    assert [_rounded(s) for s in rows.slices] == [
        _rounded(s) for s in run_stats.slice_stats(current, query)
    ]
    assert rows.buckets == run_stats.bucket_counts(current, query)
    expected_names = run_stats.name_stats(current, query)
    assert [replace(n, stats=_rounded(n.stats)) for n in rows.names] == [
        replace(n, stats=_rounded(n.stats)) for n in expected_names
    ]
    assert len(rows.names) == 3
    assert set(rows.versions) == set(run_stats.version_stats(current))
    assert rows.failure_sample == failure_sample
    assert rows.points == run_stats.run_points(current, False, failure_sample)
    assert sum(p.status == "ERROR" for p in rows.points) <= 5
    # Thinning never drops work that is still running.
    assert sum(p.duration_ms is None for p in rows.points) == sum(
        r.status in ("PENDING", "SUSPENDED") for r in current
    )
    assert rows.cells == run_stats.duration_cells(current, query)
    assert sum(c.count for c in rows.cells) == stats.succeeded + stats.cancelled


async def test_overview_draws_every_run_while_there_is_room(populated_db: DB) -> None:
    db, _ = populated_db
    # On round minutes, the way scheduled runs start.
    await insert(
        db,
        "workflow_status",
        *(
            workflow(f"r-{i}", "SUCCESS", T0 + i * 10_000, completed_at=T0 + i * 10_000 + 5)
            for i in range(12)
        ),
    )
    rows = await db.get_overview(replace(QUERY, max_points=12))
    assert (len(rows.points), rows.cells) == (12, [])
    rows = await db.get_overview(replace(QUERY, max_points=11))
    assert rows.points == []
    assert [(c.bucket, c.row, c.name, c.count) for c in rows.cells] == [
        (i, 0, "job", 1) for i in range(12)
    ]


def _rounded(stats: RunStatsRow) -> RunStatsRow:
    return replace(
        stats,
        **{
            f: None if (v := getattr(stats, f)) is None else round(v, 6)
            for f in ("duration_p50_ms", "duration_p95_ms", "wait_p95_ms")
        },
    )


async def test_overview_failures_and_versions(populated_db: DB) -> None:
    db, _ = populated_db
    await insert(
        db,
        "workflow_status",
        workflow("f-1", "ERROR", T0, application_version="1.0", application_name="shop"),
        workflow("f-2", "ERROR", T0 + 50, application_version="1.1", application_name="shop"),
        workflow("f-old", "ERROR", T0 - 50),
        workflow("done", "SUCCESS", T0, application_version="0.9", application_name="shop"),
    )
    # One payload where DBOS 3 keeps it, one in the column it used before.
    await insert(
        db,
        "workflow_output",
        {
            "workflow_uuid": "f-1",
            "error": json.dumps({"name": "Declined", "message": "order 81 declined"}),
            "retention_timestamp": T0,
        },
    )
    async with db.engine.begin() as conn:
        p = f'"{DBOS_SYSTEM_SCHEMA}".' if db.dialect == "postgres" else ""
        await conn.execute(
            text(f"UPDATE {p}workflow_status SET error = :e WHERE workflow_uuid = 'f-2'"),
            {"e": json.dumps({"name": "Declined", "message": "order 97 declined"})},
        )
    await insert(
        db,
        "application_versions",
        *(
            {
                "version_id": name,
                "version_name": name,
                "version_timestamp": at,
                "created_at": at,
                "application_name": "shop",
            }
            for name, at in (("1.0", T0 - 9_000), ("1.1", T0 + 40), ("0.8", T0 - 99_000))
        ),
    )

    overview = build_overview("1h", QUERY, await db.get_overview(QUERY), [])
    # Same error with another order number: one problem, described by its latest.
    [group] = overview.failures
    assert (group.count, group.error_type, group.message) == (2, "Declined", "order 97 declined")
    assert (group.first_ms, group.last_ms, group.last_workflow_id) == (T0, T0 + 50, "f-2")

    # 0.8 is registered but neither current nor used in the window; 0.9 is used
    # but was never registered.
    assert [(v.version, v.is_latest, v.failed) for v in overview.versions] == [
        ("1.1", True, 1),
        ("1.0", False, 1),
        ("0.9", False, 0),
    ]


async def test_reads_on_a_database_dbos_never_migrated(tmp_path, populated_db: DB) -> None:
    """Argus can be started before the app: every read answers empty."""
    db, _ = populated_db
    if db.dialect == "postgres":
        blank = type(db)(
            Settings(
                database_url=db.engine.url.render_as_string(hide_password=False),
                dbos_system_schema="not_there_yet",
            )
        )
    else:
        blank = _make_adapter(f"sqlite+aiosqlite:///{tmp_path / 'blank.sqlite'}")
    try:
        rows = await blank.get_overview(QUERY)
        assert isinstance(rows, OverviewRows)
        assert rows.current.started == 0
        assert len(rows.buckets) == len(rows.slices) == 12
        assert await blank.read(read_live_rows, missing=EMPTY_LIVE_ROWS) is EMPTY_LIVE_ROWS
        assert await blank.overview_cursor() == ("empty",)
        assert await blank.live_cursor() == ("empty",)
        assert await blank.get_workflow_input("x") is None
        assert await blank.list_stream_values("x", "k", 10) == []
    finally:
        await blank.engine.dispose()


@pytest.mark.parametrize("range_", ["1h", "24h", "7d", "30d"])
def test_window_starts_on_a_whole_bucket(range_: str) -> None:
    now = T0 + 12_345
    query = overview_query(range_, now)
    assert query.since_ms % query.bucket_ms == 0
    assert len(run_stats.bucket_starts(query)) in (48, 56, 60)
    # The newest run possible still lands in the last slice.
    assert run_stats.slice_index(now - 1, query) == query.slices - 1


# --- live ----------------------------------------------------------------------


async def test_live_lists_the_top_of_each_family(populated_db: DB) -> None:
    db, _ = populated_db
    await insert(
        db,
        "workflow_status",
        workflow("parent", "PENDING", T0, started_at_epoch_ms=T0 + 5),
        workflow("kid-run", "PENDING", T0 + 1, parent_workflow_id="parent"),
        workflow("kid-queued", "ENQUEUED", T0 + 2, parent_workflow_id="parent", queue_name="q"),
        workflow("kid-done", "SUCCESS", T0 + 3, parent_workflow_id="parent"),
        # Its parent finished without waiting for it, so nobody else speaks for it.
        workflow("finished", "SUCCESS", T0),
        workflow("detached", "SUSPENDED", T0 + 9, parent_workflow_id="finished"),
        workflow("later", "DELAYED", T0 + 4, queue_name="q"),
        workflow(
            "stranded",
            "ENQUEUED",
            T0 - 7,
            queue_name="q",
            application_name="shop",
            application_version="1.0",
        ),
    )
    await insert(
        db,
        "application_versions",
        {
            "version_id": "v",
            "version_name": "1.1",
            "version_timestamp": T0,
            "created_at": T0,
            "application_name": "shop",
        },
    )

    def step(id_: str, fn: int, name: str, start: int, end: int, output: object = None):
        return {
            "workflow_uuid": id_,
            "function_id": fn,
            "function_name": name,
            "started_at_epoch_ms": start,
            "completed_at_epoch_ms": end,
            "output": None if output is None else json.dumps(output),
            "serialization": "portable_json",
        }

    wake = T0 + 500_000
    await insert(
        db,
        "operation_outputs",
        step("parent", 1, "first", T0, T0 + 1),
        step("parent", 2, "second", T0 + 1, T0 + 2),
        # A pending recv holds id 3 and records only its timeout, at 4.
        step("parent", 4, "DBOS.sleep", T0 + 3, T0 + 3, wake / 1000),
        step("detached", 1, "DBOS.sleep", T0 + 9, wake, wake / 1000),
    )

    live = build_live(
        await db.read(read_live_rows, missing=EMPTY_LIVE_ROWS),
        await db.list_queues(),
        [],
        UsualTimes(),
        now_ms=T0 + 1_000,
    )
    by_id = {w.workflow_id: w for w in live.runs}
    assert {"parent", "detached"} <= set(by_id)
    assert not {"kid-run", "kid-queued", "kid-done", "stranded", "later"} & set(by_id)

    parent = by_id["parent"]
    assert (parent.started_ms, parent.active_children, parent.last_step) == (T0 + 5, 2, "second")
    assert parent.wait is not None
    assert (parent.wait.kind, parent.wait.until_ms) == ("message", wake)
    detached = by_id["detached"]
    assert detached.wait is not None
    assert (detached.wait.kind, detached.last_step) == ("sleep", None)

    # The fixture has its own PENDING and ENQUEUED rows.
    assert (live.suspended, live.delayed) == (1, 1)
    stranded = next(g for g in live.waiting if g.version == "1.0")
    assert (stranded.queue_name, stranded.latest_version) == ("q", "1.1")
    assert (stranded.count, stranded.oldest_ms) == (1, T0 - 7)
    assert [r.workflow_id for r in stranded.runs] == ["stranded"]
    # Known from its runs alone, so its limits aren't.
    queue = next(q for q in live.queues if q.name == "q")
    assert (queue.limits, queue.waiting, queue.delayed) == (None, 2, 1)
    # A version nobody runs any more still shows while work waits for it.
    assert {(v.version, v.is_latest, v.last_started_ms) for v in live.versions} >= {
        ("1.1", True, None),
        ("1.0", False, None),
    }

    before = await db.live_cursor()
    await insert(db, "operation_outputs", step("detached", 2, "next", wake, wake + 1))
    assert await db.live_cursor() != before


# --- workflow detail, list and queues -------------------------------------------


async def test_detail_carries_the_run_context(populated_db: DB) -> None:
    db, _ = populated_db
    await insert(
        db,
        "workflow_status",
        workflow(
            "wf",
            "ERROR",
            T0,
            started_at_epoch_ms=T0 + 5,
            workflow_timeout_ms=60_000,
            workflow_deadline_epoch_ms=T0 + 60_005,
            delay_until_epoch_ms=T0 + 2,
            application_version="1.0",
            deduplication_id="once",
            queue_partition_key="acme",
            priority=3,
            authenticated_user="ana",
            assumed_role="admin",
            class_name="Shop",
            config_name="eu",
            inputs='"legacy"',
        ),
        workflow("fork-a", "SUCCESS", T0 + 10, forked_from="wf"),
        workflow("fork-b", "PENDING", T0 + 20, forked_from="wf"),
    )
    call = {"positionalArgs": ["order-1"], "namedArgs": {}}
    await insert(
        db,
        "workflow_input",
        {"workflow_uuid": "wf", "inputs": json.dumps(call), "retention_timestamp": T0},
    )
    await insert(
        db,
        "operation_outputs",
        {
            "workflow_uuid": "wf",
            "function_id": 1,
            "function_name": "DBOS.writeStream",
            "started_at_epoch_ms": T0 + 6,
            "completed_at_epoch_ms": T0 + 7,
        },
    )

    def entry(key: str, offset: int, value: str) -> dict[str, object]:
        return {
            "workflow_uuid": "wf",
            "key": key,
            "value": json.dumps(value),
            "offset": offset,
            "function_id": 1,
            "serialization": "portable_json",
        }

    await insert(
        db,
        "streams",
        entry("tokens", 0, "a"),
        entry("tokens", 1, "b"),
        entry("tokens", 2, "c"),
        entry("tokens", 3, "__DBOS_STREAM_CLOSED__"),
        entry("logs", 0, "x"),
    )

    detail = await db.get_workflow_detail("wf")
    [row] = detail.family
    assert (row.created_ms, row.dispatched_ms, row.started_ms) == (T0, T0 + 5, T0 + 5)
    assert (row.deadline_ms, row.delay_until_ms) == (T0 + 60_005, T0 + 2)
    assert (row.application_version, row.deduplication_id) == ("1.0", "once")
    assert (row.queue_partition_key, row.priority) == ("acme", 3)
    assert (row.authenticated_user, row.assumed_role) == ("ana", "admin")
    assert (row.class_name, row.config_name, row.has_input) == ("Shop", "eu", True)
    assert [f.workflow_uuid for f in detail.forks] == ["fork-b", "fork-a"]
    assert {(s.key, s.entries, s.closed) for s in detail.streams} == {
        ("tokens", 3, True),
        ("logs", 1, False),
    }

    # The DBOS 3 table wins over the column it replaced.
    stored = await db.get_workflow_input("wf")
    assert stored is not None and json.loads(stored.inputs or "") == call
    assert await db.get_workflow_input("nope") is None

    values = await db.list_stream_values("wf", "tokens", 2)
    assert [(v.offset, json.loads(v.value), v.written_ms) for v in values] == [
        (1, "b", T0 + 7),
        (2, "c", T0 + 7),
    ]


@pytest.mark.parametrize("grouped", [True, False])
async def test_list_filters_on_exact_name_and_version(populated_db: DB, grouped: bool) -> None:
    db, _ = populated_db
    await insert(
        db,
        "workflow_status",
        workflow("a", "SUCCESS", T0, name="ship", application_version="1.0"),
        workflow("b", "SUCCESS", T0 + 1, name="ship_all", application_version="1.0"),
        workflow("c", "SUCCESS", T0 + 2, name="ship", application_version="1.1"),
    )
    by_name = await db.list_workflows(WorkflowFilters(name="ship", grouped=grouped))
    assert {r.workflow_uuid for r in by_name} == {"a", "c"}
    both = await db.list_workflows(WorkflowFilters(name="ship", version="1.0", grouped=grouped))
    assert [(r.workflow_uuid, r.application_version, r.created_ms) for r in both] == [
        ("a", "1.0", T0)
    ]


async def test_queues_report_partitions_and_backlog_age(populated_db: DB) -> None:
    db, _ = populated_db
    await insert(
        db,
        "queues",
        {
            "queue_id": "q-3",
            "name": "sync",
            "priority_enabled": False,
            "partition_queue": False,
            "polling_interval_sec": 1.0,
            "partition_concurrency": 2,
            "created_at": T0,
            "updated_at": T0,
        },
    )
    in_queue = {"queue_name": "sync", "queue_partition_key": "acme"}
    await insert(
        db,
        "workflow_status",
        workflow("s-1", "PENDING", T0, **in_queue),
        workflow("s-2", "ENQUEUED", T0 + 30, **in_queue),
        workflow("s-3", "ENQUEUED", T0 + 20, **in_queue),
        workflow("s-4", "DELAYED", T0 + 10, queue_name="sync"),
        workflow("s-5", "SUCCESS", T0 - 10, **in_queue),
    )
    queues = {q.name: q for q in await db.list_queues()}
    sync = queues["sync"]
    assert (sync.enqueued, sync.running, sync.delayed) == (2, 1, 1)
    assert sync.oldest_enqueued_ms == T0 + 20
    assert (sync.partition_concurrency, sync.partition_rate_limit_max) == (2, None)
    assert [(p.key, p.enqueued, p.running) for p in sync.partitions] == [("acme", 2, 1)]
    assert queues["plain-queue"].partitions == []
