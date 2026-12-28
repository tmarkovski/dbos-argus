import { describe, expect, it } from "vitest";
import { HOUR, live, NOW, overview, stats, version } from "./fixtures.js";
import { figures, runningNow } from "./overview.js";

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
  it("names the application, its version and since when", () => {
    const old = version({ version: "1.44.1", is_latest: false });
    expect(runningNow(live({ versions: [old, version()] }), NOW)).toMatchObject({
      apps: "storefront",
      version: { version: "1.45.0" },
      since: "since 09:36",
    });
  });

  it("doesn't pick one of several applications", () => {
    const other = version({ application_name: "billing", version: "7" });
    expect(runningNow(live({ versions: [version(), other] }), NOW)).toEqual({
      apps: "storefront and billing",
      version: null,
      since: "",
    });
  });
});
