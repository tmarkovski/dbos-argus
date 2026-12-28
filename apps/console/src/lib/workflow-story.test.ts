import { describe, expect, it } from "vitest";
import type { PageRun, WorkflowPage } from "./api";
import type { Attention } from "./attention";
import {
  appVersion,
  failedRun,
  HOUR,
  MINUTE,
  NOW,
  overview,
  pageRun,
  SECOND,
  stats,
  typical,
  workflowPage,
} from "./fixtures.js";
import { plainText } from "./words.js";
import { cameFrom, figures, indexStory, quantile, story, timeoutInWords } from "./workflow-story.js";

const many = (n: number, from: number, r: Partial<PageRun> = {}) =>
  Array.from({ length: n }, (_, i) => pageRun(from - i * MINUTE, r));
const LIMIT = { wait_ms: 90 * SECOND, timed_out_ms: 90 * SECOND };

function told(p: Partial<WorkflowPage>, trouble: Attention[] = []) {
  const { title, text, also, action } = story(workflowPage(p), trouble, NOW);
  return { title, text: plainText(text), also, action };
}

describe("what stands out", () => {
  const recv = typical("DBOS.recv", { kind: "message" });

  it("names the share of runs that waited in vain", () => {
    const runs = [...many(3, 5 * HOUR, LIMIT), ...many(7, 3 * HOUR)];
    expect(told({ runs, wait_limit_ms: 90_000, steps: [recv] })).toMatchObject({
      title: "3 of 10 runs waited the full 90 s",
      text: "No message came, so they carried on without it and still count as succeeded.",
    });
  });

  it("says when only some of the runs are known", () => {
    const runs = [...many(3, 5 * HOUR, LIMIT), ...many(7, 3 * HOUR)];
    const { title } = told({ runs, wait_limit_ms: 90_000, stats: stats({ started: 500, succeeded: 500 }) });
    expect(title).toBe("3 of the last 10 runs waited the full 90 s");
  });

  it("keeps apart those that failed after waiting", () => {
    const some = [
      ...many(3, 5 * HOUR, LIMIT),
      ...many(1, 4 * HOUR, { ...LIMIT, status: "ERROR" }),
      ...many(30, 3 * HOUR),
    ];
    const event = typical("DBOS.getEvent", { kind: "message" });
    expect(told({ runs: some, wait_limit_ms: 90_000, steps: [event] }).text).toBe(
      "Nobody set the event they waited for. One of them failed after that, and the others carried on without it.",
    );
  });

  it("puts many failures first, and where they stopped", () => {
    const runs = [...many(3, 5 * HOUR, { status: "ERROR" }), ...many(5, 4 * HOUR, LIMIT), ...many(4, HOUR)];
    const at = (stopped_at: string | null) => failedRun({ stopped_at });
    const page = { runs, wait_limit_ms: 90_000 };
    expect(told({ ...page, failures: [at("pay"), at("pay"), at("pay")] })).toMatchObject({
      title: "3 of 12 runs failed",
      text: "All of them stopped at pay.",
    });
    expect(told({ ...page, failures: [at("ship"), at("pay"), at("pay")] }).text).toBe(
      "Two stopped at pay and one at ship.",
    );
    expect(told({ ...page, failures: [at("ship"), at("pay"), at("pay"), at(null)] }).text).toBe(
      "Two stopped at pay, one at ship and one elsewhere.",
    );
    expect(told({ ...page, failures: [at(null), at(null)] }).text).toBe("The last 2 stopped outside of any step.");
  });

  it("tells runs DBOS gave up on from those that failed", () => {
    const status = "MAX_RECOVERY_ATTEMPTS_EXCEEDED";
    expect(told({ runs: [pageRun(HOUR, { status })], failures: [failedRun({ status, stopped_at: null })] })).toMatchObject({
      title: "The only run failed",
      text: "Its worker stopped on every start before the run was done, until DBOS gave up on it.",
    });
  });

  it("finds something to say about calm ones", () => {
    expect(told({ runs: many(12, HOUR) })).toMatchObject({
      title: "All 12 runs succeeded",
      text: "Half of them took 45 s or less, and only one in twenty more than 1 min 35 s.",
    });
    expect(told({ runs: [...many(6, HOUR), ...many(1, MINUTE, { status: "CANCELLED" })] })).toMatchObject({
      title: "All 6 finished runs succeeded",
      text: expect.stringContaining("One was cancelled."),
    });
    expect(told({ runs: [pageRun(HOUR)] })).toMatchObject({
      title: "The only run succeeded",
      text: "It took 45 s.",
    });
    const going = { status: "PENDING", completed_ms: null };
    expect(told({ runs: many(2, HOUR, going) }).title).toBe("None of 2 runs is finished yet");
    expect(told({ runs: [pageRun(30 * HOUR, going)] })).toMatchObject({
      title: "Nothing started in the last 24 hours",
      text: "One run from before is still going.",
    });
  });
});

describe("trouble right now", () => {
  const item = (score: number, title: string): Attention => ({
    id: title,
    kind: "warn",
    score,
    title,
    detail: "Detail.",
    explanation: "Explanation.",
    action: { label: "Show", href: "#/" },
    workflow: "order",
  });

  it("is the headline when runs are stuck, without the name of the workflow", () => {
    const stuck = item(100, "Six order runs are stuck");
    const slow = item(58, "order has been running for 28 h");
    expect(told({ runs: many(3, HOUR) }, [stuck, slow])).toMatchObject({
      title: "Six runs are stuck",
      text: "Explanation.",
      action: { label: "Show" },
      also: [{ title: "One run has been running for 28 h" }],
    });
    expect(told({ runs: many(3, HOUR) }, [item(90, "An order run isn’t starting")]).title).toBe(
      "One run isn’t starting",
    );
  });
});

