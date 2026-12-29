import { describe, expect, it } from "vitest";
import type { RunField } from "./api.js";
import { buildField, fitting, hit, shade, SIZE, timeTicks, volume } from "./field.js";
import { HOUR, MINUTE, NOW, overview } from "./fixtures.js";

const point = (id: string, name: number, status: string, ago: number, took: number | null) =>
  [id, name, status, NOW - ago, took] as RunField["points"][number];

const withRuns = (runs: Partial<RunField>, rest = {}) => {
  const base = overview(rest);
  return { ...base, runs: { ...base.runs, names: ["a", "b"], ...runs } };
};
const box = { width: 1000, height: 340 };

describe("the plot of runs", () => {
  it("places a run by when it started and how long it took", () => {
    const o = withRuns({
      points: [point("x", 0, "SUCCESS", 12 * HOUR, 1000), point("y", 1, "PENDING", 48 * MINUTE, null)],
    });
    const { dots, grid } = buildField(o);
    expect(dots[0].x).toBeCloseTo(500);
    expect(dots[0].y).toBeCloseTo(grid.find((g) => g.label === "1 s")?.y ?? 0);
    // Still running: as high as the time it has been going for.
    expect(dots[1].duration).toBe(48 * MINUTE);
    expect(dots[1].kind).toBe("running");
    expect(grid.map((g) => g.label)).toEqual(["1 s", "10 s", "1 min", "10 min", "1 h"]);
    expect(dots.every((d) => d.y >= 0 && d.y <= SIZE)).toBe(true);
  });

  it("goes lower when many runs are quicker than its usual bottom", () => {
    const quick = Array.from({ length: 10 }, (_, i) => point(`q${i}`, 0, "SUCCESS", i * HOUR, 20));
    const { dots, grid } = buildField(withRuns({ points: quick }));
    expect(grid[0].label).toBe("100 ms");
    expect(dots[0].y).toBeLessThan(SIZE);
  });

  it("holds up without any runs", () => {
    const field = buildField(withRuns({}));
    expect(field.dots).toEqual([]);
    expect(hit(field, { x: 5, y: 5, ...box }, () => true)).toBeNull();
  });
});

describe("cells", () => {
  const dense = withRuns(
    {
      points: [point("f", 1, "ERROR", 24 * HOUR - 45 * MINUTE, 400)],
      cells: [
        [0, 2, 0, 40],
        [0, 2, 1, 2],
        [5, 9, 0, 1],
      ],
    },
    {},
  );
  const field = buildField(dense);

  it("shades by how many runs share one, on a log scale", () => {
    const { paths, most } = shade(field, () => true);
    expect(most).toBe(42);
    expect(paths[4]).not.toBe("");
    expect(paths[0]).not.toBe("");
    expect(shade(field, (name) => name === "b").most).toBe(2);
  });

  it("finds the cell under the pointer, and a failed run before it", () => {
    const middle = {
      x: (0.5 * field.columnWidth * box.width) / SIZE,
      y: box.height - (2.5 * field.rowHeight * box.height) / SIZE,
    };
    expect(hit(field, { ...middle, ...box }, () => true)).toMatchObject({ kind: "cell", count: 42 });
    expect(hit(field, { ...middle, ...box }, (n) => n === "b")).toMatchObject({ kind: "cell", count: 2 });

    const [dot] = field.dots;
    const at = { x: (dot.x * box.width) / SIZE + 3, y: (dot.y * box.height) / SIZE - 3 };
    expect(hit(field, { ...at, ...box }, () => true)).toMatchObject({ kind: "dot", dot: { id: "f" } });
  });

  it("covers the durations it says", () => {
    const [from, to] = field.rowRange(0);
    expect(from).toBeCloseTo(200);
    expect(field.rowRange(1)[0]).toBeCloseTo(to);
  });
});

describe("bars under the plot", () => {
  it("counts one workflow's runs from its dots and cells", () => {
    const o = withRuns({
      points: [
        point("1", 0, "SUCCESS", 10 * MINUTE, 5),
        point("2", 0, "ERROR", 11 * MINUTE, 5),
        point("3", 1, "SUCCESS", 12 * MINUTE, 5),
      ],
      cells: [[47, 0, 0, 7]],
      failure_sample: 3,
    });
    const { others, failed } = volume(o, buildField(o), "a");
    expect(others.at(-1)).toBe(8);
    // Each failure drawn stands for three.
    expect(failed.at(-1)).toBe(3);
  });
});

describe("time ticks", () => {
  const labels = (range: Parameters<typeof timeTicks>[0], span: number, until = NOW) =>
    timeTicks(range, until - span, until).map((t) => t.label);

  it("lands on round local times and leaves room for now", () => {
    expect(labels("1h", HOUR)).toEqual(["13:40", "13:50", "14:00", "14:10", "14:20", "14:30"]);
    expect(labels("24h", 24 * HOUR)).toEqual([
      "Sun 15:00",
      "18:00",
      "21:00",
      "00:00",
      "03:00",
      "06:00",
      "09:00",
      "12:00",
    ]);
    expect(labels("7d", 7 * 24 * HOUR)).toHaveLength(7);
    expect(labels("7d", 7 * 24 * HOUR)[0]).toBe("Tue 22 Dec");
    expect(labels("30d", 30 * 24 * HOUR)[0]).toBe("29 Nov");
  });

  it("starts on the first one when the window does", () => {
    const three = new Date(2026, 11, 28, 15).getTime();
    expect(timeTicks("24h", three - 24 * HOUR, three)[0].at).toBe(three - 24 * HOUR);
  });

  it("skips one that would sit under the word now", () => {
    const until = new Date(2026, 11, 28, 15, 1, 30).getTime();
    expect(labels("1h", HOUR, until).at(-1)).toBe("14:50");
  });

  it("keeps an even rhythm when there is little room", () => {
    const since = NOW - 24 * HOUR;
    const ticks = timeTicks("24h", since, NOW).map((t) => ({
      ...t,
      x: (100 * (t.at - since)) / (24 * HOUR),
    }));
    const shown = (width: number) => fitting(ticks, width).map((t) => t.label);
    expect(shown(1300)).toHaveLength(8);
    expect(shown(280)).toEqual(["Sun 15:00", "00:00", "09:00"]);
    expect(shown(0)).toEqual([]);
  });
});
