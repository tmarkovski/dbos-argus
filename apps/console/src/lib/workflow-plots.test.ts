import { describe, expect, it } from "vitest";
import type { PageRun } from "./api";
import { appVersion, HOUR, MINUTE, NOW, pageRun, SECOND, typical, workflowPage } from "./fixtures.js";
import {
  bandOf,
  belowTheLine,
  columnAt,
  columns,
  columnTicks,
  columnTimes,
  deployLines,
  dotAt,
  spentOn,
  STRIP_HEIGHT,
  strips,
  typicalRun,
  waitWord,
} from "./workflow-plots.js";

const WIDTH = 1200;
const many = (n: number, from: number, r: Partial<PageRun> = {}) =>
  Array.from({ length: n }, (_, i) => pageRun(from - i * MINUTE, r));
const waiting = { work_ms: 5 * SECOND, wait_ms: 60 * SECOND };

/** The bars of a path, as pixels from top to bottom. */
const bars = (path: string) =>
  [...path.matchAll(/M([\d.-]+) ([\d.-]+)h([\d.-]+)V([\d.-]+)/g)].map(([, x, a, w, b]) => ({
    x: Number(x),
    width: Number(w),
    top: Math.min(Number(a), Number(b)),
    bottom: Math.max(Number(a), Number(b)),
  }));

describe("a column for every run", () => {
  it("puts the wait above the line and the rest below", () => {
    const plot = columns(workflowPage({ runs: many(10, 5 * HOUR, waiting), wait_limit_ms: 90_000 }), WIDTH);
    expect(plot.twoSided).toBe(true);
    expect(bars(plot.paths.wait)).toHaveLength(10);
    expect(bars(plot.paths.wait).every((b) => b.bottom === +plot.base.toFixed(1) && b.top >= 0)).toBe(true);
    expect(bars(plot.paths.work).every((b) => b.top === +plot.base.toFixed(1) && b.bottom <= plot.height)).toBe(true);
    // Nobody waited that long, so there is no line for it.
    expect(plot.limit).toBeNull();
  });

  it("stands everything on the line where hardly any run waits", () => {
    const plot = columns(workflowPage({ runs: many(10, 5 * HOUR, { queued_ms: SECOND }) }), WIDTH);
    expect(plot.twoSided).toBe(false);
    const [work, queued] = [bars(plot.paths.work)[0], bars(plot.paths.queued)[0]];
    expect(queued.bottom).toBeLessThanOrEqual(work.top);
    expect(plot.paths.wait).toBe("");
  });

  it("marks the timeout they waited for", () => {
    const late = { ...waiting, wait_ms: 90_000, timed_out_ms: 90_000 };
    const plot = columns(workflowPage({ runs: [...many(9, 5 * HOUR, waiting), ...many(1, HOUR, late)], wait_limit_ms: 90_000 }), WIDTH);
    expect(plot.limit?.label).toBe("90 s");
    expect(plot.grid.every((g) => Math.abs(g.y - (plot.limit?.y ?? 0)) >= 14)).toBe(true);
  });

  it("cuts off one that would flatten all others", () => {
    const usual = many(30, 5 * HOUR);
    const cut = columns(workflowPage({ runs: [...usual, pageRun(HOUR, { work_ms: HOUR })] }), WIDTH);
    expect(cut.longestCut).toBe(HOUR);
    expect(bars(cut.paths.cuts)).toHaveLength(2);
    expect(Math.min(...bars(cut.paths.work).map((b) => b.top))).toBeGreaterThanOrEqual(0);
    const long = columns(workflowPage({ runs: [...usual, pageRun(HOUR, { work_ms: 5 * SECOND })] }), WIDTH);
    expect(long.longestCut).toBeNull();
  });

  it("shows every run, however short", () => {
    const plot = columns(workflowPage({ runs: [...many(5, 5 * HOUR, { work_ms: MINUTE }), pageRun(HOUR, { work_ms: 0 })] }), WIDTH);
    expect(bars(plot.paths.work)).toHaveLength(6);
    expect(bars(plot.paths.work).every((b) => b.bottom - b.top >= 0.9)).toBe(true);
  });

  it("keeps to the last ones when there isn’t room for all", () => {
    const runs = many(400, 20 * HOUR);
    const plot = columns(workflowPage({ runs }), 500);
    expect(plot.runs).toHaveLength(250);
    expect(plot.runs.at(-1)).toBe(runs.at(-1));
  });

  it("marks failed ones and those still going", () => {
    const plot = columns(
      workflowPage({
        runs: [
          pageRun(3 * HOUR, { ...waiting, status: "ERROR" }),
          pageRun(2 * HOUR, { ...waiting, status: "PENDING", completed_ms: null }),
          pageRun(HOUR, { ...waiting, status: "ENQUEUED", completed_ms: null }),
        ],
      }),
      WIDTH,
    );
    expect(bars(plot.paths.failed)).toHaveLength(1);
    expect(bars(plot.paths.running)).toHaveLength(1);
  });

  it("finds room for the words below the line", () => {
    const deep = { work_ms: 50 * SECOND, wait_ms: 60 * SECOND };
    const shallow = { work_ms: SECOND, wait_ms: 60 * SECOND };
    const at = (runs: PageRun[]) => columns(workflowPage({ runs }), WIDTH).free;
    expect(at(many(10, 5 * HOUR, waiting))).toBe(0);
    expect(at([...many(2, 5 * HOUR, deep), ...many(8, 4 * HOUR, shallow)])).toBeCloseTo(244);
    expect(at(many(10, 5 * HOUR, deep))).toBeNull();
  });
});

