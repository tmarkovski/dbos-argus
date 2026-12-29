import { describe, expect, it } from "vitest";
import { groupBy } from "./group-by.js";

describe("groupBy", () => {
  it("keeps the order of the keys and of the items", () => {
    const groups = groupBy(["pear", "apple", "plum", "avocado"], (w) => w[0]);
    expect([...groups]).toEqual([
      ["p", ["pear", "plum"]],
      ["a", ["apple", "avocado"]],
    ]);
  });

  it("takes any iterable, and any key", () => {
    const groups = groupBy(new Set([1, 2, 3]), (n) => (n > 2 ? null : undefined));
    expect(groups.get(undefined)).toEqual([1, 2]);
    expect(groups.get(null)).toEqual([3]);
    expect(groupBy([], String).size).toBe(0);
  });
});
