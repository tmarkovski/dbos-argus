import { expect, it } from "vitest";
import { inLine, numbersIn } from "./values.js";

it("writes a value on one line", () => {
  expect(inLine('{"done": 3, "of": "nine"}')).toBe('done: 3, of: "nine"');
  expect(inLine('"paid"')).toBe('"paid"');
  expect(inLine("[1, [2]]")).toBe("[1,[2]]");
  expect(inLine("{}")).toBe("{}");
  expect(inLine(null)).toBeNull();
  // Not JSON after all.
  expect(inLine("<object at 0x1>")).toBe("<object at 0x1>");
  expect(inLine(JSON.stringify("x".repeat(50)), 10)).toHaveLength(10);
});

it("finds the numbers in a stream", () => {
  expect(numbersIn(["1", "2.5"], "opens")).toEqual([1, 2.5]);
  expect(numbersIn(['{"opens": 1, "at": 5}', '{"opens": 4, "at": 6}'], "opens")).toEqual([1, 4]);
  expect(numbersIn(['{"n": 1, "x": "a"}', '{"n": 4, "x": "b"}'], "opens")).toEqual([1, 4]);
  // Two numbers, and nothing that says which is meant.
  expect(numbersIn(['{"a": 1, "b": 2}', '{"a": 3, "b": 4}'], "opens")).toBeNull();
  expect(numbersIn(['"a"', '"b"'], "opens")).toBeNull();
  expect(numbersIn(["1", null], "opens")).toBeNull();
  expect(numbersIn(["1"], "opens")).toBeNull();
});
