import { describe, expect, it } from "vitest";
import { buildFamily, type Run } from "./family.js";
import { event, family, message, NOW, type Sketch } from "./fixtures.js";
import { place } from "./graph-layout.js";
import { graphOf, stripOf, type Card } from "./graph.js";

const starts = (child: string) => ({ child_workflow_id: child });

/** Two segments; the first sends three batches of which one fails, the second none. */
const sketches: Record<string, Sketch> = {
  launch: {
    at: [0, 1, 30],
    steps: [
      ["load", 1, 2],
      ["segment", 2, 2, starts("vip")],
      ["segment", 2, 2, starts("new")],
      ["DBOS.getResult", 2, 20, starts("vip")],
      ["DBOS.getResult", 20, 25, starts("new")],
      ["DBOS.sleep", 25, 30],
    ],
  },
  vip: {
    name: "segment",
    parent: "launch",
    at: [2, 2, 20],
    status: "ERROR",
    steps: [0, 1, 2].map((i) => ["batch", 3, 3, starts(`batch-${i}`)]),
    more: { error_message: "1 of 3 batches failed" },
  },
  new: { name: "segment", parent: "launch", at: [2, 2, 25] },
  "batch-0": { name: "batch", parent: "vip", at: [3, 3, 10] },
  "batch-1": {
    name: "batch",
    parent: "vip",
    at: [3, 3, 18],
    status: "ERROR",
    steps: [
      ["email", 3, 10, { has_error: true }],
      ["email", 10, 18, { has_error: true }],
    ],
    more: { error_message: "too many connections" },
  },
  "batch-2": { name: "batch", parent: "vip", at: [3, 3, 9] },
};

function graph(from = sketches, more: Parameters<typeof family>[1] = {}, opened = {}) {
  const detail = family(from, more);
  const root = buildFamily(detail).get(Object.keys(from)[0]) as Run;
  return graphOf(root, detail, NOW, opened);
}
const run = (cards: Card[], id: string) => {
  const card = cards.find((c) => c.id === id);
  if (card?.kind !== "run") throw new Error(`no run ${id}`);
  return card;
};
const group = (cards: Card[]) => {
  const card = cards.find((c) => c.kind === "group");
  if (card?.kind !== "group") throw new Error("no group");
  return card;
};

