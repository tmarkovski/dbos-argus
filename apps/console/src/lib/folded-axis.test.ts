import { describe, expect, it } from "vitest";
import { buildFamily, criticalPath, type Run } from "./family.js";
import { at, family, MINUTE, NOW, SECOND, START, type Sketch } from "./fixtures.js";
import { axisTicks, foldedAxis, offsetLabel, parts } from "./folded-axis.js";

const run = (sketch: Sketch) => buildFamily(family({ run: sketch })).get("run") as Run;
const time = (seconds: number) => START + seconds * SECOND;

/** Half a minute of work around two minutes of sleep. */
const sleeper = run({
  at: [0, 1, 151],
  steps: [
    ["load", 1, 16],
    ["DBOS.sleep", 16, 136],
    ["report", 136, 151],
  ],
});

describe("the time axis", () => {
  it("is an ordinary one for a run that works all the time", () => {
    const axis = foldedAxis(run({ at: [0, 0, 10], steps: [["a", 0, 4], ["b", 4, 10]] }), NOW);
    expect(axis.folded).toBe(false);
    expect(axis.x(time(4))).toBeCloseTo(40);
    expect(axis.x(time(10))).toBe(100);
  });

  it("folds a long sleep and keeps one scale for the rest", () => {
    const axis = foldedAxis(sleeper, NOW);
    expect(axis.stretches.map((s) => s.kind)).toEqual(["plain", "folded", "plain"]);
    const [before, fold, after] = axis.stretches;
    expect(fold.to - fold.from).toBeCloseTo(8);
    const scale = (s: typeof before) => (s.to - s.from) / (s.end - s.start);
    expect(scale(before)).toBeCloseTo(scale(after));
    // In real time the sleep is most of it.
    expect(axis.real(time(136)) - axis.real(time(16))).toBeCloseTo((120 / 151) * 100);
  });

  it("makes room in a fold for a message that came during it", () => {
    const [, fold] = foldedAxis(sleeper, NOW, [time(60)]).stretches;
    expect(fold.to - fold.from).toBeCloseTo(16);
  });

  it("finds the time back from a place", () => {
    const axis = foldedAxis(sleeper, NOW);
    for (const seconds of [0, 5, 16, 80, 136, 150]) {
      expect(axis.t(axis.x(time(seconds)))).toBeCloseTo(time(seconds), 0);
    }
  });

  it("doesn't fold short pauses between steps", () => {
    const steps = Array.from({ length: 10 }, (_, i): [string, number, number] => ["tick", i * 2, i * 2 + 0.1]);
    expect(foldedAxis(run({ at: [0, 0, 19], steps }), NOW).folded).toBe(false);
  });

  it("shows when a waiting run gives up, and when DBOS ends it", () => {
    const now = time(60);
    const waiting = run({
      at: [0, 0, null],
      steps: [["ask", 0, 1]],
      more: { wait: { kind: "message", until_ms: time(900) }, deadline_at: at(3600) },
    });
    const axis = foldedAxis(waiting, now);
    expect(axis.live).toBe(true);
    expect(axis.stretches.filter((s) => s.kind === "ahead").map((s) => s.end)).toEqual([
      time(900),
      time(3600),
    ]);
    expect(axis.x(time(3600))).toBe(100);
    expect(axis.x(now)).toBeLessThan(axis.x(time(900)));
  });

  it("doesn't mistake a long step that isn't recorded yet for a quiet stretch", () => {
    const busy = run({ at: [0, 0, null], steps: [["load", 0, 10]] });
    expect(foldedAxis(busy, time(30)).folded).toBe(false);
    // Until everything else would be a sliver.
    expect(foldedAxis(busy, time(3600)).folded).toBe(true);
  });
});

describe("ticks", () => {
  const boxes = (ticks: ReturnType<typeof axisTicks>, width: number) =>
    ticks
      .map((t) => {
        const size = t.label.length * 6.7;
        const px = (t.x / 100) * width;
        const from = t.align === "start" ? px : t.align === "end" ? px - size : px - size / 2;
        return [from, from + size];
      })
      .sort((a, b) => a[0] - b[0]);

  it("never touch, and start and end come first", () => {
    const axis = foldedAxis(sleeper, NOW);
    for (const width of [140, 320, 800, 1400]) {
      const ticks = axisTicks(axis, width);
      expect(ticks.map((t) => t.label)).toEqual(expect.arrayContaining(["0 s", "2 min 31 s"]));
      const all = boxes(ticks, width);
      for (let i = 1; i < all.length; i++) expect(all[i][0]).toBeGreaterThan(all[i - 1][1]);
    }
    expect(axisTicks(axis, 1400).length).toBeGreaterThan(axisTicks(axis, 320).length);
  });

  it("mark now, and what is ahead by the clock", () => {
    const waiting = run({
      at: [0, 0, null],
      steps: [["ask", 0, 1]],
      more: { wait: { kind: "message", until_ms: NOW + 15 * MINUTE } },
    });
    const ticks = axisTicks(foldedAxis(waiting, NOW), 800);
    expect(ticks.map((t) => t.label)).toEqual(expect.arrayContaining(["0 s", "Now", "14:51"]));
  });

  it("count from the start", () => {
    expect([0, 250, 2500, MINUTE, 75 * SECOND, 3 * MINUTE].map(offsetLabel)).toEqual([
      "0 s",
      "250 ms",
      "2.5 s",
      "1 min",
      "1 min 15 s",
      "3 min",
    ]);
  });
});

it("tells what each part of the time was spent on", () => {
  const axis = foldedAxis(sleeper, NOW);
  expect(parts(axis, criticalPath(sleeper, NOW), sleeper).map((p) => [p.kind, p.label])).toEqual([
    ["queued", "Queued for 1.0 s"],
    ["busy", "15 s"],
    ["quiet", "Asleep for 2 min"],
    ["busy", "15 s"],
  ]);
});
