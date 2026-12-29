import { describe, expect, it } from "vitest";
import {
  buildFamily,
  criticalPath,
  delayBy,
  descend,
  failedFirst,
  heldUp,
  pieceName,
  ranFor,
  triesAtEnd,
  type Piece,
  type Run,
} from "./family.js";
import { at, family, NOW, SECOND, START, type Sketch } from "./fixtures.js";

const seconds = (ms: number | null) => (ms === null ? null : Math.round((ms - START) / 100) / 10);
const brief = (p: Piece) => `${p.run.id} ${p.kind} ${seconds(p.start)}–${seconds(p.end)}`;
const failure = { has_error: true };
const starts = (child: string) => ({ child_workflow_id: child });

/** A run that loads something, starts two others and waits for both. The first of them is
 * queued for a while, the second takes longest. */
const campaign: Record<string, Sketch> = {
  launch: {
    at: [0, 1, 21],
    steps: [
      ["load", 1, 2],
      ["send", 2, 2, starts("a")],
      ["send", 2, 2, starts("b")],
      ["DBOS.getResult", 2, 12, starts("a")],
      ["DBOS.getResult", 12, 18, starts("b")],
      ["report", 18, 21],
    ],
  },
  // Listed the wrong way round: equal start times say nothing about the order.
  b: { name: "send", parent: "launch", at: [2, 2, 18], steps: [["email", 2, 18]] },
  a: { name: "send", parent: "launch", at: [2, 6, 12], steps: [["email", 6, 12]] },
};

const read = (sketches: Record<string, Sketch>) => {
  const runs = buildFamily(family(sketches));
  const get = (id: string) => runs.get(id) as Run;
  return { get, root: get(Object.keys(sketches)[0]) };
};

describe("a family of runs", () => {
  it("lists children in the order they were started", () => {
    expect(descend(read(campaign).root).map((r) => r.id)).toEqual(["launch", "a", "b"]);
  });

  it("covers a run from start to end, and says where nothing is recorded", () => {
    const { root } = read({ a: { at: [0, 1, 10], steps: [["one", 1, 2], ["two", 5, 6]] } });
    expect(root.pieces.map(brief)).toEqual([
      "a queued 0–1",
      "a work 1–2",
      "a gap 2–5",
      "a work 5–6",
      "a gap 6–10",
    ]);
  });

  it("leaves out the moment a run was started, which is DBOS at work", () => {
    expect(read(campaign).root.pieces.map((p) => p.kind)).toEqual([
      "queued",
      "work",
      "child",
      "child",
      "work",
    ]);
  });

  it("sees that a run waits for another before DBOS has recorded it", () => {
    const { root, get } = read({
      parent: { at: [0, 0, null], steps: [["send", 0, 0, starts("child")]] },
      child: { parent: "parent", at: [0, 0, null] },
    });
    const last = root.pieces.at(-1);
    expect(last?.kind).toBe("child");
    expect(last?.child).toBe(get("child"));
    // Without anything to wait for, it is busy with a step.
    expect(get("child").pieces.at(-1)?.kind).toBe("running");
  });

  it("counts from the start when the run wasn't queued, though its first step came later", () => {
    const runs = buildFamily(family({ a: { at: [0, 0, 60], steps: [["load", 5, 60]] } }));
    const run = runs.get("a") as Run;
    expect(ranFor(run, NOW)).toBe(60 * SECOND);
    expect(run.pieces.map((p) => p.kind)).toEqual(["gap", "work"]);
  });

  it("counts from when a worker took the run", () => {
    const { root } = read({ a: { at: [0, 4, 10] } });
    expect(ranFor(root, NOW)).toBe(6 * SECOND);
    expect(ranFor(read({ a: { at: [0, null, null] } }).root, NOW)).toBeNull();
    expect(ranFor(read({ a: { at: [0, 4, null] } }).root, START + 9 * SECOND)).toBe(5 * SECOND);
  });
});