describe("cards", () => {
  it("one for each run, and one for several that started nothing themselves", () => {
    const { cards } = graph();
    expect(cards.map((c) => c.kind)).toEqual(["run", "run", "group", "run"]);
    expect(group(cards).rows.map((r) => [r.run.id, r.note])).toEqual([
      ["batch-0", null],
      ["batch-1", "Two tries. too many connections"],
      ["batch-2", null],
    ]);
  });

  it("list steps, errors, what was published, and the last message nobody read", () => {
    const { cards } = graph(sketches, {
      events: [event("launch", "progress", [[5, { done: 3 }]])],
      streams: [{ workflow_id: "launch", key: "opens", entries: 6, closed: false }],
      messages: [
        message("launch", { message_id: "1" }),
        message("launch", { message_id: "2", topic: "pause", value_decoded: '{"by": "kai"}' }),
        message("vip", { consumed: true }),
      ],
    });
    const root = run(cards, "launch");
    expect(root.lines.map((l) => l.kind === "step" && [l.item.name, l.item.children.length])).toEqual([
      ["load", 0],
      ["segment", 2],
      ["Asleep", 0],
    ]);
    expect(root.published.map((p) => [p.key, p.text])).toEqual([
      ["progress", "done: 3"],
      ["opens", "stream, 6 values"],
    ]);
    expect(root.message).toMatchObject({ text: 'by: "kai"', others: 1, latest: { topic: "pause" } });
    expect(root.full).toBeGreaterThan(root.height);
    expect(run(cards, "vip").error).toBe("1 of 3 batches failed");
    expect(run(cards, "vip").message).toBeNull();
  });

  it("leave out steps in the middle of a long run, but not what matters", () => {
    const steps = Array.from({ length: 100 }, (_, i): NonNullable<Sketch["steps"]>[number] => [
      `step-${i}`,
      i,
      i + 1,
      { has_error: i === 50 },
    ]);
    const long = { a: { at: [0, 0, 100], steps } satisfies Sketch };
    const lines = (opened = {}) => run(graph(long, {}, opened).cards, "a").lines;
    expect(lines().map((l) => (l.kind === "more" ? l.steps : l.item.name))).toEqual([
      "step-0",
      "step-1",
      "step-2",
      "step-3",
      46,
      "step-50",
      45,
      "step-96",
      "step-97",
      "step-98",
      "step-99",
    ]);
    expect(lines({ a: 100 })).toHaveLength(100);
  });

  it("leave out some of the steps that started runs only when there are a great many", () => {
    /** Every other step starts a run, and one of those failed. */
    const alternating = (count: number): Record<string, Sketch> => ({
      a: {
        at: [0, 0, 100],
        steps: Array.from({ length: count }, (_, i) =>
          i % 2 === 0 ? ["note", i, i + 1] : ["c", i, i, starts(`c-${i}`)],
        ),
      },
      ...Object.fromEntries(
        Array.from({ length: count / 2 }, (_, i): [string, Sketch] => [
          `c-${2 * i + 1}`,
          { name: "c", parent: "a", at: [0, 0, 5], status: 2 * i + 1 === 51 ? "ERROR" : "SUCCESS" },
        ]),
      ),
    });
    const all = graph(alternating(30));
    expect(run(all.cards, "a").lines.map((l) => l.kind)).not.toContain("more");
    expect(all.cards).toHaveLength(16);

    const some = graph(alternating(200));
    expect(some.cards).toHaveLength(21);
    expect(some.cards.map((c) => c.id)).toContain("c-51");
    // 19 from either end and the one that failed, with the steps between them.
    expect(run(some.cards, "a").lines.flatMap((l) => (l.kind === "more" ? [[l.steps, l.runs]] : []))).toEqual([
      [17, 16],
      [65, 64],
    ]);
    expect(graph(alternating(200), {}, { a: 50 }).cards).toHaveLength(71);
  });

  it("stand for the rest when a run started a great many", () => {
    const children = (count: number, below: boolean) =>
      Object.fromEntries(
        Array.from({ length: count }, (_, i): [string, Sketch][] => [
          [`c-${i}`, { name: "c", parent: "root", at: [0, 0, i + 1] }],
          ...(below ? [[`g-${i}`, { name: "g", parent: `c-${i}`, at: [0, 0, 1] }] as [string, Sketch]] : []),
        ]).flat(),
      );
    const root: Sketch = {
      at: [0, 0, 100],
      steps: Array.from({ length: 30 }, (_, i) => ["c", 0, 0, starts(`c-${i}`)]),
    };
    const alike = group(graph({ root, ...children(30, false) }).cards);
    expect([alike.rows.length, alike.runs.length]).toEqual([12, 30]);

    const { cards, arrows } = graph({ root, ...children(30, true) });
    const more = cards.find((c) => c.kind === "more");
    expect(more?.kind === "more" && more.runs.length).toBe(18);
    expect(arrows.filter((a) => a.from === "root")).toHaveLength(13);
    expect(graph({ root, ...children(30, true) }, {}, { [more?.id ?? ""]: 50 }).cards).toHaveLength(61);
  });
});

it("draws a run in proportion, with waits for several runs as one", () => {
  const root = buildFamily(family(sketches)).get("launch") as Run;
  expect(stripOf(root, NOW).map(([kind, left, width]) => [kind, Math.round(left), Math.round(width)])).toEqual([
    ["q", 0, 3],
    ["k", 3, 3],
    ["h", 7, 93],
  ]);
});

describe("layout", () => {
  it("puts what was started to the right, in order, without overlaps", async () => {
    const drawn = graph();
    const { at, arrows, width, height } = await place(drawn);
    const box = (c: Card) => {
      const { x, y } = at.get(c.id) ?? { x: NaN, y: NaN };
      return { x, y, right: x + c.width, bottom: y + c.full };
    };
    const [root, vip, batches, other] = drawn.cards.map(box);
    expect(vip.x).toBeGreaterThan(root.right);
    expect(other.x).toBe(vip.x);
    expect(other.y).toBeGreaterThan(vip.bottom);
    expect(batches.x).toBeGreaterThan(vip.right);
    for (const b of [root, vip, batches, other]) {
      expect(b.x).toBeGreaterThanOrEqual(24);
      expect(b.right).toBeLessThanOrEqual(width);
      expect(b.bottom).toBeLessThanOrEqual(height);
    }
    expect(arrows).toHaveLength(3);
    // What failed is drawn last, over the others.
    expect(arrows.map((a) => a.failed)).toEqual([false, true, true]);
  });
});
