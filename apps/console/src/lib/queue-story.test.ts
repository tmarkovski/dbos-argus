import { describe, expect, it } from "vitest";
import type { Activity, Live } from "./api.js";
import {
  activity,
  due,
  HOUR,
  limits,
  live,
  liveRun,
  MINUTE,
  NOW,
  queue,
  queueActivity,
  schedule,
  SECOND,
  version,
  waiting,
} from "./fixtures.js";
import { DAY } from "./format.js";
import {
  entries,
  expectedStarts,
  figures,
  INTERNAL_QUEUE,
  otherSettings,
  partitionLimit,
  queueLines,
  queueNames,
  queueNotes,
  queueWord,
  screenStory,
  slotsInWords,
  sources,
} from "./queue-story.js";
import { lanes } from "./queues.js";
import { scheduleLines } from "./schedule-story.js";
import { plainText } from "./words.js";

const usual = (p50_ms: number) => ({ runs: 100, p50_ms, p95_ms: 2 * p50_ms });

/** Six runs for a version that no worker has had since the morning. */
const billing = live({
  enqueued: 6,
  queues: [queue({ waiting: 6, last_started_ms: NOW - MINUTE })],
  versions: [
    version(),
    version({ version: "1.44.1", is_latest: false, last_started_ms: NOW - 5 * HOUR }),
  ],
  waiting: [waiting({ count: 6, version: "1.44.1", oldest_ms: NOW - 5 * HOUR })],
});

/** Free slots, and nothing has started for a while. */
const crm = live({
  enqueued: 2,
  queues: [queue({ name: "crm", waiting: 2, last_started_ms: NOW - 20 * MINUTE })],
  waiting: [waiting({ queue_name: "crm", count: 2, oldest_ms: NOW - 5 * MINUTE })],
});

/** One slot, taken, and three runs behind it. */
const reports = live({
  running: 1,
  enqueued: 3,
  queues: [queue({ name: "reports", limits: limits({ concurrency: 1 }), running: 1, waiting: 3 })],
  runs: [liveRun({ workflow_id: "report-0", name: "report", queue_name: "reports", started_ms: NOW - 30 * SECOND })],
  waiting: [waiting({ queue_name: "reports", name: "report", count: 3, oldest_ms: NOW - 9 * MINUTE })],
  usual: { report: usual(MINUTE) },
});

const both = (...all: Live[]): Live =>
  live({
    running: all.reduce((n, l) => n + l.running, 0),
    enqueued: all.reduce((n, l) => n + l.enqueued, 0),
    queues: all.flatMap((l) => l.queues),
    runs: all.flatMap((l) => l.runs),
    waiting: all.flatMap((l) => l.waiting),
    versions: all.flatMap((l) => l.versions),
    usual: Object.assign({}, ...all.map((l) => l.usual)),
  });

const lineOf = (l: Live, a: Activity = activity()) => queueLines(l, a, NOW)[0];
const notesOf = (l: Live, a: Activity = activity()) =>
  queueNotes(lineOf(l, a), a, l, NOW).map((n) => ({ ...n, text: plainText(n.text) }));

describe("a queue whose runs wait for a version", () => {
  it("says which, and what to do", () => {
    const line = lineOf(billing);
    expect(line).toMatchObject({ glyph: "warn", state: "6 waiting", note: "oldest 5 h" });
    expect(line.remark).toEqual({
      text: "Queued for 1.44.1, and no worker has run that since 09:36",
      strong: true,
    });
    expect(queueWord(line)).toBe("Six runs can’t start");
    const [note] = notesOf(billing);
    expect(note.title).toBe("Queued for 1.44.1");
    expect(note.text).toContain("DBOS only hands a run to a worker on the same version.");
    expect(note.fix?.text).toContain("cancel these six so they can’t run twice");
    expect(note.fix?.code).toBe('DBOS.fork_workflow(id, 1, application_version="1.45.0")');
  });

  it("has another remedy for runs without one", () => {
    const [note] = notesOf(
      live({
        queues: [queue({ waiting: 1, last_started_ms: NOW - MINUTE, started_on: [["1.44.1", NOW - MINUTE]] })],
        versions: [version({ last_started_ms: null }), version({ version: "1.44.1", is_latest: false })],
        waiting: [waiting({ version: null })],
      }),
    );
    expect(note.title).toBe("Queued without a version");
    expect(note.text).toBe(
      "DBOS only hands it to a worker on the latest version, 1.45.0. None has run that in the last day.",
    );
    expect(note.fix).toEqual({
      text: "Start a 1.45.0 worker. Or, if 1.44.1 is the one that should run, make it the latest.",
      code: 'DBOS.set_latest_application_version("1.44.1")',
    });
  });

  it("counts the newer runs that have started since, if it knows of all", () => {
    const past = (taken: number) =>
      activity({
        names: ["run_billing_cycle"],
        queues: [
          queueActivity({
            taken,
            runs: [[NOW - 6 * HOUR, 300, 0], [NOW - HOUR, 300, 0], [NOW - MINUTE, 300, 0]],
          }),
        ],
      });
    expect(notesOf(billing, past(3))[0].text).toContain("Two newer runs have gone past them.");
    expect(notesOf(billing, past(9_000))[0].text).toMatch(/ Newer runs have gone past them\.$/);
  });
});