describe("what held a run up", () => {
  it("goes through the run that was done last, not through what ran alongside", () => {
    const { root, get } = read(campaign);
    const path = criticalPath(root, NOW);
    expect(path.map(brief)).toEqual([
      "launch queued 0–1",
      "launch work 1–2",
      "b work 2–18",
      "launch work 18–21",
    ]);
    expect(heldUp(path, get("b").pieces[0], NOW)).toBe(true);
    expect(get("a").pieces.some((p) => heldUp(path, p, NOW))).toBe(false);
  });

  it("includes the time that run was queued", () => {
    const { root } = read({
      order: {
        at: [0, 0, 9],
        steps: [
          ["pay", 0, 0, starts("pay")],
          ["DBOS.getResult", 0, 9, starts("pay")],
        ],
      },
      pay: { parent: "order", at: [0, 7, 9], steps: [["charge", 7, 9]] },
    });
    expect(criticalPath(root, NOW).map(brief)).toEqual(["pay queued 0–7", "pay work 7–9"]);
  });

  it("ends now while the run goes on", () => {
    const { root } = read({
      a: { at: [0, 0, null], steps: [["one", 0, 2]], more: { wait: { kind: "message", until_ms: NOW } } },
    });
    const now = START + 60 * SECOND;
    expect(criticalPath(root, now).map((p) => [p.kind, seconds(p.end)])).toEqual([
      ["work", 2],
      ["message", 60],
    ]);
  });
});

describe("how much later a run got on because of another", () => {
  it("counts up to when the next slowest was done", () => {
    const { root, get } = read(campaign);
    expect(delayBy(get("b"), root, NOW)).toMatchObject({ whom: root, ms: 6 * SECOND, others: true });
  });

  it("is nothing for one that others outlasted", () => {
    const { root, get } = read(campaign);
    expect(delayBy(get("a"), root, NOW)).toBeNull();
    expect(delayBy(root, root, NOW)).toBeNull();
  });

  it("says how much of it was spent in a queue", () => {
    const { root, get } = read({
      order: {
        at: [0, 0, 51],
        steps: [
          ["pay", 0, 0, starts("pay")],
          ["DBOS.getResult", 0, 51, starts("pay")],
        ],
      },
      pay: { parent: "order", at: [0, 41, 51], steps: [["charge", 41, 51]] },
    });
    expect(delayBy(get("pay"), root, NOW)).toMatchObject({
      ms: 51 * SECOND,
      queued: 41 * SECOND,
      others: false,
    });
  });
});

describe("failures", () => {
  const failing = read({
    order: { at: [0, 0, 9], status: "ERROR", steps: [["pay", 0, 0, starts("pay")]] },
    pay: {
      parent: "order",
      at: [0, 0, 8],
      status: "ERROR",
      steps: [
        ["check", 0, 1, failure],
        ["charge", 1, 2, failure],
        ["DBOS.sleep", 2, 3],
        ["charge", 3, 8, failure],
      ],
    },
  });

  it("began in the innermost run that failed", () => {
    expect(failedFirst(failing.root).map((r) => r.id)).toEqual(["pay"]);
    expect(failedFirst(read(campaign).root)).toEqual([]);
  });

  it("counts tries of the step it failed at, whatever it slept between them", () => {
    expect(triesAtEnd(failing.get("pay"))).toBe(2);
    expect(triesAtEnd(failing.root)).toBe(0);
  });
});

it("names pieces", () => {
  const { root } = read({
    a: {
      at: [0, 1, null],
      steps: [["load", 1, 2], ["DBOS.sleep", 2, 5], ["DBOS.getEvent", 5, 6]],
      more: { wait: { kind: "message", until_ms: Date.parse(at(90)) } },
    },
  });
  expect(root.pieces.map((p) => pieceName(p).text)).toEqual([
    "Queued",
    "load",
    "Asleep",
    "Waited for an event",
    "Waiting for a message",
  ]);
});
