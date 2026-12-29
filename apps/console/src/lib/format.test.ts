import { describe, expect, it } from "vitest";
import {
  atWhen,
  duration,
  elapsed,
  inWords,
  InWords,
  list,
  percent,
  plural,
  shortId,
  shortVersion,
  soFar,
  when,
  whenInText,
} from "./format.js";

const at = (...parts: [number, number, number, number?, number?]) => new Date(...parts).getTime();

describe("duration", () => {
  it.each([
    [0, "0 ms"],
    [640, "640 ms"],
    [999.6, "1.0 s"],
    [1_400, "1.4 s"],
    [9_960, "10 s"],
    [89_400, "89 s"],
    [90_000, "1 min 30 s"],
    [120_000, "2 min"],
    [599_600, "10 min"],
    [1_199_000, "20 min"],
    [3_569_000, "59 min"],
    [3_571_000, "1 h"],
    [3_599_800, "1 h"],
    [5.4 * 3_600_000, "5 h 24 min"],
    [9.999 * 3_600_000, "10 h"],
    [28 * 3_600_000, "28 h"],
    [80 * 3_600_000, "3 days"],
    [null, "—"],
  ])("writes %s ms as %s", (ms, text) => {
    expect(duration(ms)).toBe(text);
  });

  it("doesn't tick through seconds once a minute has passed", () => {
    expect(elapsed(400)).toBe("0 s");
    expect(elapsed(33_400)).toBe("33 s");
    expect(elapsed(125_000)).toBe("2 min");
    expect(elapsed(3_599_000)).toBe("59 min");
    expect(elapsed(3_600_000)).toBe("1 h");
  });

  it("doesn't run ahead of the clock", () => {
    expect(soFar(125_900)).toBe("2 min 5 s");
    expect(soFar(1_199_000)).toBe("19 min");
    expect(soFar(3_599_000)).toBe("59 min");
  });
});

describe("words", () => {
  it("spells out small numbers", () => {
    expect(inWords(6)).toBe("six");
    expect(InWords(12)).toBe("Twelve");
    expect(inWords(13)).toBe("13");
    expect(inWords(0)).toBe("no");
  });

  it("counts and lists", () => {
    expect(plural(1, "run")).toBe("1 run");
    expect(plural(1200, "run")).toBe("1,200 runs");
    expect(list(["a", "b", "c"])).toBe("a, b and c");
    expect(list(["a"])).toBe("a");
  });

  it("keeps a decimal only where it tells something", () => {
    expect(percent(3, 1000)).toBe("0.3%");
    expect(percent(20, 316)).toBe("6.3%");
    expect(percent(1, 2)).toBe("50%");
    expect(percent(0, 9)).toBe("0%");
    expect(percent(0, 0)).toBe("—");
  });
});

describe("times", () => {
  const now = at(2026, 11, 28, 14, 36);

  it("adds the day only when it isn't today", () => {
    expect(when(at(2026, 11, 28, 9, 16), now)).toBe("09:16");
    expect(when(at(2026, 11, 27, 11, 36), now)).toBe("Sun 11:36");
    expect(when(at(2026, 11, 12, 11, 36), now)).toBe("12 Dec 11:36");
  });

  it("goes by the calendar, not by 24 hours", () => {
    expect(whenInText(at(2026, 11, 27, 23, 59), now)).toBe("yesterday 23:59");
    expect(whenInText(at(2026, 11, 29, 2), now)).toBe("tomorrow 02:00");
    expect(whenInText(at(2026, 11, 28, 0, 1), now)).toBe("00:01");
  });

  it("can follow a verb", () => {
    expect(atWhen(at(2026, 11, 28, 2), now)).toBe("at 02:00");
    expect(atWhen(at(2026, 11, 27, 23, 59), now)).toBe("yesterday at 23:59");
    expect(atWhen(at(2026, 11, 29, 2), now)).toBe("tomorrow at 02:00");
    expect(atWhen(at(2026, 11, 25, 2), now)).toBe("on Fri at 02:00");
    expect(atWhen(at(2026, 11, 12, 2), now)).toBe("on 12 Dec at 02:00");
  });
});

describe("short names", () => {
  it("cuts generated IDs and leaves chosen ones", () => {
    expect(shortId("9e6b8a16-3f0e-4f6a-9a53-0d7f0a5b7c21")).toBe("9e6b8a16");
    // DBOS appends the step number to a child's ID.
    expect(shortId("9e6b8a16-3f0e-4f6a-9a53-0d7f0a5b7c21-4")).toBe("9e6b8a16-4");
    // These two were made in the same minute.
    expect(shortId("01a2bf1f-083a-738d-9d31-530fd2547a97")).toBe("…d2547a97");
    expect(shortId("01a2bf1f-58b7-710f-a8e6-adf430111b08-12-3")).toBe("…30111b08-12-3");
    expect(shortId("campaign-winter-2026")).toBe("campaign-winter-2026");
  });

  it("cuts versions that are digests", () => {
    expect(shortVersion("d41d8cd98f00b204e9800998ecf8427e")).toBe("d41d8cd9");
    expect(shortVersion("1.45.0")).toBe("1.45.0");
  });
});
