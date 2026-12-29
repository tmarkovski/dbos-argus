import { describe, expect, it } from "vitest";
import { HOUR, live, NOW, overview, stats, version } from "./fixtures.js";
import type { VersionUse } from "./api.js";
import { figures, runningNow } from "./overview.js";
import { plainText } from "./words.js";

const notes = (o: Parameters<typeof overview>[0]) => figures(overview(o)).map((f) => [f.value, f.note]);

describe("figures", () => {
  it("compares with the window before", () => {
    const o = {
      current: stats({
        started: 1274,
        succeeded: 964,
        failed: 36,
        duration_p50_ms: 1100,
        duration_p95_ms: 80_000,
        wait_p95_ms: 7000,
      }),
      previous: stats({ started: 924, succeeded: 984, failed: 16, wait_p95_ms: 7020 }),
    };
    expect(notes(o)).toEqual([
      ["1,274", "Up from 924"],
      ["96.4%", "Down from 98.4%"],
      ["1.1 s", "p95 is 80 s"],
      ["7.0 s", "Same as before"],
    ]);
  });

  it("says what it can when there is nothing before", () => {
    const o = {
      range: "30d" as const,
      since_ms: NOW - 30 * 24 * HOUR,
      current: stats({ started: 3000, succeeded: 2990, failed: 10, duration_p50_ms: 5, duration_p95_ms: 9 }),
    };
    expect(notes(o)).toEqual([
      ["3,000", "100 a day"],
      ["99.7%", "10 failed"],
      ["5 ms", "p95 is 9 ms"],
      ["—", "Nothing was queued"],
    ]);
  });

  it("holds up without runs", () => {
    expect(notes({}).map(([value]) => value)).toEqual(["0", "—", "—", "—"]);
  });

  it("fills holes in a trend with the value before", () => {
    const slices = [null, 5, null, 7].map((p) => stats({ duration_p50_ms: p }));
    expect(figures(overview({ slices }))[2].trend).toEqual([5, 5, 5, 7]);
  });
});

describe("what is running", () => {
  const says = (...versions: VersionUse[]) => plainText(runningNow(live({ versions }), NOW) ?? []);
  const old = version({
    version: "1.44.1",
    is_latest: false,
    deployed_ms: NOW - 40 * HOUR,
    last_started_ms: NOW - 5 * HOUR,
  });

  it("names the application, its version and since when", () => {
    expect(says(old, version())).toBe("storefront, running 1.45.0 since 09:36");
    expect(says(version({ application_name: null, deployed_ms: null }))).toBe("Running 1.45.0");
    expect(says()).toBe("");
  });

  it("names a second version that still gets runs", () => {
    expect(says(version(), { ...old, last_started_ms: NOW })).toBe(
      "storefront, running 1.45.0 since 09:36, and 1.44.1",
    );
    const third = { ...old, version: "1.44.0", last_started_ms: NOW };
    expect(says(version(), { ...old, last_started_ms: NOW }, third)).toMatch(/, and two other versions$/);
  });

  it("doesn't call a version running that no run has started on", () => {
    expect(says(old, version({ last_started_ms: null }))).toBe(
      "storefront, running 1.44.1 since Sat 22:36. 1.45.0 was deployed at 09:36, but no run has started on it yet",
    );
    expect(says(old, version({ last_started_ms: null, deployed_ms: NOW - 30 * HOUR }))).toBe(
      "storefront, running 1.44.1 since Sat 22:36. " +
        "1.45.0 was deployed yesterday at 08:36, but no run has started on it in the last day",
    );
    expect(says(version({ last_started_ms: null }))).toBe("storefront, version 1.45.0 since 09:36");
  });

  it("doesn't pick one of several applications", () => {
    expect(says(version(), version({ application_name: "billing", version: "7" }))).toBe("storefront and billing");
  });
});
