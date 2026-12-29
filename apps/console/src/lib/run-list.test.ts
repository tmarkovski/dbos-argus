import { describe, expect, it } from "vitest";
import { fold, HOUR, live, MINUTE, NOW, queue, row, SECOND, section, waiting } from "./fixtures.js";
import { lanes, worstWait } from "./queues.js";
import {
  finishedEntries,
  foldLine,
  runLine,
  unfinishedEntries,
  unreadMatches,
  whyUnread,
} from "./run-list.js";

const stuck = worstWait(
  lanes(live({ queues: [queue()], waiting: [waiting({ oldest_ms: NOW - HOUR })] }), NOW),
  "billing",
);

describe("order", () => {
  it("puts what runs before what waits, and what starts later last", () => {
    const entries = unfinishedEntries(
      section({
        runs: [
          row({ workflow_id: "later", status: "DELAYED", delay_until_ms: NOW + HOUR }),
          row({ workflow_id: "new", status: "PENDING", started_ms: NOW - MINUTE }),
          row({ workflow_id: "old", status: "PENDING", started_ms: NOW - 28 * HOUR }),
          row({ workflow_id: "queued", status: "ENQUEUED", created_ms: NOW - 2 * HOUR }),
        ],
        folds: [
          fold({ key: "delayed", kind: "delayed", next_ms: NOW + MINUTE }),
          fold({ key: "waiting", first_ms: NOW - 3 * HOUR }),
        ],
      }),
    );
    expect(entries.map((e) => e.key)).toEqual(["old", "new", "waiting", "queued", "delayed", "later"]);
  });

  it("puts a schedule where its latest run is", () => {
    const entries = finishedEntries(
      section({
        runs: [row({ workflow_id: "a", created_ms: NOW - 1 }), row({ workflow_id: "b", created_ms: NOW - 9 })],
        folds: [fold({ key: "nightly", kind: "scheduled", last_ms: NOW - 5 })],
      }),
    );
    expect(entries.map((e) => e.key)).toEqual(["a", "nightly", "b"]);
  });
});

describe("a run on one line", () => {
  const line = (r: Parameters<typeof row>[0], more = {}) => runLine(row(r), { now: NOW, ...more });

  it("tells a run that is going from one that is done", () => {
    const going = { status: "PENDING", completed_ms: null, started_ms: NOW - 3 * MINUTE, unread: 2 };
    const wait = { kind: "message" as const, until_ms: NOW + 10 * MINUTE };
    expect(line({ ...going, wait })).toMatchObject({
      took: "3 min",
      started: "14:33",
      note: "Waiting for a message until 14:46",
    });
    expect(line({ outcome: "ok: true" })).toMatchObject({ took: "5.0 s", note: "ok: true" });
    expect(line({ status: "CANCELLED", outcome: null }).note).toBe("Cancelled");
  });

  it("explains a queued run only when its queue is in trouble", () => {
    const queued = { status: "ENQUEUED", queue_name: "billing", partition: "acme", started_ms: null };
    expect(line(queued)).toMatchObject({ took: "1 h", note: "Queued on billing for acme", strong: false });
    expect(line(queued, { wait: stuck })).toMatchObject({
      note: "Slots are free, but none has started",
      strong: true,
    });
    expect(line({ status: "DELAYED", delay_until_ms: NOW + HOUR })).toMatchObject({
      took: "Not started",
      note: "Starts at 15:36",
    });
  });

  it("always has something to say about a failure", () => {
    expect(line({ status: "ERROR", outcome: "no stock", error_type: "ValueError" }).note).toBe("no stock");
    expect(line({ status: "ERROR", outcome: "", error_type: "ValueError" }).note).toBe("ValueError");
    expect(line({ status: "ERROR" }).note).toBe("No error message");
    expect(line({ status: "MAX_RECOVERY_ATTEMPTS_EXCEEDED", attempts: 51 }).note).toBe(
      "Gave up after 51 starts, all cut short",
    );
  });
});

describe("runs that are alike", () => {
  const line = (f: Parameters<typeof fold>[0], deploys: [string, number][] = [], wait = stuck) =>
    foldLine(fold(f), { wait, deploys, now: NOW });

  it("says who a queue is full of", () => {
    const partitions = [{ key: "acme", count: 9 }, { key: "hooli", count: 2 }];
    expect(line({ count: 11, partitions })).toMatchObject({
      sub: "Queued on crm, 9 for acme and 2 for hooli",
      took: "1 h",
      started: "since 13:36",
      note: "Slots are free, but none has started",
      strong: true,
    });
    expect(line({ partitions: [{ key: null, count: 2 }] }).sub).toBe("Queued on crm");
    expect(line({ kind: "delayed", next_ms: NOW + 4 * MINUTE })).toMatchObject({
      sub: "Delayed on crm",
      note: "Next starts at 14:40",
      strong: false,
    });
  });

  it("sets failures against the last deploy", () => {
    const times = [NOW - HOUR, NOW - 2 * HOUR, NOW - 6 * HOUR];
    const failed = { kind: "failed" as const, count: 3, times, versions: ["1.44.1", "1.45.0"] };
    const deployed = (hours: number): [string, number][] => [["1.45.0", NOW - hours * HOUR]];
    expect(line(failed, deployed(3))).toMatchObject({
      sub: "2 of 3 since the deploy at 11:36",
      version: "both",
    });
    expect(line(failed, deployed(7)).sub).toBe("All since the deploy at 07:36");
    expect(line(failed, deployed(0.5)).sub).toBe("None since the deploy at 14:06");
    expect(line({ ...failed, first_ms: NOW - 6 * HOUR, last_ms: NOW - HOUR }).sub).toBe(
      "From 08:36 to 13:36",
    );
    expect(line({ ...failed, count: 2, partitions: [{ key: "initech", count: 2 }] }).sub).toBe(
      "Both for initech",
    );
  });

  it("sums up a schedule", () => {
    const nightly = { kind: "scheduled" as const, schedule_name: "nightly", duration_p50_ms: 550 };
    expect(line(nightly)).toMatchObject({ sub: "Schedule nightly", took: "550 ms", note: "None failed" });
    expect(line({ ...nightly, failed: 3 }).note).toBe("3 more failed");
  });
});

describe("unread messages", () => {
  const message = (r: Parameters<typeof row>[0]) => ({
    message_id: "m",
    topic: "delivery",
    text: 'signed_by: "front desk"',
    created_ms: NOW - 30 * MINUTE,
    run: row(r),
  });
  const pending = { status: "PENDING", completed_ms: null };

  it("says why nobody read them", () => {
    const why = (r: Parameters<typeof row>[0]) => whyUnread(message(r), NOW);
    expect(why({ status: "ERROR" })).toBe("The run had already failed, at 13:36");
    expect(why({ completed_ms: NOW - SECOND })).toBe("The run ended without reading it");
    expect(why({ ...pending, wait: { kind: "message", until_ms: NOW + HOUR } })).toBe(
      "The run is waiting, but hasn’t read it",
    );
    expect(why(pending)).toBe("The run hasn’t got to it yet");
    expect(why({ ...pending, status: "ENQUEUED" })).toBe("The run hasn’t started yet");
  });

  it("can be searched by what they say and who they went to", () => {
    const found = (word: string) => unreadMatches(message({ user: "ana@acme.io" }), word);
    expect(["", "Front Desk", "deliv", "ord-1", "acme"].map(found)).toEqual(Array(5).fill(true));
    expect(found("globex")).toBe(false);
  });
});