describe("the column under the pointer", () => {
  it("has its share of the width when there are many", () => {
    expect(bandOf(3, 100, WIDTH)).toEqual({ left: 36, width: 12 });
    // No pixel is left out.
    const found = Array.from({ length: WIDTH + 1 }, (_, x) => columnAt(x, 700, WIDTH));
    expect(found).not.toContain(null);
    expect([found[0], found[WIDTH]]).toEqual([0, 699]);
  });

  it("doesn't reach far from the column when there are few", () => {
    expect(bandOf(0, 1, WIDTH)).toEqual({ left: 572, width: 56 });
    expect(bandOf(1, 2, WIDTH)).toEqual({ left: 872, width: 56 });
    expect([200, 290, 600, 910].map((x) => columnAt(x, 2, WIDTH))).toEqual([null, 0, null, 1]);
  });
});

describe("times under the columns", () => {
  it("stand where the first run after them is", () => {
    const page = workflowPage({ runs: [...many(5, 10 * HOUR), ...many(5, 2 * HOUR)] });
    const ticks = columnTicks(columns(page, WIDTH), page, WIDTH);
    expect(ticks.map((t) => [t.label, t.x])).toEqual([["Mon 06:00", 50]]);
  });

  it("are those of the runs when there is room for them", () => {
    const few = workflowPage({ runs: [pageRun(20 * HOUR), pageRun(5 * MINUTE), pageRun(4 * MINUTE)] });
    const plot = columns(few, WIDTH);
    expect(columnTimes(plot, few, WIDTH)).toEqual(["Sun 18:36", "14:31", "14:32"]);
    expect(columnTimes(plot, few, 240)).toBeNull();
    const more = workflowPage({ runs: many(40, 10 * HOUR) });
    expect(columnTimes(columns(more, WIDTH), more, WIDTH)).toBeNull();
    const none = workflowPage();
    expect(columnTimes(columns(none, WIDTH), none, WIDTH)).toBeNull();
  });

  it("fall back to when the first run started", () => {
    const page = workflowPage({ runs: many(4, 4 * MINUTE) });
    const [tick, ...more] = columnTicks(columns(page, 200), page, 200);
    expect(more).toEqual([]);
    expect(tick).toMatchObject({ at: NOW - 4 * MINUTE, label: "14:32" });
    // In the middle of its 50 px.
    expect(2 * tick.x + (5 * 6.6) / 2).toBeCloseTo(25);
    const none = workflowPage();
    expect(columnTicks(columns(none, WIDTH), none, WIDTH)).toEqual([]);
  });
});

