import { describe, expect, it } from "vitest";
import { attention, calm } from "./attention.js";
import {
  activity,
  due,
  failure,
  HOUR,
  limits,
  live,
  liveRun,
  MINUTE,
  NOW,
  overview,
  queue,
  schedule,
  SECOND,
  stats,
  unread,
  version,
  waiting,
} from "./fixtures.js";

const look = (input: Partial<Parameters<typeof attention>[0]>) =>
  attention({ overview: null, live: null, activity: null, now: NOW, ...input });
const titles = (input: Parameters<typeof look>[0]) => look(input).map((i) => i.title);

const old = version({ version: "1.44.1", is_latest: false, last_started_ms: NOW - 5 * HOUR });
const usual = { fulfill_order: { runs: 300, p50_ms: 51 * SECOND, p95_ms: 97 * SECOND } };

describe("queues", () => {
  it("leads with runs that no worker will ever take", () => {
    const [first] = look({
      live: live({
        queues: [queue({ waiting: 6 })],
        waiting: [
          waiting({ version: "1.44.1", count: 6, oldest_ms: NOW - 5.4 * HOUR }),
        ],
        versions: [version(), old],
        runs: [liveRun({ started_ms: NOW - 28 * HOUR })],
        usual,
      }),
      overview: overview({ failures: [failure({ count: 300, last_ms: NOW })] }),
    });
    expect(first.title).toBe("Six run_billing_cycle runs are stuck");
    expect(first.explanation).toBe(
      "They were queued for version 1.44.1, and DBOS only hands a run to a worker on the same version. " +
        "The oldest has been waiting for 5 h 24 min.",
    );
    expect(first.action).toEqual({
      label: "Show the six runs",
      href: "#/runs/?name=run_billing_cycle&queue=billing&version=1.44.1&show=unfinished",
    });
  });

  it("says which version the workers of the queue run, if another", () => {
    const [item] = look({
      live: live({
        queues: [queue({ waiting: 1, started_on: [["1.44.1", NOW - MINUTE]] })],
        waiting: [waiting({ version: null, oldest_ms: NOW - 5 * MINUTE })],
        versions: [version(), { ...old, last_started_ms: NOW - MINUTE }],
      }),
    });
    expect(item.title).toBe("A run_billing_cycle run is stuck");
    expect(item.detail).toBe("Queued without a version, but the workers on billing run 1.44.1, not the latest.");
    expect(item.explanation).toBe(
      "It was queued without a version, and DBOS only hands it to a worker on the latest, 1.45.0. " +
        "The workers on billing run 1.44.1. It has been waiting for 5 min.",
    );
  });

  it("takes the partitions of a queue together", () => {
    const partition = (key: string, count: number) =>
      waiting({ queue_name: "crm", name: "sync", partition: key, count, oldest_ms: NOW - 4 * MINUTE });
    const found = look({
      live: live({
        queues: [queue({ name: "crm", waiting: 11, last_started_ms: NOW - 18 * MINUTE })],
        waiting: [partition("acme", 9), partition("hooli", 2)],
      }),
    });
    expect(found).toHaveLength(1);
    expect(found[0].title).toBe("Eleven sync runs aren’t starting");
    expect(found[0].detail).toBe(
      "The queue crm has room, but no worker has taken a run from it for 18 min.",
    );
  });

  it("leaves a busy queue alone", () => {
    expect(
      titles({
        live: live({
          queues: [queue({ limits: limits({ concurrency: 1 }), running: 1, waiting: 40 })],
          waiting: [waiting({ count: 40, oldest_ms: NOW - 3 * HOUR })],
        }),
      }),
    ).toEqual([]);
  });
});

describe("runs that are going", () => {
  it("measures a run against its own past", () => {
    const run = liveRun({ started_ms: NOW - 28 * HOUR, last_step: "validate_cart", version: "1.44.0" });
    const [item] = look({ live: live({ runs: [run], usual, versions: [version()] }) });
    expect(item.title).toBe("fulfill_order has been running for 28 h");
    expect(item.detail).toBe("Usually 51 s. It started on 1.44.0, and 1.45.0 is current.");
    expect(item.explanation).toContain("Nothing has finished since validate_cart.");
    expect(item.explanation).toContain("only a worker on that version can resume it");

    // Slower than usual isn't stuck, and without a past there is nothing to say.
    expect(titles({ live: live({ runs: [liveRun({ started_ms: NOW - 3 * MINUTE })], usual }) })).toEqual([]);
    const few = { fulfill_order: { ...usual.fulfill_order, runs: 4 } };
    expect(titles({ live: live({ runs: [run], usual: few }) })).toEqual([]);
  });

  it("warns before a run that is in trouble times out", () => {
    const run = liveRun({
      name: "support_agent",
      attempts: 3,
      started_ms: NOW - 48 * MINUTE,
      deadline_ms: NOW + 12 * MINUTE,
      wait: { kind: "message", until_ms: NOW + HOUR },
    });
    const [item, ...others] = look({ live: live({ runs: [run] }) });
    expect(item.title).toBe("support_agent times out in 12 min");
    expect(item.detail).toBe("Started three times, and still waiting for a message.");
    expect(item.explanation).toContain("DBOS cancels it at 14:48.");
    expect(others).toEqual([]);

    // Most runs with a timeout are done well before it.
    expect(titles({ live: live({ runs: [{ ...run, attempts: 1 }] }) })).toEqual([]);
  });

  it("makes one item of runs with the same trouble", () => {
    const runs = [1, 2, 3].map((h) => liveRun({ workflow_id: `r${h}`, started_ms: NOW - h * HOUR }));
    const [item, ...others] = look({ live: live({ runs, usual }) });
    expect(others).toEqual([]);
    expect(item.title).toBe("Three fulfill_order runs are taking far longer than usual");
    expect(item.detail).toMatch(/^One has been running for [123] h\.$/);
    expect(item.action.label).toBe("Show the three runs");
  });
});

