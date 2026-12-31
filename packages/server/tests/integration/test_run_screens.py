"""The reads behind the run list, a workflow's own page, and queues and schedules,
on both dialects."""

from __future__ import annotations

import json
from dataclasses import replace
from datetime import UTC, datetime

import pytest
from dbos_argus import main
from dbos_argus.activity import (
    EMPTY_ACTIVITY_ROWS,
    ScheduleActivity,
    build_activity,
    read_activity_rows,
)
from dbos_argus.db import run_reads
from dbos_argus.db.base import ArgusDB
from dbos_argus.db.run_reads import RunScope
from dbos_argus.overview import build_overview, overview_query, read_unread
from dbos_argus.runs import (
    RunList,
    RunListRows,
    RunSection,
    build_run_list,
    read_run_list,
    search_runs,
)
from dbos_argus.usual import TimedCache, UsualTimes, usual_times
from dbos_argus.workflow_page import (
    EMPTY_WORKFLOW_PAGE_ROWS,
    build_workflow_page,
    read_workflow_page,
)

from .test_overview import DB, T0, insert, workflow

HOUR = 3_600_000
NOW = T0 + HOUR


def call(*args: object, **kwargs: object) -> str:
    return json.dumps({"positionalArgs": args, "namedArgs": kwargs})


def error(message: str) -> str:
    return json.dumps({"name": "Declined", "message": message})


def message(id_: str, to: str, at: int, text: object, *, read: bool = False) -> dict[str, object]:
    return {
        "message_uuid": id_,
        "destination_uuid": to,
        "topic": "note",
        "message": json.dumps(text),
        "created_at_epoch_ms": at,
        "serialization": "portable_json",
        "consumed": read,
    }


def step(id_: str, fn: int, name: str, start: int, end: int, **extra: object) -> dict[str, object]:
    return {
        "workflow_uuid": id_,
        "function_id": fn,
        "function_name": name,
        "started_at_epoch_ms": start,
        "completed_at_epoch_ms": end,
        "serialization": "portable_json",
        **extra,
    }


async def runs(db: ArgusDB, scope: RunScope | None = None, q: str | None = None) -> RunList:
    scope = scope or RunScope()
    rows = (
        await db.read(search_runs, scope, T0, q, missing=RunListRows())
        if q
        else await db.read(read_run_list, scope, T0, 2, missing=RunListRows())
    )
    return build_run_list("1h", T0, rows, UsualTimes(), NOW)


async def seed_runs(db: ArgusDB) -> None:
    await insert(
        db,
        "workflow_status",
        workflow("going", "PENDING", T0 - HOUR, started_at_epoch_ms=T0 - HOUR, inputs=call("a")),
        # Inside another run, so not listed.
        workflow("kid", "PENDING", T0 + 1, parent_workflow_id="going"),
        *(
            workflow(
                f"wait-{i}",
                "ENQUEUED",
                T0 + i,
                name="sync",
                queue_name="crm",
                priority=3 - i,
                queue_partition_key="acme" if i else "hooli",
                application_version="1.0",
                inputs=call(f"c-{i}"),
            )
            for i in range(3)
        ),
        *(
            workflow(
                f"bad-{i}",
                "ERROR",
                T0 + 100 + i,
                started_at_epoch_ms=T0 + 100 + i,
                completed_at=T0 + 200 + i,
                error=error(f"order {i} declined"),
                authenticated_user="ana@acme.io",
            )
            for i in range(3)
        ),
        workflow("lone", "ERROR", T0 + 90, completed_at=T0 + 95, error=error("disk full")),
        workflow("lone-2", "SUCCESS", T0 + 96, completed_at=T0 + 97, forked_from="lone"),
        workflow("old", "ERROR", T0 - 5, error=error("disk full")),
        *(
            workflow(
                f"ok-{i}",
                "SUCCESS",
                T0 + 300 + i,
                started_at_epoch_ms=T0 + 300 + i,
                completed_at=T0 + 400 + i,
                output=json.dumps({"total": i}),
            )
            for i in range(3)
        ),
        *(
            workflow(
                f"sched-tick-{i}",
                "SUCCESS",
                T0 + 500 + i,
                name="tick",
                schedule_name="tick",
                completed_at=T0 + 510 + i,
            )
            for i in range(4)
        ),
    )
    await insert(
        db,
        "notifications",
        message("m-1", "bad-1", T0 + 900, {"signed_by": "front desk"}),
        message("m-2", "ok-1", T0 + 350, "thanks", read=True),
        message("m-3", "bad-1", T0 - 1, "too early for the range"),
    )


