import { describe, expect, it } from "vitest";
import { HOUR, limits, live, liveRun, MINUTE, NOW, queue, SECOND, version, waiting } from "./fixtures.js";
import {
  laneOf,
  lanes,
  limitsInWords,
  queueRows,
  rateLimit,
  waitingInShort,
  whyWaiting,
} from "./queues.js";

const only = (l: Parameters<typeof live>[0]) => lanes(live(l), NOW)[0];
const OLD = { version: "1.44.1", latest_version: "1.45.0" };

describe("why runs wait", () => {
  it("blames the version once nothing has run on it for a while", () => {
    const lane = only({
      queues: [queue()],
      waiting: [waiting({ ...OLD, count: 6, oldest_ms: NOW - 5 * HOUR })],
      versions: [version(), version({ version: "1.44.1", is_latest: false, last_started_ms: NOW - 5 * HOUR })],
    });
    expect(lane.reason).toMatchObject({ kind: "version", version: "1.44.1", current: "1.45.0" });
    expect(lane.stuck).toBe(true);
    expect(waitingInShort(lane.count, lane)).toBe("6 waiting for a 1.44.1 worker");
    expect(whyWaiting(lane, NOW)).toBe("Queued for 1.44.1, and no worker has run that since 09:36");
  });

  it("doesn't blame a version that is still being run", () => {
    const lane = only({
      queues: [queue()],
      waiting: [waiting({ ...OLD, oldest_ms: NOW - 5 * MINUTE })],
      versions: [version(), version({ version: "1.44.1", is_latest: false, last_started_ms: NOW - 10 * SECOND })],
    });
    expect(lane.reason.kind).toBe("idle");
  });

  it("knows that a run without a version needs a worker on the latest", () => {
    // The latest was registered by a process that takes no runs.
    const versions = [version({ last_started_ms: null }), version({ version: "1.44.1", is_latest: false })];
    const queues = [queue({ last_started_ms: NOW - SECOND, started_on: [["1.44.1", NOW - SECOND]] })];
    const lane = only({ queues, versions, waiting: [waiting({ version: null })] });
    expect(lane).toMatchObject({ version: null, stuck: true });
    expect(lane.reason).toMatchObject({ kind: "version", version: "1.45.0", current: "1.44.1", unversioned: true });
    expect(whyWaiting(lane, NOW)).toBe(
      "Queued without a version, and no worker has run the latest, 1.45.0, in the last day",
    );
    // As stuck as one that was queued for that version.
    const same = only({ queues, versions, waiting: [waiting()] });
    expect(whyWaiting(same, NOW)).toBe("Queued for 1.45.0, and no worker has run that in the last day");
  });

  it("doesn't blame the latest version while nothing runs at all", () => {
    const versions = [version({ last_started_ms: NOW - 3 * HOUR })];
    expect(only({ queues: [queue()], versions, waiting: [waiting({ version: null })] }).reason.kind).toBe("idle");
  });

  it("sees that the workers of a queue run another version than the rest", () => {
    const versions = [version(), version({ version: "1.44.1", is_latest: false, last_started_ms: NOW - MINUTE })];
    const on = (started_on: [string, number][]) => [queue({ last_started_ms: NOW - MINUTE, started_on })];
    const queues = on([["1.44.1", NOW - MINUTE], ["1.45.0", NOW - 3 * HOUR]]);
    const lane = only({ queues, versions, waiting: [waiting()] });
    expect(lane.reason).toMatchObject({ kind: "version", onQueue: true, lastStart: NOW - 3 * HOUR });
    expect(whyWaiting(lane, NOW)).toBe("Queued for 1.45.0, but the workers on billing run 1.44.1");
    expect(whyWaiting(only({ queues, versions, waiting: [waiting({ version: null })] }), NOW)).toBe(
      "Queued without a version, but the workers on billing run 1.44.1, not the latest",
    );
    // Both versions take runs from it.
    const shared = on([["1.44.1", NOW - MINUTE], ["1.45.0", NOW - 2 * MINUTE]]);
    expect(only({ queues: shared, versions, waiting: [waiting()] }).reason.kind).toBe("soon");
    // What another application started on a queue of the same name.
    const others = [version(), version({ version: "7", application_name: "billing", last_started_ms: NOW })];
    const theirs = on([["7", NOW]]);
    expect(only({ queues: theirs, versions: others, waiting: [waiting()] }).reason.kind).toBe("soon");
  });

  it("nor one whose runs hold the slots", () => {
    const lane = only({
      queues: [queue({ limits: limits({ concurrency: 1 }), running: 1 })],
      runs: [liveRun({ queue_name: "billing", version: "1.44.1" })],
      waiting: [waiting(OLD)],
      versions: [version()],
    });
    expect(lane.reason.kind).toBe("full");
    expect(lane.stuck).toBe(false);
  });

  it("counts full slots as a queue doing its job, however long that takes", () => {
    const lane = only({
      queues: [queue({ name: "reports", limits: limits({ concurrency: 1 }), running: 1 })],
      waiting: [waiting({ queue_name: "reports", count: 5, oldest_ms: NOW - 9 * MINUTE })],
    });
    expect(lane.stuck).toBe(false);
    expect(waitingInShort(5, lane)).toBe("5 waiting behind 1 slot");
    expect(whyWaiting(lane, NOW)).toBe("One at a time, behind the run that has the slot");
  });

  it("notices when there is room and nothing starts", () => {
    const l = { queues: [queue()], waiting: [waiting({ count: 11, oldest_ms: NOW - 4 * MINUTE })] };
    expect(only(l).reason).toEqual({ kind: "idle", lastStart: NOW - 2 * HOUR });
    expect(waitingInShort(11, only(l))).toBe("11 waiting, though slots are free");
    // Slots nobody knows of can't be called free.
    const undeclared = only({ ...l, queues: [queue({ limits: null })] });
    expect(waitingInShort(11, undeclared)).toBe("11 waiting, and nothing takes them");
  });

  it("gives a queue time before it says anything", () => {
    expect(only({ queues: [queue()], waiting: [waiting({ oldest_ms: NOW - 50 * SECOND })] }).reason.kind).toBe("soon");
    // This one usually takes a minute or two.
    const slow = queue({ usual_wait: { runs: 9, p50_ms: MINUTE, p95_ms: 2 * MINUTE } });
    expect(only({ queues: [slow], waiting: [waiting({ oldest_ms: NOW - 9 * MINUTE })] }).reason.kind).toBe("soon");
  });

  it("recognizes a rate limit by a start within its period", () => {
    const limited = queue({
      limits: limits({ rate_limit_max: 1, rate_limit_period_sec: 3600 }),
      last_started_ms: NOW - 20 * MINUTE,
    });
    const lane = only({ queues: [limited], waiting: [waiting({ oldest_ms: NOW - 15 * MINUTE })] });
    expect(lane.reason.kind).toBe("rate");
    expect(whyWaiting(lane, NOW)).toBe("At most 1 an hour");
  });

  it("keeps partitions apart, each with its own slots", () => {
    const crm = queue({
      name: "crm",
      limits: limits({ partitioned: true, partition_concurrency: 2 }),
      running: 2,
      partitions: [{ key: "acme", waiting: 9, running: 2 }, { key: "hooli", waiting: 2, running: 0 }],
    });
    const [acme, hooli] = lanes(
      live({
        queues: [crm],
        waiting: [
          waiting({ queue_name: "crm", partition: "acme", count: 9, oldest_ms: NOW - 5 * MINUTE }),
          waiting({ queue_name: "crm", partition: "hooli", count: 2, oldest_ms: NOW - 4 * MINUTE }),
        ],
      }),
      NOW,
    );
    expect(acme).toMatchObject({ partition: "acme", reason: { kind: "full" }, slots: { used: 2, total: 2 } });
    expect(hooli).toMatchObject({ partition: "hooli", reason: { kind: "idle" }, slots: { used: 0 } });
  });

  it("expects no more of a new run than of the ones before it", () => {
    const partition = (key: string, age: number) =>
      waiting({ queue_name: "crm", partition: key, oldest_ms: NOW - age });
    const found = lanes(
      live({
        queues: [queue({ name: "crm" })],
        waiting: [partition("acme", 4 * MINUTE), partition("hooli", 30 * SECOND)],
      }),
      NOW,
    );
    expect(found.map((l) => l.reason.kind)).toEqual(["idle", "idle"]);
    expect(found.every((l) => l.stuck)).toBe(true);
  });

  it("lists runs the way DBOS takes them: lower priority numbers first, then the oldest", () => {
    const run = (workflow_id: string, priority: number, age: number) => ({
      workflow_id,
      label: null,
      priority,
      created_ms: NOW - age,
      delay_until_ms: null,
    });
    const lane = only({
      queues: [queue()],
      waiting: [waiting({ count: 3, runs: [run("c", 5, 900), run("b", 1, 100), run("a", 1, 500)] })],
    });
    expect(lane.runs.map((r) => r.workflow_id)).toEqual(["a", "b", "c"]);
  });
});