describe("deploys", () => {
  const versions = [
    appVersion({ version: "1.2.0", deployed_ms: NOW - 3 * HOUR }),
    appVersion({ version: "1.1.0", deployed_ms: NOW - 8 * HOUR }),
    appVersion({ version: "1.0.0", deployed_ms: NOW - 90 * HOUR }),
  ];

  it("stand between the runs before and after", () => {
    const page = workflowPage({ versions, runs: [...many(4, 10 * HOUR), ...many(4, 5 * HOUR), ...many(2, HOUR)] });
    expect(deployLines(columns(page, WIDTH), page, WIDTH)).toEqual([
      { version: "1.2.0", at: NOW - 3 * HOUR, x: 80, side: "right", newest: true },
      { version: "1.1.0", at: NOW - 8 * HOUR, x: 40, side: "right", newest: false },
    ]);
  });

  it("turn the label around at the right edge, and leave out one without runs", () => {
    const page = workflowPage({ versions, runs: [...many(39, 10 * HOUR), pageRun(HOUR)] });
    const lines = deployLines(columns(page, WIDTH), page, WIDTH);
    expect(lines[0]).toMatchObject({ version: "1.2.0", side: "left" });
    const none = workflowPage({ versions, runs: many(5, 6 * HOUR) });
    expect(deployLines(columns(none, WIDTH), none, WIDTH)).toEqual([]);
  });
});

describe("what they waited for", () => {
  const step = typical("pay");
  const message = typical("DBOS.recv", { kind: "message" });
  const event = typical("DBOS.getEvent", { kind: "message" });
  const sleep = typical("DBOS.sleep", { kind: "sleep" });

  it("is named if it is one thing", () => {
    expect([[step, message], [event], [sleep, step], [message, sleep], [step]].map(waitWord)).toEqual([
      "Waiting for a message",
      "Waiting for an event",
      "Asleep",
      "Waiting",
      "Waiting",
    ]);
    expect([[step, message], [message, step], [sleep, step]].map(belowTheLine)).toEqual([
      "Everything before the wait",
      "Everything but the waiting",
      "Everything but sleep",
    ]);
  });

  it("leaves out what hardly took time", () => {
    const run = (r: Partial<PageRun>) => spentOn(pageRun(HOUR, r));
    expect(run({ queued_ms: 12 * SECOND, work_ms: 4 * SECOND, wait_ms: 90 * SECOND })).toBe(
      "12 s queued, 4.0 s working, 1 min 30 s waiting",
    );
    expect(run({ queued_ms: 30, work_ms: 4 * SECOND })).toBeNull();
    expect(run({ queued_ms: HOUR, work_ms: 0 })).toBe("1 h queued");
  });
});