async def test_run_list_puts_alike_runs_on_one_line(populated_db: DB) -> None:
    db, _ = populated_db
    await seed_runs(db)
    listed = await runs(db)

    [going] = [r for r in listed.unfinished.runs if r.workflow_id == "going"]
    assert (going.label, going.shape) == ('"a"', [("r", 0.0, 100.0)])
    assert "kid" not in {r.workflow_id for r in listed.unfinished.runs}
    [queued] = [f for f in listed.unfinished.folds if f.queue_name == "crm"]
    assert (queued.kind, queued.count, queued.first_ms) == ("queued", 3, T0)
    assert [(p.key, p.count) for p in queued.partitions] == [("acme", 2), ("hooli", 1)]
    # The order DBOS takes them in: the lowest priority number first.
    assert [r.workflow_id for r in queued.runs] == ["wait-2", "wait-1", "wait-0"]

    [declined] = listed.failed.folds
    assert (declined.count, declined.outcome) == (3, "order 2 declined")
    assert declined.times == [T0 + 102, T0 + 101, T0 + 100]
    assert [r.unread for r in declined.runs] == [0, 2, 0]
    [lone] = listed.failed.runs
    assert (lone.outcome, lone.error_type, lone.rerun_id) == ("disk full", "Declined", "lone-2")
    assert (listed.failed.count, listed.failed.shown) == (4, 4)

    # Two at most, as asked, and every scheduled one on a line per schedule.
    assert [r.workflow_id for r in listed.finished.runs] == ["ok-2", "ok-1"]
    assert listed.finished.runs[0].outcome == "total: 2"
    [tick] = listed.finished.folds
    assert (tick.kind, tick.schedule_name, tick.count) == ("scheduled", "tick", 4)
    assert (listed.finished.count, listed.finished.shown) == (8, 6)
    assert len({queued.key, declined.key, tick.key}) == 3

    # Only what arrived in the range, unless the run is still going, as is the one
    # the fixture's own message went to.
    assert [(m.message_id, m.text, m.run.workflow_id) for m in listed.unread] == [
        ("m-1", 'signed_by: "front desk"', "bad-1"),
        ("msg-1", "payload", "wf-child-pending"),
    ]


async def test_run_list_scope(populated_db: DB) -> None:
    db, _ = populated_db
    await seed_runs(db)
    crm = await runs(db, RunScope(queue_name="crm"))
    assert (crm.unfinished.count, crm.failed.count, crm.finished.count) == (3, 0, 0)
    assert (await runs(db, RunScope(version="1.0"))).unfinished.count == 3
    assert (await runs(db, RunScope(name="tick"))).finished.count == 4


