import { describe, expect, it } from "vitest";
import type { RunDetail } from "./api.js";
import { buildFamily, criticalPath, type Run } from "./family.js";
import { at, event, family, limits, live, message, queue, SECOND, START, waiting, type Sketch } from "./fixtures.js";
import { lanes, laneOf } from "./queues.js";
import { facts, familyInShort, story } from "./run-story.js";
import { plainText } from "./words.js";

const starts = (child: string) => ({ child_workflow_id: child });
/** Two minutes after the first run was queued. */
const now = START + 120 * SECOND;

function read(sketches: Record<string, Sketch>, more: Partial<RunDetail> = {}) {
  const detail = family(sketches, more);
  const root = buildFamily(detail).get(Object.keys(sketches)[0]) as Run;
  return { detail, root };
}
function tell(sketches: Record<string, Sketch>, more: Partial<RunDetail> = {}, lane: Parameters<typeof story>[4] = null) {
  const { detail, root } = read(sketches, more);
  const { title, text } = story(detail, root, criticalPath(root, now), now, lane);
  return `${title}. ${plainText(text)}`;
}
const usual = { send: { runs: 40, p50_ms: 6 * SECOND, p95_ms: 12 * SECOND } };

describe("what became of a run", () => {
  it("says how long it took and what it spent that on", () => {
    expect(
      tell({ send: { at: [0, 0, 100], steps: [["load", 0, 5], ["DBOS.sleep", 5, 95], ["report", 95, 100]] } }, { usual }),
    ).toBe("Finished in 1 min 40 s. It slept for 1 min 30 s of that. That is long: usually it takes 6.0 s.");
    expect(tell({ send: { at: [0, 0, 7], steps: [["load", 0, 7]] } }, { usual })).toBe(
      "Finished in 7.0 s. Usually it takes 6.0 s.",
    );
  });

  it("mentions failures it got over", () => {
    const batch = (status = "SUCCESS", ended = 5): Sketch => ({ name: "batch", parent: "send", at: [1, 1, ended], status });
    const steps: Sketch["steps"] = ["a", "b", "c"].map((id) => ["batch", 1, 1, starts(id)]);
    expect(tell({ send: { at: [0, 0, 7], steps }, a: batch(), b: batch("ERROR"), c: batch() })).toBe(
      "Finished in 7.0 s. One run inside it failed, batch.",
    );
    expect(tell({ send: { at: [0, 0, 7], steps }, a: batch("ERROR"), b: batch("ERROR"), c: batch() })).toBe(
      "Finished in 7.0 s. Two runs inside it failed, first of all batch.",
    );
  });

  it("doesn't hold a fork to the usual time if it had less to do", () => {
    const fork: Sketch = {
      at: [50, 50, 51],
      more: { forked_from: "order-7" },
      steps: [["load", 0, 5, { copied: true }], ["report", 50, 51]],
    };
    expect(tell({ send: fork }, { usual })).toBe("Finished in 1.0 s. It took over its first steps from order-7.");
  });

  it("follows a failure to where it began", () => {
    const failed: Record<string, Sketch> = {
      order: {
        at: [0, 0, 51],
        status: "ERROR",
        steps: [["pay", 0, 0, starts("pay")]],
        more: { error_type: "RuntimeError", error_message: "order abandoned" },
      },
      pay: {
        parent: "order",
        at: [0, 41, 51],
        status: "ERROR",
        steps: [["charge", 41, 51, { has_error: true }]],
        more: { error_type: "TimeoutError", error_message: "gateway timed out" },
      },
    };
    const fork = { workflow_id: "again", forked_from: "order", status: "SUCCESS", created_at: at(60) };
    expect(tell(failed, { forks: [fork] })).toBe(
      "Failed after 51 s. RuntimeError: order abandoned. It began with pay, which failed at charge: gateway timed out. It was run again as again, which succeeded.",
    );
    expect(familyInShort(read(failed).root)).toBe("2 runs, one failed pay");
    expect(familyInShort(read({ pay: { ...failed.pay, parent: undefined } }).root)).toBe("One run, which failed");
  });

  it("says when no step was to blame", () => {
    const more = { error_type: "KeyError", error_message: "total" };
    expect(tell({ a: { at: [0, 0, 5], status: "ERROR", steps: [["load", 0, 5]], more } })).toBe(
      "Failed after 5.0 s. KeyError: total. No step failed, so this came from the workflow itself.",
    );
  });

  it("knows a run that never started from one that was cut off", () => {
    expect(tell({ a: { at: [0, 30, 30], status: "CANCELLED" } })).toBe("Cancelled before it started. ");
    expect(
      tell({
        a: {
          at: [0, 0, 30],
          status: "CANCELLED",
          steps: [["load", 0, 5], ["DBOS.sleep", 5, 60]],
          more: { workflow_timeout_ms: 30 * SECOND, deadline_at: at(30) },
        },
      }),
    ).toBe("Cancelled after 30 s. It reached its time limit of 30 s. It was asleep then.");
  });

  it("counts the starts of a run DBOS gave up on", () => {
    const more = { recovery_attempts: 51 };
    expect(tell({ a: { at: [0, 0, 60], status: "MAX_RECOVERY_ATTEMPTS_EXCEEDED", more } })).toBe(
      "Gave up after 51 starts. Every start was cut short before the run was done. No step has finished.",
    );
  });
});

