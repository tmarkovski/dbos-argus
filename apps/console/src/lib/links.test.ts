import { describe, expect, it } from "vitest";
import { overviewHref, parseRange, queuesHref, runHref, runsHref, workflowHref } from "./links.js";
import { routeUrl } from "./route-url.js";

const parse = (href: string) => routeUrl(new URL(href, "http://localhost/argus/"));

describe("links", () => {
  it("leaves out what is the default", () => {
    expect(runsHref({ name: null, range: "24h" })).toBe("#/runs/");
    expect(runsHref({ name: null, range: "1h" })).toBe("#/runs/?range=1h");
  });

  it("always names the range of the overview, which has no fixed default", () => {
    expect(overviewHref("1h")).toBe("#/?range=1h");
    expect(overviewHref("24h")).toBe("#/?range=24h");
  });

  it("survives names and IDs with characters that mean something in a URL", () => {
    const id = "sched-rollup-2026-12-28T14:30:00+00:00";
    const run = parse(runHref(id, "graph"));
    expect(decodeURIComponent(run.pathname)).toBe(`/runs/${id}/`);
    expect(run.searchParams.get("view")).toBe("graph");

    const step = parse(runHref("a", null, { run: "a/b&c", step: 0 }));
    expect(Object.fromEntries(step.searchParams)).toEqual({ run: "a/b&c", step: "0" });
    expect(runHref("a", null, { run: "b", step: null })).toBe("#/runs/a/?run=b");

    const page = parse(workflowHref("jobs/nightly?#1", "30d"));
    expect(decodeURIComponent(page.pathname.split("/")[2])).toBe("jobs/nightly?#1");
    expect(page.searchParams.get("range")).toBe("30d");

    const runs = parse(runsHref({ queue: "a&b", version: "1.0+x", app: "billing/eu", show: "failed" }));
    expect(Object.fromEntries(runs.searchParams)).toEqual({
      queue: "a&b",
      version: "1.0+x",
      app: "billing/eu",
      show: "failed",
    });
    expect(parse(queuesHref({ schedule: "every 5" })).searchParams.get("schedule")).toBe("every 5");
  });

  it("falls back to a day, or to what it is told, for a range it doesn't know", () => {
    expect(parseRange("7d")).toBe("7d");
    expect(parseRange("2w")).toBe("24h");
    expect(parseRange(null)).toBe("24h");
    expect(parseRange(null, "1h")).toBe("1h");
    expect(parseRange("24h", "1h")).toBe("24h");
  });
});