async def test_run_list_of_one_application(populated_db: DB) -> None:
    db, _ = populated_db

    def deployed(version: str, app: str | None, at: int) -> dict[str, object]:
        return {
            "version_id": version,
            "version_name": version,
            "version_timestamp": at,
            "created_at": at,
            "application_name": app,
        }

    await insert(
        db,
        "application_versions",
        deployed("orders-1", "orders", T0 + 1),
        deployed("billing-1", "billing", T0 + 2),
        deployed("billing-2", "billing", T0 + 3),
        deployed("shared-1", None, T0 + 4),
    )
    await insert(
        db,
        "workflow_status",
        workflow("o-1", "PENDING", T0 + 1, application_name="orders"),
        workflow("o-2", "SUCCESS", T0 + 2, application_name="orders", completed_at=T0 + 9),
        workflow("b-1", "PENDING", T0 + 3, application_name="billing"),
        workflow("b-2", "ERROR", T0 + 4, application_name="billing", error=error("no funds")),
        workflow("nobody", "PENDING", T0 + 5),
    )

    async def listed(app: str | None, q: str = "") -> RunList:
        return await main.fetch_runs(main.RunListParams(range="24h", application_name=app, q=q))

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(main, "db", db)
        patch.setattr(main, "_now_ms", lambda: NOW)
        orders, billing, every = await listed("orders"), await listed("billing"), await listed(None)
        found, elsewhere = await listed("billing", "funds"), await listed("orders", "funds")

    def ids(section: RunSection) -> set[str]:
        return {r.workflow_id for r in section.runs}

    assert ids(orders.unfinished) == {"o-1"}
    assert ids(orders.finished) == {"o-2"}
    assert orders.failed.count == 0
    assert (billing.unfinished.count, billing.failed.count, billing.finished.count) == (1, 1, 0)
    # A run that no application claimed is only in the full list.
    assert {"o-1", "b-1", "nobody"} <= ids(every.unfinished)
    assert {r.application_name for r in every.unfinished.runs} >= {"orders", "billing", None}

    # The other application stays on offer, but its deploys are not this one's.
    assert orders.applications == billing.applications == every.applications
    assert set(orders.applications) >= {"billing", "orders"}
    assert [v for v, _ in orders.deploys] == ["orders-1", "shared-1"]
    assert [v for v, _ in billing.deploys] == ["billing-1", "billing-2", "shared-1"]

    assert (found.failed.count, elsewhere.failed.count) == (1, 0)


async def test_search_looks_inside_payloads(populated_db: DB) -> None:
    db, _ = populated_db
    await seed_runs(db)

    async def found(q: str) -> set[str]:
        listed = await runs(db, q=q)
        sections = (listed.unfinished, listed.failed, listed.finished)
        rows = [r for s in sections for r in s.runs]
        rows += [r for s in sections for f in s.folds for r in f.runs]
        assert sum(s.count for s in sections) == len(rows)
        return {r.workflow_id for r in rows}

    assert await found("C-1") == {"wait-1"}
    assert await found("ana@acme") == {"bad-0", "bad-1", "bad-2"}
    assert await found("order 2") == {"bad-2"}
    assert await found("total: 1") == {"ok-1"}
    assert await found("hooli") == {"wait-0"}
    assert await found("nothing like it") == set()
    # Outside the range, but somebody has its ID.
    assert await found("old") == {"old"}

    [via_message] = (await runs(db, q="front desk")).failed.runs
    assert via_message.matched_message == 'note signed_by: "front desk"'


async def test_search_takes_a_short_id_as_the_console_shows_it(
    populated_db: DB, monkeypatch: pytest.MonkeyPatch
) -> None:
    db, _ = populated_db
    monkeypatch.setattr(main, "db", db)
    monkeypatch.setattr(main, "_now_ms", lambda: NOW)
    monkeypatch.setattr(main, "_usual", TimedCache(0))
    run = "01a2bf1f-e616-7459-ab05-ca8fd2547a97"
    await insert(
        db,
        "workflow_status",
        workflow(run, "SUCCESS", T0 + 5, completed_at=T0 + 9),
        workflow(f"{run}-3", "SUCCESS", T0 + 6, completed_at=T0 + 9),
    )

    async def found(q: str) -> set[str]:
        listed = await main.fetch_runs(main.RunListParams(range="24h", q=q))
        rows = [*listed.finished.runs, *(r for f in listed.finished.folds for r in f.runs)]
        return {r.workflow_id for r in rows}

    assert await found("…d2547a97") == {run, f"{run}-3"}
    assert await found(" …d2547a97-3 ") == {f"{run}-3"}


async def test_overview_messages_name_the_run_they_went_to(populated_db: DB) -> None:
    db, _ = populated_db
    await seed_runs(db)
    await insert(db, "notifications", message("m-4", "lone", T0 + 950, {"note": "hi"}))
    query = overview_query("1h", NOW)
    unread = await db.read(read_unread, T0, missing=[])
    overview = build_overview("1h", query, await db.get_overview(query), unread)
    late = {m.workflow_id: m for m in overview.unread}
    assert (late["bad-1"].text, late["bad-1"].status) == ('signed_by: "front desk"', "ERROR")
    assert late["bad-1"].completed_ms == T0 + 201
    assert late["lone"].rerun_id == "lone-2"