describe("a queue that nothing takes runs from", () => {
  it("doesn't claim to know why", () => {
    const line = lineOf(crm);
    expect(queueWord(line)).toBe("Nothing is taking its runs");
    expect(line.remark?.text).toBe("Slots are free, but none has started. It usually takes 400 ms");
    const [note] = notesOf(crm);
    expect(note.title).toBe("None started in 20 min");
    expect(note.text).toContain("DBOS doesn’t record which workers listen to a queue");
    expect(note.text).toContain("The last run was taken at 14:16.");
  });
});

describe("a queue that is only busy", () => {
  it("works out when the last run should start", () => {
    const line = lineOf(reports);
    const [lane] = lanes(reports, NOW);
    expect(expectedStarts(lane, line.holders, reports.usual, NOW)).toEqual([
      NOW + 30 * SECOND,
      NOW + 90 * SECOND,
      NOW + 150 * SECOND,
    ]);
    expect(line).toMatchObject({ glyph: "run", state: "3 waiting" });
    expect(line.remark).toEqual({
      text: "One runs at a time, so the last one starts around 14:38",
      strong: false,
    });
    expect(notesOf(reports)).toEqual([
      {
        tone: "plain",
        title: "One at a time",
        text: "A run usually takes 60 s, so the last of the three should start around 14:38.",
      },
    ]);
  });

  it("leaves that open without a usual duration", () => {
    const unknown = { ...reports, usual: {} };
    expect(lineOf(unknown).remark?.text).toBe("One runs at a time");
    expect(notesOf(unknown)[0].text).toBe("The next ones start as others finish.");
  });
});

describe("its slots", () => {
  const holding = (started_ms: number) =>
    live({
      running: 1,
      queues: [queue({ name: "orders", running: 1 })],
      runs: [liveRun({ label: '"ord-1"', queue_name: "orders", started_ms, last_step: "validate_cart" })],
      usual: { fulfill_order: usual(50 * SECOND) },
    });

  it("are worth a note when one has been taken for far too long", () => {
    expect(notesOf(holding(NOW - 28 * HOUR))).toEqual([
      {
        tone: "warn",
        title: "One slot has been taken for 28 h",
        text: '"ord-1" usually takes 50 s. Nothing has finished since validate_cart, and it has no timeout.',
      },
    ]);
    expect(notesOf(holding(NOW - MINUTE))).toEqual([]);
  });

  it("are counted by whatever limits them", () => {
    const words = (l: Parameters<typeof limits>[0] | null, used = 0) =>
      slotsInWords({ limits: l ? limits(l) : null, slots: { used, total: null, perWorker: null } });
    expect(words({ worker_concurrency: 5 })).toBe("None running, up to 5 on each worker");
    expect(words({ concurrency: 20, worker_concurrency: 10 }, 3)).toBe(
      "3 running, up to 20 in all and 10 on each worker",
    );
    expect(words({ concurrency: 1 }, 1)).toBe("1 running, and never more than 1");
    expect(words({}, 2)).toBe("2 running, and there’s no limit");
    // Declared in code, so DBOS keeps no record of its limits.
    expect(words(null, 2)).toBe("2 running");
    expect(partitionLimit(limits({ partition_concurrency: 2 }))).toBe("Two at once each, whatever the others do.");
    expect(partitionLimit(limits())).toBe("");
    expect(otherSettings(limits({ prioritized: true }))).toBe("Runs are taken by priority, then oldest first.");
  });
});

