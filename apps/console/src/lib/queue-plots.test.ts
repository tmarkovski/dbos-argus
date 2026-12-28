import { describe, expect, it } from "vitest";
import { activity, due, HOUR, MINUTE, NOW, scheduled } from "./fixtures.js";
import { DAY } from "./format.js";
import {
  axisTicks,
  barsPath,
  beside,
  buildAxis,
  deployMarks,
  duePaths,
  FLOOR,
  nearest,
  pile,
  recentBars,
  tallest,
  waitDots,
  waitHeight,
} from "./queue-plots.js";

const axis = buildAxis(activity());
const height = waitHeight(0);

describe("the axis", () => {
  it("runs from the start of the range to as far ahead as schedules are known", () => {
    expect(axis.x(NOW - 24 * HOUR)).toBe(0);
    expect(axis.x(NOW)).toBe(80);
    expect(axis.x(NOW + 6 * HOUR)).toBe(100);
    expect(axis.x(NOW - 9 * DAY)).toBe(0);
  });

  it("has as many labels as fit, and none on top of Now or a deploy", () => {
    const wide = axisTicks("24h", axis, NOW, [NOW - 5.6 * HOUR], 740);
    expect(wide.map((t) => t.label)).toEqual([
      ...["Sun 15:00", null, "21:00", "00:00", "03:00", "06:00", null, "12:00", null, "18:00"],
    ]);
    // Centred on its line, the first one would stick out.
    expect(wide.map((t) => t.centred)).toEqual([false, ...Array(9).fill(true)]);
    // With fewer lines, they are where the most labels have room.
    const narrow = axisTicks("24h", axis, NOW, [NOW - 5.6 * HOUR], 374);
    expect(narrow.map((t) => t.label)).toEqual(["Sun 18:00", "00:00", "06:00", null, "18:00"]);
  });

  it("names the newest deploy in full, and older ones where there is room", () => {
    const deploy = (version: string, hours: number) => ({
      version,
      deployed_ms: NOW - hours * HOUR,
      is_latest: hours === 5,
    });
    const marks = deployMarks([deploy("1.43.0", 23), deploy("1.44.0", 6), deploy("1.45.0", 5)], axis, NOW, 740);
    expect(marks.map((m) => [m.version, m.note, m.left === null])).toEqual([
      ["1.45.0", " deployed 09:36", false],
      ["1.44.0", "", true],
      ["1.43.0", "", false],
    ]);
    // Close to an edge, the label stays inside.
    expect(deployMarks([deploy("1.43.0", 23.9)], axis, NOW, 740)[0].left).toBe(0);
  });
});

describe("waits", () => {
  it("are as tall as they are long, on a log scale", () => {
    expect(height(10)).toBe(height(200));
    expect(height(6 * HOUR)).toBe(34);
    expect(height(9 * HOUR)).toBe(34);
    expect(waitHeight(30 * HOUR)(6 * HOUR)).toBeLessThan(34);
    const [second, minute, hour] = [height(1000), height(MINUTE), height(HOUR)];
    expect(second).toBeLessThan(minute);
    expect(minute).toBeLessThan(hour);
    expect(barsPath([[NOW, 6 * HOUR, 0]], axis, height)).toBe(`M800.0 ${FLOOR}v-34.0`);
  });

  it("grow for as long as nothing takes the oldest run", () => {
    const { path, left } = pile(NOW - 3 * HOUR, NOW, axis, height);
    expect(left).toBeCloseTo(70);
    const points = [...path.matchAll(/L([\d.]+) ([\d.]+)/g)].map(([, x, y]) => [Number(x), Number(y)]);
    expect(points[0]).toEqual([700, 43.4]);
    expect(points.at(-1)).toEqual([800, Number((FLOOR - height(3 * HOUR)).toFixed(1))]);
    // Queued before the range: it starts at the edge, and isn't short there.
    const old = pile(NOW - 40 * HOUR, NOW, axis, waitHeight(40 * HOUR));
    expect(old.left).toBe(0);
    expect(Number(/L0.00 ([\d.]+)/.exec(old.path)?.[1])).toBeLessThan(20);
    // Queued just now: still wide enough to see.
    expect(pile(NOW - 100, NOW, axis, height).left).toBeCloseTo(79.25);
  });

  it("are scattered along a scale that holds them all", () => {
    expect(waitDots([100, 5000]).ticks.map((t) => t.label)).toEqual(["1 s", "10 s", "1 min", "10 min"]);
    expect(waitDots([3 * HOUR]).ticks.at(-1)?.label).toBe("1 h");
    expect(waitDots([]).path).toBe("");
  });
});

describe("a remark", () => {
  const text = "x".repeat(20);
  it("goes where there is room", () => {
    expect(beside(text, [50, 52], 700, "before")).toEqual({ right: "calc(50.00% + 6px)" });
    expect(beside(text, [50, 52], 700, "after")).toEqual({ left: "calc(52.00% + 6px)" });
    expect(beside(text, [5, 8], 700, "before")).toEqual({ left: "calc(8.00% + 6px)" });
    expect(beside(text, [90, 92], 700, "after")).toEqual({ right: "calc(10.00% + 6px)" });
    expect(beside(text, [5, 95], 700, "before")).toEqual({ left: "4px" });
  });
});

describe("schedules", () => {
  it("get a mark for each due time, or a band for many", () => {
    const { marks, bands } = duePaths([due(NOW), due(NOW - 12 * HOUR, NOW - 6 * HOUR, 72)], axis);
    expect(marks).toBe("M800.0 15v14");
    expect(bands).toBe("M400.0 15H600.0v14H400.0z");
  });

  it("show how their last runs went", () => {
    const bars = recentBars(
      [
        scheduled(NOW - 3 * HOUR, { duration_ms: 1000 }),
        scheduled(NOW - 2 * HOUR, { duration_ms: 4000, status: "ERROR" }),
        scheduled(NOW - HOUR, { status: null, workflow_id: null, duration_ms: null }),
        scheduled(NOW, { status: "PENDING", duration_ms: null }),
      ],
      40,
    );
    expect(bars.map((b) => [b.kind, b.height])).toEqual([
      ["ran", 9.5],
      ["failed", 38],
      ["none", 36],
      ["running", 3],
    ]);
    expect(bars[3].x + bars[3].width).toBeLessThan(100);
  });
});

describe("under the pointer", () => {
  it("finds the closest, and nothing that is too far off", () => {
    const place = ([first, last]: [number, number]): [number, number] => [first, last];
    const all: [number, number][] = [
      [0, 100],
      [200, 200],
    ];
    expect(nearest(all, place, 50, 10)).toBe(all[0]);
    expect(nearest(all, place, 193, 10)).toBe(all[1]);
    expect(nearest(all, place, 150, 10)).toBeNull();
  });

  it("prefers the tallest bar", () => {
    const runs: [number, number, number][] = [
      [10, 5, 0],
      [12, 500, 1],
      [90, 900, 2],
    ];
    expect(tallest(runs, 10, 4)).toBe(runs[1]);
    expect(tallest(runs, 50, 4)).toBeNull();
  });
});