async def test_workflow_page(populated_db: DB) -> None:
    db, _ = populated_db
    limit = 60_000

    def order(id_: str, at: int, waits: int, status: str = "SUCCESS", **extra: object):
        end = at + 1_000 + waits
        return workflow(
            id_, status, at, name="order", started_at_epoch_ms=at, completed_at=end, **extra
        )

    await insert(
        db,
        "workflow_status",
        order("a", T0 + 10, 5_000, application_version="1.0"),
        order("b", T0 + 20, limit, application_version="1.1"),
        order("c", T0 + 30, 0, "ERROR", error=error("no funds"), inputs=call("ord-c")),
        workflow("c-fork-1", "CANCELLED", T0 - 3, name="order", forked_from="c"),
        # Still going since before the range, and past a wait that ran out.
        workflow("old", "PENDING", T0 - limit, name="order", started_at_epoch_ms=T0 - limit),
        workflow("before", "SUCCESS", T0 - 1, name="order"),
        *(
            workflow(
                f"pay-{i}",
                "SUCCESS",
                at,
                name="pay",
                parent_workflow_id=i,
                started_at_epoch_ms=at + queued,
            )
            for i, at, queued in (("a", T0 + 10, 0), ("b", T0 + 20, 900), ("c", T0 + 30, 0))
        ),
    )
    for id_, at, waits in (
        ("a", T0 + 10, 5_000),
        ("b", T0 + 20, limit),
        ("old", T0 - limit, limit),
    ):
        wake = str((at + 1_000 + limit) / 1000)
        await insert(
            db,
            "operation_outputs",
            step(id_, 1, "pay", at, at + 1, child_workflow_id=f"pay-{id_}"),
            step(id_, 2, "DBOS.getResult", at + 1, at + 1_000, child_workflow_id=f"pay-{id_}"),
            # The worker of "b" was restarted while it waited. DBOS notes the start of the
            # attempt that got to the end of the wait, and keeps the first timeout.
            step(
                id_, 3, "DBOS.recv", at + (waits if id_ == "b" else 0) + 1_000, at + 1_000 + waits
            ),
            step(id_, 4, "DBOS.sleep", at + 1_000, at + 1_000, output=wake),
        )
    await insert(
        db,
        "operation_outputs",
        step("c", 1, "pay", T0 + 30, T0 + 31, child_workflow_id="pay-c"),
        step(
            "c", 2, "DBOS.getResult", T0 + 31, T0 + 900, child_workflow_id="pay-c", error=error("x")
        ),
    )

    rows = await db.read(read_workflow_page, "order", T0, missing=EMPTY_WORKFLOW_PAGE_ROWS)
    page = build_workflow_page("order", "1h", T0, NOW, rows)
    assert (page.stats.started, page.stats.failed) == (3, 1)
    assert [r.workflow_id for r in page.runs] == ["old", "a", "b", "c"]
    _, a, b, _ = page.runs
    assert (a.queued_ms, a.work_ms, a.wait_ms) == (0, 1_000, 5_000)
    assert (a.timed_out_ms, a.queued_for) == (None, None)
    # The payment was still in its queue for most of the wait for it.
    assert (b.queued_ms, b.queued_for) == (899, "pay")
    assert (b.timed_out_ms, page.timed_out, page.wait_limit_ms) == (limit, 1, limit)

    assert [(s.name, s.kind, s.runs, s.failed) for s in page.steps] == [
        ("pay", "child", 2, 1),
        ("DBOS.recv", "message", 2, 0),
    ]
    assert [s.p50_ms for s in page.steps] == [1_000, (5_000 + limit) // 2]
    [failure] = page.failures
    assert (failure.label, failure.stopped_at, failure.message) == ('"ord-c"', "pay", "no funds")
    assert (failure.rerun_id, failure.rerun_status) == ("c-fork-1", "CANCELLED")
    assert {v.version for v in page.versions} == {"1.0", "1.1"}

    pay = await db.read(read_workflow_page, "pay", T0, missing=EMPTY_WORKFLOW_PAGE_ROWS)
    assert build_workflow_page("pay", "1h", T0, NOW, pay).parents == ["order"]
    none = await db.read(read_workflow_page, "nobody", T0, missing=EMPTY_WORKFLOW_PAGE_ROWS)
    assert none.runs == []


async def test_failures_in_rounds_that_no_run_got_through(populated_db: DB) -> None:
    db, _ = populated_db
    await insert(
        db,
        "workflow_status",
        workflow("good", "SUCCESS", T0, name="mail", started_at_epoch_ms=T0, completed_at=T0 + 50),
        workflow("bad", "ERROR", T0, name="mail", started_at_epoch_ms=T0, completed_at=T0 + 50),
    )
    await insert(
        db,
        "operation_outputs",
        step("good", 1, "send", T0, T0 + 10),
        step("good", 2, "record", T0 + 10, T0 + 20),
        # Sent the first one, and then tried the second one twice.
        step("bad", 1, "send", T0, T0 + 10),
        step("bad", 2, "send", T0 + 10, T0 + 20, error=error("x")),
        step("bad", 3, "send", T0 + 20, T0 + 30, error=error("x")),
        # Only ever happens to those that fail.
        step("bad", 4, "give_up", T0 + 30, T0 + 40, error=error("x")),
    )
    rows = await db.read(read_workflow_page, "mail", T0, missing=EMPTY_WORKFLOW_PAGE_ROWS)
    page = build_workflow_page("mail", "1h", T0, NOW, rows)
    assert [(s.name, s.runs, s.failed) for s in page.steps] == [("send", 1, 2), ("record", 1, 0)]


def tick(due_ms: int, **extra: object) -> dict[str, object]:
    """A run the way DBOS's scheduler creates it: the due time is in its ID."""
    due = datetime.fromtimestamp(due_ms / 1000, UTC).isoformat()
    return workflow(
        f"sched-tick-{due}",
        "SUCCESS",
        due_ms + 40,
        name="tick",
        schedule_name="tick",
        queue_name="ticks",
        started_at_epoch_ms=due_ms + 90,
        completed_at=due_ms + 1_090,
        **extra,
    )


async def test_activity(populated_db: DB) -> None:
    db, _ = populated_db
    minute = 60_000
    start = T0 // (10 * minute) * 10 * minute + 10 * minute
    now = start + 65 * minute
    # Due every ten minutes. Nothing ran the third time, and the last is just due.
    ran = [start + i * 10 * minute for i in (0, 1, 3, 4, 5, 6)]
    await insert(
        db,
        "workflow_status",
        *(tick(at) for at in ran),
        workflow("top", "SUCCESS", start, name="parent"),
        # Delayed for a second, then waited twelve.
        workflow(
            "slow",
            "SUCCESS",
            start + 5,
            queue_name="mail",
            parent_workflow_id="top",
            delay_until_epoch_ms=start + 1_005,
            started_at_epoch_ms=start + 13_005,
            completed_at=start + 14_000,
        ),
        workflow("held", "PENDING", start, queue_name="mail", started_at_epoch_ms=start + 100),
        workflow("next", "ENQUEUED", start + minute, queue_name="mail"),
    )
    schedule = {
        "workflow_name": "tick",
        "schedule": "*/10 * * * *",
        "context": "null",
        "automatic_backfill": False,
    }
    await insert(
        db,
        "workflow_schedules",
        {"schedule_id": "s-1", "schedule_name": "tick", "status": "ACTIVE", **schedule},
        {"schedule_id": "s-2", "schedule_name": "never", "status": "PAUSED", **schedule},
    )

    rows = await db.read(read_activity_rows, start - 1, now, missing=EMPTY_ACTIVITY_ROWS)
    activity = build_activity(
        "1h", start - 1, now, rows, await db.list_queues(), await db.list_schedules()
    )

    schedules = {s.name: s for s in activity.schedules}
    ticks = schedules["tick"]
    assert (ticks.words, ticks.active, ticks.usual_ms) == ("Every 10 min", True, 1_000)
    assert ticks.ran == [(at, at, 1) for at in ran]
    assert ticks.missed == [(start + 20 * minute,) * 2 + (1,)]
    assert ticks.upcoming == [(start + m * minute,) * 2 + (1,) for m in (70, 80)]
    assert ticks.next_ms == start + 70 * minute
    assert [r.status for r in ticks.recent].count(None) == 1
    # It has never run, so nothing says it already existed at any due time.
    never = schedules["never"]
    assert (never.active, never.missed, never.upcoming, never.recent) == (False, [], [], [])

    queues = {q.name: q for q in activity.queues}
    mail = queues["mail"]
    assert (mail.taken, mail.limits, mail.wait_max_ms, mail.slow) == (2, None, 12_000, 1)
    assert {(at, wait) for at, wait, _ in mail.runs} == {(start, 100), (start + 1_005, 12_000)}
    assert mail.waits == [100, 12_000]
    assert [h.workflow_id for h in mail.holding] == ["held"]
    assert {(s.kind, s.name, s.count) for s in mail.sources} == {
        ("app", None, 2),
        ("workflow", "parent", 1),
    }
    assert [(s.kind, s.name) for s in queues["ticks"].sources] == [("schedule", "tick")]
    assert max(s.peak_waiting for s in activity.slices) >= 2


async def test_schedule_times_are_judged_from_the_first_known_run(populated_db: DB) -> None:
    db, _ = populated_db
    minute = 60_000
    start = T0 // (10 * minute) * 10 * minute
    now = start + 60 * minute + 5_000
    by_hand = tick(start + 45 * minute) | {
        "workflow_uuid": "sched-tick-trigger-2025-06-15T15:45:00+00:00"
    }
    await insert(
        db,
        "workflow_status",
        # Under an expression it no longer has.
        tick(start + 5 * minute),
        tick(start + 20 * minute),
        by_hand,
        tick(start + 40 * minute),
    )
    await insert(
        db,
        "workflow_schedules",
        {
            "schedule_id": "s-1",
            "schedule_name": "tick",
            "status": "PAUSED",
            "workflow_name": "tick",
            "schedule": "*/10 * * * *",
            "context": "null",
            "automatic_backfill": False,
        },
    )
    rows = await db.read(read_activity_rows, start - 1, now, missing=EMPTY_ACTIVITY_ROWS)
    activity = build_activity(
        "1h", start - 1, now, rows, await db.list_queues(), await db.list_schedules()
    )
    [ticks] = [s for s in activity.schedules if s.name == "tick"]
    # Not 10 past, before which the expression was another one, and not the last
    # one, which may still turn up.
    assert ticks.missed == [(start + m * minute,) * 2 + (1,) for m in (30, 50)]
    assert ticks.ran == [(start + m * minute,) * 2 + (1,) for m in (5, 20, 40)]
    assert ticks.by_hand == [start + 45 * minute + 40]
    assert (ticks.upcoming, ticks.next_ms) == ([], None)


async def test_a_schedule_that_runs_often_is_sent_as_stretches(populated_db: DB) -> None:
    db, _ = populated_db
    minute, hour = 60_000, 3_600_000
    now = T0 // hour * hour + 30 * minute
    # Every minute for three hours, but for the ten minutes when nothing ran.
    first = now - 3 * hour
    gap = range(now - 60 * minute, now - 50 * minute, minute)
    due = [t for t in range(first, now - minute, minute) if t not in gap]
    await insert(
        db,
        "workflow_status",
        *(tick(at) | ({"status": "ERROR"} if at == due[5] else {}) for at in due),
    )
    await insert(
        db,
        "workflow_schedules",
        {
            "schedule_id": "s-1",
            "schedule_name": "tick",
            "status": "ACTIVE",
            "workflow_name": "tick",
            "schedule": "* * * * *",
            "context": "null",
            "automatic_backfill": False,
        },
    )

    async def ticks(limit: int) -> ScheduleActivity:
        rows = await db.read(read_activity_rows, now - 24 * hour, now, missing=EMPTY_ACTIVITY_ROWS)
        runs = [r for r in rows.schedule_runs if r.schedule_name == "tick"]
        cut = replace(rows, schedule_limit=limit, schedule_runs=runs[:limit])
        activity = build_activity("24h", now - 24 * hour, now, cut, [], await db.list_schedules())
        [found] = [s for s in activity.schedules if s.name == "tick"]
        return found

    all_of_them = await ticks(10_000)
    # A chart of thirty hours can't tell marks apart that are a minute from each other.
    assert all_of_them.ran == [
        (first, gap[0] - minute, 120),
        (gap[-1] + minute, due[-1], len(due) - 120),
    ]
    assert all_of_them.missed == [(gap[0], gap[-1], 10)]
    assert (all_of_them.failed, all_of_them.truncated_ms) == ([due[5]], None)
    assert all_of_them.upcoming == [(now + minute, now + 6 * hour, 360)]

    newest = await ticks(100)
    assert (newest.truncated_ms, newest.failed) == (due[-100], [])
    assert sum(n for *_, n in newest.ran) == 100
    assert newest.missed == all_of_them.missed
    assert newest.upcoming == [(now + minute, now + 6 * hour, 100)]


async def test_a_run_says_what_each_of_its_family_was_doing(
    populated_db: DB, monkeypatch: pytest.MonkeyPatch
) -> None:
    db, _ = populated_db
    monkeypatch.setattr(main, "db", db)
    monkeypatch.setattr(main, "_now_ms", lambda: T0 + 20_000)
    monkeypatch.setattr(main, "_usual", TimedCache(0))
    await insert(
        db,
        "workflow_status",
        workflow("parent", "PENDING", T0, started_at_epoch_ms=T0 + 100, inputs=call("a", n=1)),
        workflow(
            "child",
            "ERROR",
            T0 + 1_000,
            parent_workflow_id="parent",
            started_at_epoch_ms=T0 + 5_000,
            completed_at=T0 + 9_000,
            error=error("no card"),
        ),
    )
    await insert(
        db,
        "operation_outputs",
        step("parent", 1, "load", T0 + 200, T0 + 900),
        step("parent", 2, "charge", T0 + 1_000, T0 + 1_001, child_workflow_id="child"),
        step("parent", 3, "DBOS.getResult", T0 + 1_001, T0 + 9_050, child_workflow_id="child"),
        step("child", 1, "pay", T0 + 5_000, T0 + 9_000, error=error("no card")),
    )
    await insert(db, "notifications", message("m-9", "parent", T0 + 9_500, {"by": "kai"}))

    # The whole family, whichever run of it is asked for.
    for asked in ("parent", "child"):
        detail = await main.fetch_workflow_detail(asked)
        assert detail is not None
        parent, child = detail.family
        assert (parent.label, child.error_message) == ('"a", n=1', "no card")
        assert [
            (p.kind, p.start_ms - T0, p.end_ms and p.end_ms - T0) for p in parent.phases if p.end_ms
        ] == [
            ("queued", 0, 100),
            ("work", 200, 900),
            ("work", 1_000, 1_001),
            # Until a worker took the child, waiting for it was queueing.
            ("queued", 1_001, 5_000),
            ("child", 5_000, 9_050),
        ]
        assert [(p.kind, p.end_ms) for p in parent.phases][-1] == ("running", None)
        assert [p.kind for p in child.phases] == ["queued", "failed"]
        assert [(s.workflow_id, s.error_message) for s in detail.steps if s.has_error] == [
            ("child", "no card")
        ]
        assert [(m.topic, m.consumed) for m in detail.messages] == [("note", False)]
    assert await main.fetch_workflow_detail("nobody") is None


async def test_a_fork_only_did_what_came_after_the_steps_it_took_over(
    populated_db: DB, monkeypatch: pytest.MonkeyPatch
) -> None:
    db, _ = populated_db
    monkeypatch.setattr(main, "db", db)
    monkeypatch.setattr(main, "_now_ms", lambda: T0 + 20_000)
    monkeypatch.setattr(main, "_usual", TimedCache(0))
    copied = (
        step("fork", 1, "load", T0 + 100, T0 + 900),
        step("fork", 2, "pay", T0 + 900, T0 + 950),
    )
    await insert(
        db,
        "workflow_status",
        workflow("fork", "SUCCESS", T0 + 9_000, forked_from="first", completed_at=T0 + 9_500,
                 started_at_epoch_ms=T0 + 9_100),
        workflow("queued", "ENQUEUED", T0 + 9_000, forked_from="first"),
    )  # fmt: skip
    await insert(
        db,
        "operation_outputs",
        *copied,
        step("fork", 3, "ship", T0 + 9_100, T0 + 9_400),
        *({**s, "workflow_uuid": "queued"} for s in copied),
    )

    fork = await main.fetch_workflow_detail("fork")
    assert fork is not None
    assert [(s.function_name, s.copied) for s in fork.steps] == [
        ("load", True),
        ("pay", True),
        ("ship", False),
    ]
    assert [(p.kind, p.start_ms - T0, (p.end_ms or 0) - T0) for p in fork.family[0].phases] == [
        ("queued", 9_000, 9_100),
        ("work", 9_100, 9_400),
    ]
    queued = await main.fetch_workflow_detail("queued")
    assert queued is not None
    assert [(p.kind, p.end_ms) for p in queued.family[0].phases] == [("queued", None)]

    own = await db.read(run_reads.read_steps, ["fork", "queued"], missing={})
    assert {k: [s.function_name for s in v] for k, v in own.items()} == {
        "fork": ["ship"],
        "queued": [],
    }


async def test_every_screen_counts_from_the_same_moment(
    populated_db: DB, monkeypatch: pytest.MonkeyPatch
) -> None:
    db, _ = populated_db
    # Ten minutes into a half hour, which is how wide the columns of a day are.
    now = T0 - T0 % (HOUR // 2) + 10 * 60_000
    day_ago = now - 24 * HOUR
    monkeypatch.setattr(main, "db", db)
    monkeypatch.setattr(main, "_now_ms", lambda: now)
    monkeypatch.setattr(main, "_usual", TimedCache(0))
    await insert(
        db,
        "workflow_status",
        *(
            workflow(
                f"day-{i}",
                "SUCCESS",
                day_ago + minutes * 60_000,
                name="sync",
                queue_name="crm",
                started_at_epoch_ms=day_ago + minutes * 60_000 + 5,
                completed_at=day_ago + minutes * 60_000 + 9,
            )
            for i, minutes in enumerate((-1, 1, 19, 21, 300))
        ),
    )

    overview = await main.fetch_overview("24h")
    runs_ = await main.fetch_runs(main.RunListParams(range="24h"))
    activity = await main.fetch_activity("24h")
    page = await main.fetch_workflow_page("sync", "24h")
    assert page is not None
    assert {p.since_ms for p in (overview, runs_, activity, page)} == {day_ago + 20 * 60_000}
    assert (overview.current.started, runs_.finished.count) == (2, 2)
    assert (activity.taken, page.stats.started) == (2, 2)


async def test_usual_times_come_from_successful_runs(populated_db: DB) -> None:
    db, _ = populated_db
    await insert(
        db,
        "workflow_status",
        *(
            workflow(
                f"u-{i}",
                "SUCCESS",
                T0 + i,
                name="u",
                queue_name="uq",
                started_at_epoch_ms=T0 + i + 50,
                completed_at=T0 + i + 50 + took,
            )
            for i, took in enumerate((9_999, 100, 200, 300))
        ),
        workflow("u-bad", "ERROR", T0 + 9, name="u", completed_at=T0 + 90_000),
    )
    # The newest three, which leaves the slow first one out.
    recent = await db.read(run_reads.read_recent_successes, T0, 3, missing=[])
    usual = usual_times(r for r in recent if r.name == "u")
    assert (usual.workflows["u"].runs, usual.workflows["u"].p50_ms) == (3, 200)
    assert usual.queues["uq"].p50_ms == 50