describe("a queue that keeps up", () => {
  const past = queueActivity({
    name: "payments",
    slow: 9,
    slow_first_ms: NOW - 5 * HOUR + 5 * MINUTE,
    slow_last_ms: NOW - 4 * HOUR,
    wait_p50_ms: 870,
    wait_max_ms: 102 * SECOND,
    last_used_ms: NOW - MINUTE,
  });
  const idle = live({ queues: [queue({ name: "payments" })] });

  it("connects slow waits with a deploy just before them", () => {
    const deploys = [{ version: "1.45.0", deployed_ms: NOW - 5 * HOUR, is_latest: true }];
    const line = lineOf(idle, activity({ queues: [past] }));
    expect(line).toMatchObject({ glyph: "ok", state: "None waiting", note: "usually 870 ms" });
    expect(line.remark?.text).toBe("9 waited over 10 s, up to 1 min 42 s");
    expect(queueWord(line)).toBe("Keeping up");
    const text = (a: Partial<Activity>) => notesOf(idle, activity({ queues: [past], ...a }))[0].text;
    expect(text({ deploys })).toBe(
      "They were queued between 09:41 and 10:36, and the longest wait was 1 min 42 s. 1.45.0 was deployed at 09:36.",
    );
    expect(text({ deploys: [{ ...deploys[0], deployed_ms: NOW - 8 * HOUR }] })).not.toContain("deployed");
  });

  it("is not the same as one without any run", () => {
    const unused = lineOf(live({ queues: [queue()] }), activity({ queues: [queueActivity()] }));
    expect(unused).toMatchObject({ glyph: "wait", state: "Unused", note: "" });
    expect(queueWord(unused)).toBe("Unused");
  });
});

describe("the order of queues", () => {
  it("has those first that need a look, longest-waiting first, and unused ones last", () => {
    const all = both(live({ queues: [queue({ name: "unused" }), queue({ name: "quiet" })] }), reports, crm, billing);
    const a = activity({
      queues: [
        queueActivity({ name: "quiet", last_used_ms: NOW - HOUR, wait_max_ms: 500 }),
        queueActivity({ name: "slow", last_used_ms: NOW - HOUR, wait_max_ms: MINUTE }),
      ],
    });
    expect(queueLines(all, a, NOW).map((l) => l.name)).toEqual([
      ...["billing", "crm", "reports", "slow", "quiet", "unused"],
    ]);
  });
});

describe("the list of its runs", () => {
  it("goes by priority only where priorities differ", () => {
    const [group] = reports.waiting;
    const mixed = {
      ...reports,
      waiting: [{ ...group, runs: group.runs.map((r, i) => ({ ...r, priority: i === 2 ? 0 : 1 })) }],
    };
    const list = entries(lineOf(mixed), mixed, NOW);
    expect(list.title).toBe("Next in line, by priority");
    expect(list.entries.map((e) => [e.kind, e.place, e.id])).toEqual([
      ["running", null, "report-0"],
      ["waiting", 1, "queued-2"],
      ["waiting", 2, "queued-0"],
      ["waiting", 3, "queued-1"],
    ]);
    expect(entries(lineOf(reports), reports, NOW).title).toBe("Running and waiting");
  });

  it("counts what it has no room for", () => {
    const many = {
      ...crm,
      queues: [{ ...crm.queues[0], waiting: 40 }],
      waiting: [waiting({ queue_name: "crm", count: 40, oldest_ms: NOW - 5 * MINUTE })],
    };
    const list = entries(lineOf(many), many, NOW);
    expect(list.title).toBe("Waiting, oldest first");
    expect(list.entries.length + list.more).toBe(40);
  });

  it("says when delayed runs start", () => {
    const later = waiting({ delayed: true, count: 1 });
    const start = NOW + 4 * MINUTE;
    const delayed = live({
      delayed: 1,
      queues: [queue({ delayed: 1 })],
      waiting: [{ ...later, runs: [{ ...later.runs[0], delay_until_ms: start }] }],
    });
    const line = lineOf(delayed);
    expect(line).toMatchObject({ glyph: "wait", state: "1 start later", later: [start], backlog: null });
    const list = entries(line, delayed, NOW);
    expect([list.title, list.entries[0].time]).toEqual(["Starting later", "at 14:40"]);
  });
});

describe("where its runs come from", () => {
  it("names schedules that didn't add any, too", () => {
    const a = activity({
      names: ["report", null, "summary"],
      queues: [
        queueActivity({
          name: "reports",
          runs: [[NOW, 1, 2], [NOW, 1, 0], [NOW, 1, 2], [NOW, 1, 1]],
          sources: [{ kind: "app", name: null, count: 12 }],
        }),
      ],
      schedules: [schedule({ queue_name: "reports" }), schedule({ name: "elsewhere" })],
    });
    const line = lineOf(live({ queues: [queue({ name: "reports" })] }), a);
    expect(sources(line, a, "24h").map((s) => [s.name, s.count])).toEqual([[null, 12], ["nightly-report", 0]]);
    expect(queueNames(line, a, live())).toEqual(["summary", "report"]);
    // Without a queue of its own, a schedule's runs go through DBOS's.
    const own = lineOf(live({ queues: [queue({ name: INTERNAL_QUEUE, limits: null })] }), {
      ...a,
      queues: [],
    });
    expect(sources(own, a, "24h").map((s) => s.name)).toEqual(["elsewhere"]);
  });
});

