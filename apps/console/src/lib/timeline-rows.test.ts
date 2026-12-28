import { describe, expect, it } from "vitest";
import { buildFamily, type Piece, type Run } from "./family.js";
import { event, family, message, NOW, SECOND, START, type Sketch } from "./fixtures.js";
import { bars, fitsStepByStep, placed, timelineRows, type RowOptions } from "./timeline-rows.js";

const starts = (child: string) => ({ child_workflow_id: child });
const options = (o: Partial<RowOptions> = {}): RowOptions => ({
  steps: false,
  events: [],
  streams: [],
  messages: [],
  held: new Set(),
  opened: {},
  narrow: false,
  now: NOW,
  ...o,
});
const rootOf = (sketches: Record<string, Sketch>) =>
  buildFamily(family(sketches)).get(Object.keys(sketches)[0]) as Run;
const names = (root: Run, o: Partial<RowOptions> = {}) =>
  timelineRows(root, options(o)).rows.map((r) =>
    r.kind === "run" ? r.run.id : r.kind === "step" ? `· ${r.piece.step?.function_name}` : r.kind,
  );

const order: Record<string, Sketch> = {
  order: {
    at: [0, 0, 9],
    steps: [
      ["check", 0, 1],
      ["DBOS.setEvent", 1, 1],
      ["pay", 1, 1, starts("pay")],
      ["DBOS.getResult", 1, 5, starts("pay")],
      ["ship", 5, 9],
    ],
  },
  pay: { parent: "order", at: [1, 2, 5], steps: [["charge", 2, 5]] },
};

/** One run that started many of the same. */
function many(count: number, more: (i: number) => Partial<Sketch> = () => ({})): Run {
  const children = Array.from({ length: count }, (_, i): [string, Sketch] => [
    `child-${i}`,
    { name: "send", parent: "root", at: [0, 0, i + 1], ...more(i) },
  ]);
  return rootOf({ root: { at: [0, 0, 100] }, ...Object.fromEntries(children) });
}

describe("rows of a timeline", () => {
  it("are the runs, or every step where it belongs", () => {
    const root = rootOf(order);
    expect(names(root)).toEqual(["order", "pay"]);
    // Without the event it set, and without the wait, which is the child's own row.
    expect(names(root, { steps: true })).toEqual(["order", "· check", "pay", "· charge", "· ship"]);
  });

  it("add what the first run published and received", () => {
    const o = { events: [event("order", "status", [[1, "paid"]])], messages: [message("order")] };
    expect(names(rootOf(order), o)).toEqual(["order", "published", "messages", "pay"]);
    expect(names(rootOf(order), { messages: [message("pay")] })).toEqual(["order", "pay"]);
  });

  it("lie one under the other", () => {
    const { rows, height } = timelineRows(rootOf(order), options({ steps: true }));
    rows.slice(1).forEach((row, i) => expect(row.top).toBeGreaterThanOrEqual(rows[i].top + rows[i].height));
    expect(height).toBeGreaterThan((rows.at(-1)?.top ?? 0) + 20);
    // Labels above the bars need height of their own.
    expect(timelineRows(rootOf(order), options({ steps: true, narrow: true })).height).toBeGreaterThan(height);
  });

  it("set branches off from each other and from what follows them", () => {
    const root = rootOf({
      root: {
        at: [0, 0, 9],
        steps: [["a", 0, 0, starts("a")], ["b", 0, 0, starts("b")], ["report", 8, 9]],
      },
      a: { parent: "root", at: [0, 0, 5] },
      b: { parent: "root", at: [0, 0, 8] },
      a1: { parent: "a", at: [0, 0, 5] },
    });
    const { rows, rules } = timelineRows(root, options({ steps: true }));
    const top = (key: string) => rows.find((r) => r.key === key)?.top;
    expect(rules).toEqual([top("a"), top("b"), top("root/3")].map((y) => (y ?? 0) - 5));
  });

  it("fold runs of a kind away, except those that matter", () => {
    const root = many(40, (i) => (i === 3 ? { status: "ERROR" } : {}));
    const held = new Set([root.children[1]]);
    const { rows } = timelineRows(root, options({ held }));
    expect(rows).toHaveLength(1 + 12 + 1);
    const shown = rows.flatMap((r) => (r.kind === "run" ? [r.run.id] : []));
    // The failed one, the one that held things up, and the ten that took longest.
    expect(shown.slice(0, 4)).toEqual(["root", "child-1", "child-3", "child-30"]);
    const more = rows.at(-1);
    expect(more?.kind === "more" && more.runs.length).toBe(28);

    const all = timelineRows(root, options({ held, opened: { [more?.key ?? ""]: 200 } })).rows;
    expect(all).toHaveLength(41);
    // One more than the limit doesn't need a row to say so.
    expect(timelineRows(many(13), options()).rows).toHaveLength(14);
  });

  it("go step by step by default only while that stays short", () => {
    const steps = (n: number) =>
      Array.from({ length: n }, (_, i): [string, number, number] => ["step", i, i + 1]);
    expect(fitsStepByStep([rootOf({ a: { at: [0, 0, 30], steps: steps(30) } })])).toBe(true);
    expect(fitsStepByStep([rootOf({ a: { at: [0, 0, 60], steps: steps(60) } })])).toBe(false);
    const root = many(4, () => ({ steps: steps(4) }));
    expect(fitsStepByStep([root, ...root.children])).toBe(false);
  });
});

describe("bars", () => {
  const second = (n: number) => START + n * SECOND;
  const x = (t: number) => (t - START) / SECOND;
  const piece = (kind: Piece["kind"], from: number, to: number | null) =>
    ({ kind, start: second(from), end: to === null ? null : second(to), step: null, child: null }) as Piece;
  const look = (p: Piece) => (p.kind === "child" ? "line" : p.kind === "gap" ? null : "beside");
  const draw = (pieces: Piece[]) =>
    bars(pieces, look, x, second(90), 1000).map((b) => [b.look, b.from, b.to]);

  it("run up to now for what goes on", () => {
    expect(draw([piece("work", 0, 20), piece("gap", 20, 40), piece("running", 40, null)])).toEqual([
      ["beside", 0, 20],
      ["beside", 40, 90],
    ]);
  });

  it("join slivers, and waits for one run after another", () => {
    const slivers = Array.from({ length: 1000 }, (_, i) => piece("work", i * 0.01, (i + 1) * 0.01));
    expect(draw(slivers).length).toBeLessThan(10);
    expect(draw([piece("child", 0, 20), piece("child", 20, 50)])).toEqual([["line", 0, 50]]);
    expect(draw([piece("work", 0, 20), piece("work", 20, 50)])).toHaveLength(2);
  });
});

it("puts labels only where there is room", () => {
  const label = (left: number, ...others: number[]) => ({ width: 50, lefts: [left, ...others] });
  const lefts = (labels: ReturnType<typeof label>[], lines: number[] = []) =>
    placed(labels, 200, 10, lines).map((l) => l.left);
  expect(lefts([label(0), label(30), label(60)])).toEqual([0, 60]);
  // The second choice, where the first is taken or runs over the edge.
  expect(lefts([label(0), label(30, 100), label(180, 160)])).toEqual([0, 100]);
  expect(lefts([label(100)], [120])).toEqual([]);
  expect(lefts([label(100, 10)], [120])).toEqual([10]);
});