it("finds the lane a run waits in", () => {
  const all = lanes(
    live({
      queues: [queue()],
      waiting: [
        waiting({ partition: "eu" }),
        waiting({ partition: "us" }),
        waiting({ partition: "us", version: "1.44.0" }),
      ],
    }),
    NOW,
  );
  const run = { queue_name: "billing", queue_partition_key: "us", application_version: "1.44.0" };
  expect(laneOf(all, run)).toMatchObject({ partition: "us", version: "1.44.0" });
  expect(laneOf(all, { ...run, queue_name: "emails" })).toBeNull();
});

describe("queues in one line", () => {
  it("puts what needs a look first and says when delayed runs start", () => {
    const rows = queueRows(
      live({
        queues: [
          queue({ name: "idle" }),
          queue({ name: "emails", running: 1, delayed: 2 }),
          queue({ name: "billing", waiting: 6 }),
        ],
        waiting: [
          waiting({ count: 6, oldest_ms: NOW - 5.4 * HOUR }),
          waiting({
            queue_name: "emails",
            delayed: true,
            runs: [
              { workflow_id: "d", label: null, priority: 0, created_ms: NOW, delay_until_ms: NOW + 4 * MINUTE },
            ],
          }),
        ],
      }),
      NOW,
    );
    expect(rows.map((r) => [r.name, r.state, r.note, r.stuck, r.busy])).toEqual([
      ["billing", "6 waiting, though slots are free", "Oldest 5 h 24 min", true, true],
      ["emails", "1 running, 2 start later", "Next at 14:40", false, true],
      ["idle", "Idle", "Nothing waiting", false, false],
    ]);
  });
});

describe("limits in words", () => {
  it.each([
    [limits({ concurrency: 5, rate_limit_max: 50, rate_limit_period_sec: 60 }), "Five at a time, 50 a minute"],
    [limits({ worker_concurrency: 3 }), "Three per worker"],
    [limits({ partition_concurrency: 1 }), "One per partition"],
    [limits(), "No limits"],
    [null, "Declared in code, so its limits aren’t known"],
  ])("%#", (l, words) => {
    expect(limitsInWords(l)).toBe(words);
  });

  it("writes odd periods out", () => {
    expect(rateLimit(10, 30)).toBe("10 in 30 s");
  });
});