describe("since the last deploy", () => {
  const versions = [appVersion({ version: "1.1.0", deployed_ms: NOW - 2 * HOUR }), appVersion()];
  const before = many(20, 10 * HOUR);

  it("notes more failures and longer queues", () => {
    const runs = [
      ...before,
      ...many(3, HOUR, { status: "ERROR" }),
      ...many(4, 50 * MINUTE, { queued_ms: 100 * SECOND, queued_for: "pay" }),
      ...many(5, 40 * MINUTE),
    ];
    expect(told({ runs, versions }).text).toBe(
      " After the 12:36 deploy, 25% of runs failed, none before, and some queued for up to 1 min 40 s, mostly for pay.",
    );
  });

  it("notes a different pace, in either direction", () => {
    const runs = [...before, ...many(12, HOUR, { work_ms: 5 * SECOND })];
    expect(told({ runs, versions }).text).toContain(
      "After the 12:36 deploy, the median duration went from 1.0 s to 5.0 s.",
    );
  });

  it("leaves out what is still queued, and too few runs", () => {
    const queued = { status: "ENQUEUED", completed_ms: null, started_ms: null, work_ms: 0, queued_ms: HOUR };
    expect(told({ runs: [...before, ...many(8, HOUR), ...many(5, 30 * MINUTE, queued)], versions }).text).not.toContain(
      "deploy",
    );
    expect(told({ runs: [...before, ...many(4, HOUR, { status: "ERROR" })], versions }).text).not.toContain("deploy");
  });
});

describe("figures", () => {
  const last = (p: Partial<WorkflowPage>) => figures(workflowPage(p))[3];

  it("counts what isn’t over", () => {
    const going = { status: "PENDING", completed_ms: null };
    const [runs, failed] = figures(
      workflowPage({ runs: [...many(9, HOUR), pageRun(2 * MINUTE, going), pageRun(5 * HOUR, { status: "ERROR" })] }),
    );
    expect([runs.value, runs.note]).toEqual(["11", "1 still running"]);
    expect([failed.value, failed.note]).toEqual(["1", "10% of finished runs"]);
    expect(figures(workflowPage({ runs: many(3, HOUR) }))[0].note).toBe("All finished");
  });

  it("ends with what matters most about the workflow", () => {
    const runs = many(3, HOUR, LIMIT);
    expect(last({ runs, wait_limit_ms: 90_000 })).toMatchObject({ label: "Hit the 90 s limit", value: "3" });
    expect(last({ runs, wait_limit_ms: 90_000, stats: stats({ started: 700 }) })).toMatchObject({
      note: "Of the last 3 runs",
      trend: [],
    });
    expect(last({ stats: stats({ wait_p95_ms: 1200 }) })).toMatchObject({ label: "Queue wait, p95", value: "1.2 s" });
    expect(last({ stats: stats({ restarted: 2 }) })).toMatchObject({ label: "Started again", value: "2" });
  });
});

describe("where runs come from", () => {
  const from = (p: Partial<WorkflowPage>) => {
    const words = cameFrom(workflowPage(p));
    return words && plainText(words);
  };

  it("names schedules, parents and the queue", () => {
    expect(from({})).toBeNull();
    expect(from({ queue_name: "orders" })).toBe("Goes through the queue orders.");
    expect(from({ schedules: ["nightly"], queue_name: "reports" })).toBe(
      "Started by the schedule nightly, on the queue reports.",
    );
    expect(from({ schedules: ["a", "b"], parents: ["checkout"] })).toBe(
      "Started by the schedules a and b and by checkout.",
    );
    expect(from({ parents: ["a", "b", "c", "d", "e"] })).toBe("Started by a, b, c and 2 others.");
  });
});

describe("the list of workflows", () => {
  const name = (n: string, failed: number) => ({
    name: n,
    stats: stats({ started: 10, failed }),
    last_started_ms: NOW,
    last_failed_ms: null,
    started_trend: [],
    failed_trend: [],
  });
  const told = (names: ReturnType<typeof name>[], failed: number) => {
    const { title, text } = indexStory(overview({ names, current: stats({ started: 10 * names.length, failed }) }));
    return [title, plainText(text)];
  };

  it("points to the one that failed most", () => {
    expect(told([name("a", 1), name("b", 3)], 4)).toEqual([
      "2 workflows ran in the last 24 hours",
      "20 runs in all, and 4 of them failed, most of all b.",
    ]);
    expect(told([name("a", 2), name("b", 0)], 2)[1]).toBe("20 runs in all, and 2 of them failed, all of a.");
    expect(told([name("a", 0)], 0)).toEqual([
      "One workflow ran in the last 24 hours",
      "10 runs in all, and none of them failed.",
    ]);
    expect(told([], 0)).toEqual(["Nothing ran in the last 24 hours", ""]);
  });

  it("says when there may be more than it was given", () => {
    const lots = Array.from({ length: 200 }, (_, i) => name(`w${i}`, i === 0 ? 5 : 0));
    expect(told(lots, 9)).toEqual([
      "200 workflows or more ran in the last 24 hours",
      "2,000 runs in all, and 9 of them failed. These are the 200 with the most runs.",
    ]);
  });
});

describe("numbers", () => {
  it("writes timeouts the way they are set", () => {
    expect([30_000, 60_000, 90_000, 120_000, 900_000].map(timeoutInWords)).toEqual([
      "30 s",
      "60 s",
      "90 s",
      "120 s",
      "15 min",
    ]);
  });

  it("interpolates between values", () => {
    expect(quantile([4, 1, 3, 2], 0.5)).toBe(2.5);
    expect(quantile([7], 0.95)).toBe(7);
    expect(quantile([], 0.5)).toBe(0);
  });
});
