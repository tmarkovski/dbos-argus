import { expect, it } from "vitest";
import { buildFamily, type Run } from "./family.js";
import { family, NOW, SECOND, START, type Sketch } from "./fixtures.js";
import { stepItems } from "./run-steps.js";

const starts = (child: string) => ({ child_workflow_id: child });
const list = (sketches: Record<string, Sketch>, now = NOW) =>
  stepItems(buildFamily(family(sketches)).get(Object.keys(sketches)[0]) as Run, now).map((i) =>
    [i.name, i.children.length || null, i.took, i.failed ? "failed" : null, i.live ? "live" : null]
      .filter((v) => v !== null)
      .join(" "),
  );

it("lists what a run did, with runs of a kind it started together as one", () => {
  expect(
    list({
      launch: {
        at: [0, 0, 60],
        steps: [
          ["load", 0, 1],
          ["DBOS.setEvent", 1, 1],
          ["send", 1, 1, starts("a")],
          ["send", 1, 1, starts("b")],
          ["DBOS.getResult", 1, 20, starts("a")],
          ["DBOS.getResult", 20, 30, starts("b")],
          ["DBOS.sleep", 30, 50],
          ["report", 50, 60, { has_error: true }],
        ],
      },
      a: { name: "send", parent: "launch", at: [1, 5, 20] },
      b: { name: "send", parent: "launch", at: [1, 6, 30], status: "ERROR" },
    }),
  ).toEqual(["load 1.0 s", "send 2 29 s failed", "Asleep 20 s", "report 10 s failed"]);
});

it("ends with what the run is doing now", () => {
  const now = START + 95 * SECOND;
  expect(list({ a: { at: [0, 0, null], steps: [["load", 0, 5]] } }, now)).toEqual([
    "load 5.0 s",
    "Next step, not finished 1 min 30 s live",
  ]);
  expect(list({ a: { at: [0, null, null] } }, now)).toEqual([]);
});

it("sets apart what a fork took over", () => {
  const copied = { copied: true };
  expect(
    list({
      fork: {
        at: [100, 101, 110],
        more: { forked_from: "first" },
        steps: [
          ["load", 0, 2, copied],
          ["send", 2, 2, { ...copied, ...starts("a") }],
          ["DBOS.getResult", 2, 20, { ...copied, ...starts("a") }],
          ["report", 101, 110],
        ],
      },
    }),
  ).toEqual(["load Copied", "send Copied", "report 9.0 s"]);
});

it("doesn't list how long a message was waited for at most", () => {
  const sketch: Sketch = {
    at: [0, 0, 46],
    steps: [
      ["DBOS.recv", 0, 46],
      ["DBOS.sleep", 0, 0],
    ],
  };
  const detail = family({ a: sketch });
  // The server tells the two apart and leaves the second without a phase.
  detail.family[0].phases = detail.family[0].phases.filter((p) => p.function_id !== 2);
  const items = stepItems(buildFamily(detail).get("a") as Run, NOW);
  expect(items.map((i) => i.name)).toEqual(["Waited for a message"]);
});

it("tells a sleep from a wait for a message that was cut off", () => {
  const asked = { sleep_requested_ms: 120 * SECOND };
  const detail = family({
    a: { at: [0, 0, 60], status: "CANCELLED", steps: [["DBOS.sleep", 0, 10, asked], ["DBOS.sleep", 10, 60, asked]] },
  });
  detail.family[0].phases[1].kind = "message";
  const items = stepItems(buildFamily(detail).get("a") as Run, NOW);
  expect(items.map((i) => [i.name, i.took, i.limit])).toEqual([
    ["Asleep", "10 s", "It was asked to last 2 min."],
    ["Waited for a message", "50 s", "It was going to wait for 2 min at most."],
  ]);
});