describe("failures", () => {
  it("ranks what goes on above what is over", () => {
    const found = look({
      overview: overview({
        failures: [
          failure({ workflow_name: "pay", count: 8, last_ms: NOW - 4 * HOUR, message: "timed out" }),
          failure({ workflow_name: "sync", count: 12, last_ms: NOW - HOUR, message: "token expired" }),
        ],
      }),
    });
    expect(found.map((i) => [i.title, i.detail])).toEqual([
      ["sync failed 12 times", "token expired."],
      ["pay failed 8 times", "timed out. None since 10:36."],
    ]);
  });

  it("puts an error that went up to the parent on the child", () => {
    const found = look({
      overview: overview({
        failures: [
          failure({ workflow_name: "fulfill_order", count: 2, last_ms: NOW - HOUR - 40 }),
          failure({ workflow_name: "charge_card", count: 2, last_ms: NOW - HOUR }),
        ],
      }),
    });
    expect(found).toHaveLength(1);
    expect(found[0].title).toBe("charge_card failed twice");
    expect(found[0].detail).toBe("card declined. fulfill_order failed with it.");
  });

  it("sums up what failed once, a while ago", () => {
    const once = (workflow_name: string, last_ms = NOW - 9 * HOUR) =>
      failure({ workflow_name, last_ms, message: `${workflow_name} broke` });
    expect(
      titles({ overview: overview({ failures: [once("a"), once("b"), once("c", NOW - MINUTE)] }) }),
    ).toEqual(["c failed once", "Two other runs failed"]);
    expect(titles({ overview: overview({ failures: [once("a")] }) })).toEqual(["a failed once"]);
  });

  it("says when DBOS gave up", () => {
    const [item] = look({
      overview: overview({
        failures: [
          failure({
            workflow_name: "report",
            status: "MAX_RECOVERY_ATTEMPTS_EXCEEDED",
            message: null,
            error_type: null,
            count: 2,
          }),
        ],
      }),
    });
    expect(item.title).toBe("Two report runs gave up");
  });
});

describe("messages", () => {
  it("reports those that came after the end, not those still waiting to be read", () => {
    const found = look({
      overview: overview({
        unread: [
          unread({ topic: "delivery", created_ms: NOW - HOUR, rerun_id: "order-1-fork" }),
          unread({ topic: "delivery", created_ms: NOW - 1.5 * HOUR, rerun_id: "order-1-fork" }),
          unread({ workflow_id: "busy", status: "PENDING", completed_ms: null }),
          // Sent while it was still going: read or not, it wasn't too late.
          unread({ workflow_id: "done", created_ms: NOW - 3 * HOUR }),
        ],
      }),
    });
    expect(found.map((i) => i.title)).toEqual([
      "Two messages went to a fulfill_order run that had failed",
    ]);
    expect(found[0].detail).toBe("Its rerun never got them. They were about delivery.");
  });
});

describe("schedules", () => {
  const at = (h: number) => new Date(NOW).setHours(h, 0, 0, 0);

  it("points out a missed time when others ran", () => {
    const [item] = look({
      activity: activity({
        schedules: [
          schedule({ missed: [due(at(2))] }),
          schedule({ name: "rollup", ran: [due(at(2)), due(at(3))] }),
        ],
      }),
    });
    expect(item.title).toBe("nightly-report didn’t run");
    expect(item.detail).toBe("Nothing ran at 02:00, though other schedules did.");
  });

  it("makes one item of a stretch in which nothing ran at all", () => {
    const found = look({
      activity: activity({
        schedules: [
          schedule({ missed: [due(at(2))] }),
          schedule({ name: "rollup", missed: [due(at(1), at(3), 3)], ran: [due(at(9))] }),
        ],
      }),
    });
    expect(found.map((i) => i.title)).toEqual(["No schedule ran for a while"]);
    expect(found[0].detail).toBe("Nothing from 01:00 to 03:00, on 2 schedules.");
  });

  it("doesn't mind a paused one", () => {
    expect(titles({ activity: activity({ schedules: [schedule({ active: false, missed: [due(at(2))] })] }) })).toEqual([]);
  });
});

describe("when nothing is wrong", () => {
  it("says so with facts", () => {
    const quiet = overview({ current: stats({ started: 1200, succeeded: 1200 }) });
    const input = { overview: quiet, live: live({ running: 2 }), activity: null, now: NOW };
    expect(attention(input)).toEqual([]);
    expect(calm(input, "the last 24 hours")).toEqual({
      title: "Nothing needs attention",
      explanation: "1,200 runs started in the last 24 hours, and none failed. 2 are running now.",
    });
  });

  it("explains an empty database", () => {
    const input = { overview: overview(), live: live(), activity: null, now: NOW };
    expect(calm(input, "the last hour").title).toBe("No runs in the last hour");
  });
});
