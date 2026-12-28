import { expect, it } from "vitest";
import { withSearch } from "./recent-searches.js";

it("remembers the last three, without what was typed on the way", () => {
  let searches: string[] = [];
  for (const q of ["a", "ac", "acme", "ord-1", "front desk", "Acme"]) searches = withSearch(searches, q);
  expect(searches).toEqual(["Acme", "front desk", "ord-1"]);
});