describe("what a run is doing", () => {
  it("waits for a message, with what it asked and what came instead", () => {
    const text = tell(
      {
        a: {
          at: [0, 0, null],
          steps: [["load", 0, 60]],
          more: { wait: { kind: "message", until_ms: START + 960 * SECOND } },
        },
      },
      {
        events: [event("a", "progress", [[1, { done: 1 }]]), event("a", "approval", [[50, "Go on?"]])],
        messages: [message("a", { topic: "pause", created_at: at(90) }), message("a", { consumed: true })],
      },
    );
    // Whole minutes: 14:36:18 less an hour, and what was added to that.
    expect(text).toBe(
      'Waiting for a message since 13:37. Its last event, approval, is "Go on?". It stops waiting at 13:52. A message came at 13:37, on the topic pause, but the run hasn’t read it.',
    );
  });

  it("names the time limit when that comes before the end of a wait", () => {
    const more = { wait: { kind: "sleep" as const, until_ms: START + 7200 * SECOND }, deadline_at: at(600) };
    expect(tell({ a: { at: [0, 0, null], steps: [["load", 0, 60]], more } })).toBe(
      "Asleep until 15:36. It has slept for 60 s. DBOS cancels it at 13:46.",
    );
  });

  it("waits for runs it started", () => {
    const child = (id: string): [string, Sketch] => [id, { name: "send", parent: "a", at: [10, 20, null] }];
    const parent: Sketch = { at: [0, 0, null], steps: [["send", 10, 10, starts("b")]] };
    expect(tell({ a: parent, ...Object.fromEntries([child("b")]) })).toBe(
      "Waiting for send. b has been running for 1 min.",
    );
    expect(tell({ a: parent, ...Object.fromEntries(["b", "c", "d", "e"].map(child)) })).toBe(
      "Waiting for 4 runs it started. send, send and 2 more aren’t done.",
    );
  });

  it("works on a step that DBOS will only record at its end", () => {
    expect(tell({ send: { at: [0, 0, null], steps: [["load", 0, 5]] } }, { usual })).toBe(
      "Running for 2 min. Usually it takes 6.0 s. The last step to finish was load, at 13:36. DBOS records a step once it is done, not when it starts.",
    );
  });

  it("waits in a queue, for a reason if there is one", () => {
    const queued = { a: { at: [0, null, null], more: { queue_name: "billing" } } satisfies Sketch };
    expect(tell(queued)).toBe("Queued for 2 min. It waits on billing.");

    const state = live({
      queues: [queue({ limits: limits({ concurrency: 5 }), running: 5, waiting: 1 })],
      waiting: [waiting({ oldest_ms: START })],
    });
    const lane = laneOf(lanes(state, now), read(queued).root.record);
    expect(lane).not.toBeNull();
    expect(tell(queued, {}, lane)).toMatch(/^Queued for 2 min\. .*5.*\.$/);
  });

  it("starts later when it was given a delay", () => {
    const more = { queue_name: "billing", delay_until: at(7200) };
    expect(tell({ a: { at: [0, null, null], status: "DELAYED", more } })).toBe(
      "Starts at 15:36. It was put on billing at 13:36 with a delay.",
    );
  });
});

it("lists the facts there are, with the user's own last", () => {
  const { detail, root } = read(
    {
      a: {
        at: [0, 2, 12],
        more: {
          queue_name: "emails",
          priority: 2,
          application_version: "1.44.0",
          authenticated_user: "kai",
          forked_from: "older-run",
          attributes: { owner: "growth", budget: 1200 },
        },
      },
    },
  );
  const all = facts(detail, root, now);
  expect(all.map((f) => [f.label, f.value])).toEqual([
    ["Ran for", "10 s"],
    ["Attempt", "1"],
    ["Version", "1.44.0"],
    ["Queue", "emails, priority 2"],
    ["Queued at", "13:36:18"],
    ["Started by", "kai"],
    ["Rerun of", "older-run"],
    ["owner", "growth"],
    ["budget", "1200"],
  ]);
  expect(all.find((f) => f.label === "Version")?.title).toBe("1.44.0. The latest is 1.45.0.");
});