describe("a typical run", () => {
  it("numbers steps that come more than once", () => {
    const steps = [typical("ask"), typical("ask", { start_p50_ms: 200 }), typical("pay", { start_p50_ms: 400 })];
    expect(typicalRun(steps, "24h")?.rows.map((r) => [r.name, r.nth])).toEqual([
      ["ask", 1],
      ["ask", 2],
      ["pay", null],
    ]);
    expect(typicalRun([], "24h")).toBeNull();
  });

  it("folds a long wait, but keeps what comes after it in place", () => {
    const steps = [
      typical("pay", { p50_ms: 2 * SECOND, p95_ms: 3 * SECOND }),
      typical("DBOS.recv", { kind: "message", start_p50_ms: 2 * SECOND, p50_ms: 10 * MINUTE, p95_ms: 12 * MINUTE }),
      typical("ship", { start_p50_ms: 10 * MINUTE + 2 * SECOND, p50_ms: 2 * SECOND, p95_ms: 3 * SECOND }),
    ];
    const plot = typicalRun(steps, "24h");
    expect(plot?.axis.stretches.map((s) => s.kind)).toEqual(["plain", "folded", "plain"]);
    const [pay, wait, ship] = plot?.rows ?? [];
    expect(pay.to - pay.from).toBeGreaterThan(10);
    expect(ship.to - ship.from).toBeGreaterThan(10);
    expect(wait).toMatchObject({ name: "Waiting for a message", code: false, wait: true });
    expect(ship.from).toBeCloseTo(wait.to);
  });

  it("links to other workflows but not to steps", () => {
    const steps = [typical("pay"), typical("refund", { kind: "child" }), typical("DBOS.getResult", { kind: "child" })];
    expect(typicalRun(steps, "7d")?.rows.map((r) => [r.name, r.href])).toEqual([
      ["pay", null],
      ["refund", "#/workflows/refund/?range=7d"],
      ["Another run", null],
    ]);
  });

  it("lets a far-out p95 run off the axis", () => {
    const steps = [typical("pay", { p50_ms: SECOND, p95_ms: 100 * SECOND })];
    const [row] = typicalRun(steps, "24h")?.rows ?? [];
    expect(row.to).toBeCloseTo(40);
    expect(row.tail).toBeCloseTo(100);
  });
});

describe("by version", () => {
  const versions = [appVersion({ version: "2" }), appVersion({ version: "1" }), appVersion({ version: "0" })];

  it("has a strip for each that ran, on one axis", () => {
    const runs = [
      ...many(5, 9 * HOUR, { version: "1", work_ms: 2 * SECOND }),
      ...many(4, 2 * HOUR, { version: "2", work_ms: 4 * SECOND }),
      pageRun(HOUR, { version: "2", status: "ERROR", work_ms: SECOND }),
      pageRun(MINUTE, { version: "2", status: "PENDING", completed_ms: null }),
    ];
    const { strips: drawn, ticks, beyond } = strips(workflowPage({ runs, versions }), 500, 3);
    expect(drawn.map((s) => [s.version, s.dots.length, s.failed, s.median])).toEqual([
      ["2", 5, 1, 4 * SECOND],
      ["1", 5, 0, 2 * SECOND],
    ]);
    expect(ticks[0]).toEqual({ x: 0, label: "0 s" });
    expect(beyond).toBe(0);
    expect(drawn.flatMap((s) => s.dots).every((d) => d.x >= 0 && d.x <= 100 && d.y >= 8 && d.y <= STRIP_HEIGHT - 8)).toBe(true);
    expect(strips(workflowPage({ runs, versions }), 500, 1).strips).toHaveLength(1);
  });

  it("uses a log axis when a few took very much longer", () => {
    const runs = [...many(20, 9 * HOUR), ...many(4, 2 * HOUR, { work_ms: HOUR })];
    const { ticks, strips: drawn } = strips(workflowPage({ runs }), 500, 3);
    expect(ticks.map((t) => t.label)).toEqual(["1 s", "10 s", "1 min", "10 min", "1 h"]);
    expect(drawn[0].medianX).toBeGreaterThan(1);
  });

  it("puts what is off the axis at its end", () => {
    const runs = [...many(60, 9 * HOUR), pageRun(HOUR, { work_ms: 50 * SECOND })];
    const { beyond, strips: drawn } = strips(workflowPage({ runs }), 500, 3);
    expect(beyond).toBe(1);
    expect(Math.max(...drawn[0].dots.map((d) => d.x))).toBe(100);
  });

  it("finds the dot next to the pointer", () => {
    const { strips: drawn } = strips(workflowPage({ runs: many(3, HOUR) }), 500, 3);
    const [dot] = drawn[0].dots;
    expect(dotAt(drawn[0].dots, 500, { x: dot.x * 5 + 1, y: dot.y })).toBe(dot);
    expect(dotAt(drawn[0].dots, 500, { x: 20, y: 20 })).toBeNull();
  });
});
