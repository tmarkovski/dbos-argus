import { describe, expect, it } from "vitest";
import { HOUR, liveRun, MINUTE, NOW, ran, schedule, SECOND } from "./fixtures.js";
import { apart, missedInWords, nowScale, onTheBar, thinned } from "./now.js";

describe("the scale around now", () => {
  it("keeps order and gives the last minute as much room as hours", () => {
    const { x, now } = nowScale(NOW, NOW - HOUR);
    const times = [-20 * HOUR, -HOUR, -MINUTE, -SECOND, 0, SECOND, MINUTE, HOUR, 4 * HOUR];
    const xs = times.map((t) => x(NOW + t));
    expect(xs).toEqual([...xs].sort((a, b) => a - b));
    expect(xs[4]).toBe(now);
    expect(now - x(NOW - MINUTE)).toBeGreaterThan(10);
  });

  it("reaches back to the oldest run, and holds what is further ahead at the edge", () => {
    const { x, marks } = nowScale(NOW, NOW - 40 * 24 * HOUR);
    expect(x(NOW - 40 * 24 * HOUR)).toBeGreaterThan(0);
    expect(x(NOW + 100 * HOUR)).toBe(100);
    expect(marks[0].label).toBe("30 days ago");
    expect(nowScale(NOW, NOW).marks[0].label).toBe("1 day ago");
  });
});

describe("marks", () => {
  it("pushes crowded ones apart without moving the others", () => {
    expect(apart([10, 11, 12, 80], 12)).toEqual([10, 22, 34, 80]);
  });

  it("merges times far away before those close by", () => {
    const scale = nowScale(NOW, NOW);
    const times = Array.from({ length: 144 }, (_, i) => NOW - (i + 1) * 10 * MINUTE);
    const kept = thinned(times, scale, NOW);
    expect(kept.at(-1)).toBe(NOW - 10 * MINUTE);
    expect(kept.length).toBeLessThan(80);
    expect(kept.length).toBeGreaterThan(20);
  });
});

describe("words on the board", () => {
  it("says what a run is up to", () => {
    const wait = { kind: "message" as const, until_ms: NOW + HOUR };
    expect(onTheBar(liveRun({ last_step: "validate_cart" }))).toBe(
      "Nothing has finished since validate_cart",
    );
    expect(onTheBar(liveRun({ attempts: 3, wait }))).toBe("Started three times, waiting for a message");
    expect(onTheBar(liveRun({ wait }))).toBe("Waiting for a message");
    expect(onTheBar(liveRun({ active_children: 2 }))).toBe("Waiting for 2 runs it started");
  });

  it("mentions other schedules only if they ran at about that time", () => {
    const two = new Date(NOW).setHours(2, 0, 0, 0);
    const missed = schedule({ missed: [two] });
    expect(missedInWords(missed, [missed, schedule({ runs: [ran(two)] })], NOW)).toBe(
      "Nothing ran at 02:00, though other schedules did",
    );
    expect(missedInWords(missed, [missed, schedule({ runs: [ran(two + 5 * HOUR)] })], NOW)).toBe(
      "Nothing ran at 02:00",
    );
    expect(missedInWords({ ...missed, active: false }, [schedule({ runs: [ran(two)] })], NOW)).toBe(
      "Nothing ran at 02:00",
    );
  });
});
