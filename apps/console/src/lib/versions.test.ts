import { describe, expect, it } from "vitest";
import { HOUR, MINUTE, NOW, version } from "./fixtures.js";
import { inUse, lastStartOn, replacedBy } from "./versions.js";

const old = (last_started_ms: number | null, more = {}) =>
  version({ version: "1.44.1", is_latest: false, last_started_ms, ...more });

describe("a version that was replaced", () => {
  it("has had no run since the latest one took over", () => {
    expect(replacedBy([version(), old(NOW - 5 * HOUR)], "1.44.1", NOW)?.version).toBe("1.45.0");
    // One that nothing has started on for a day isn't listed.
    expect(replacedBy([version()], "1.42.0", NOW)?.version).toBe("1.45.0");
    expect(replacedBy([version()], "1.45.0", NOW)).toBeNull();
    expect(replacedBy([version()], null, NOW)).toBeNull();
  });

  it("isn't one that still gets runs", () => {
    expect(replacedBy([version(), old(NOW - 2 * MINUTE)], "1.44.1", NOW)).toBeNull();
  });

  it("nor one whose successor was registered and never used", () => {
    const unused = version({ last_started_ms: null });
    expect(replacedBy([unused, old(NOW - 5 * HOUR)], "1.44.1", NOW)).toBeNull();
  });
});

it("keeps applications apart", () => {
  const versions = [
    version(),
    old(NOW - 5 * HOUR),
    version({ version: "7", application_name: "billing", last_started_ms: NOW }),
  ];
  expect(inUse(versions, "storefront")?.version).toBe("1.45.0");
  expect(inUse(versions, "storefront", "1.45.0")?.version).toBe("1.44.1");
  expect(inUse(versions, null)?.version).toBe("7");
  expect(lastStartOn(versions, "7", "storefront")).toBeNull();
  expect(lastStartOn(versions, "7", "billing")).toBe(NOW);
  // Older rows don't say whose they are.
  expect(lastStartOn([old(NOW, { application_name: null })], "1.44.1", "storefront")).toBe(NOW);
});