describe("the headline", () => {
  const two = new Date(NOW).setHours(2, 0, 0, 0);
  const missed = schedule({ missed: [due(two)] });
  const story = (l: Live, a: Partial<Activity> = {}) => {
    const all = activity(a);
    const { title, text } = screenStory(queueLines(l, all, NOW), scheduleLines(all, NOW), all, NOW);
    return [title, plainText(text)];
  };

  it("adds up what is wrong", () => {
    expect(story(both(billing, crm, reports), { schedules: [missed] })).toEqual([
      "Three queues are backed up, and one job didn’t run",
      "billing has six runs no worker can take, and nothing is taking the runs on crm. " +
        "reports is only busy. nightly-report should have run at 02:00.",
    ]);
  });

  it("names a single one", () => {
    expect(story(billing)).toEqual(["billing is stuck", "billing has six runs no worker can take."]);
    expect(story(crm)).toEqual(["crm is stuck", "Nothing is taking the runs on crm."]);
    expect(story(reports)).toEqual(["reports is backed up", "reports is busy, but moving."]);
    // Free slots, and no longer than its runs often wait.
    const [early] = [{ ...crm, queues: [{ ...crm.queues[0], usual_wait: usual(3 * MINUTE) }] }];
    expect(story(early)).toEqual(["crm is backed up", "crm has two runs waiting for a worker."]);
    expect(queueWord(lineOf(early))).toBe("Waiting for a worker");
    expect(story(live(), { schedules: [missed] })).toEqual([
      "nightly-report didn’t run",
      "nightly-report should have run at 02:00.",
    ]);
    const twice = schedule({ name: "sync", missed: [due(two - DAY, two, 2)] });
    expect(story(live(), { schedules: [missed, twice] })).toEqual([
      "Two jobs didn’t run",
      "nightly-report should have run at 02:00, and sync missed 2 times, the last at 02:00.",
    ]);
  });

  it("says what is notable when nothing is wrong", () => {
    const calm = {
      queues: [queueActivity({ wait_max_ms: 7 * SECOND, last_used_ms: NOW - HOUR })],
      schedules: [schedule({ ran: [due(two)], next_ms: two + DAY }), schedule({ name: "off", active: false })],
    };
    const quiet = live({ queues: [queue()] });
    expect(story(quiet, calm)).toEqual([
      "Nothing is backed up, and the schedule ran",
      "The longest wait in the last 24 hours was 7.0 s, on billing. nightly-report is due next, tomorrow at 02:00.",
    ]);
    expect(story(quiet)).toEqual([
      "Nothing is backed up",
      "Nothing went through a queue in the last 24 hours.",
    ]);
    // Paused on purpose, so it isn't a job that didn't run.
    expect(story(live(), { schedules: [schedule({ active: false, missed: [due(two)] })] })[0]).toBe(
      "No schedule was due",
    );
    expect(story(live())[0]).toBe("No queues or schedules");
  });
});

describe("the figures", () => {
  const of = (l: Live, a: Partial<Activity>) => {
    const all = activity(a);
    return figures(queueLines(l, all, NOW), scheduleLines(all, NOW), l, all).map((f) => [f.label, f.value, f.note]);
  };

  it("count runs by the hour or by the day", () => {
    const quiet = live({ queues: [queue()] });
    expect(of(quiet, { taken: 912, wait_p50_ms: 447, wait_p95_ms: 7000 })).toEqual([
      ["Waiting now", "0", "across 1 queue"],
      ["Usual wait", "447 ms", "p95 is 7.0 s"],
      ["Taken from queues", "912", "38 an hour"],
    ]);
    expect(of(quiet, { taken: 9 })[2][2]).toBe("9 a day");
    expect(of(quiet, { taken: 50_000, truncated_ms: NOW - HOUR })[2].slice(1)).toEqual([
      "50,000+",
      "in the last 24 hours",
    ]);
  });

  it("leave out what there is none of", () => {
    const two = new Date(NOW).setHours(2, 0, 0, 0);
    const ran = schedule({ name: "often", ran: [due(two, NOW, 75), due(NOW)] });
    const paused = schedule({ name: "off", active: false, missed: [due(two)] });
    expect(of(live(), { schedules: [ran, paused] })).toEqual([
      ["Scheduled runs", "76", "One each time it was due"],
    ]);
    expect(of(live(), { schedules: [ran, schedule({ missed: [due(two)] })] })[0][2]).toBe("One of 77 didn’t run");
  });
});
