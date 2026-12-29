/** What stands in the timeline of a run, from top to bottom, and how high. */
import type { RunEvent, RunMessage, RunStep } from "./api";
import { ranFor, isPublish, isStart, type Piece, type Run } from "./family";
import { groupBy } from "./group-by";

type Unplaced = { key: string; depth: number } & (
  | { kind: "run"; run: Run; named: boolean }
  | { kind: "step"; run: Run; piece: Piece }
  | { kind: "published"; run: Run }
  | { kind: "messages"; run: Run }
  | { kind: "more"; runs: Run[]; name: string }
);
export type Row = Unplaced & { top: number; height: number };

export type Rows = {
  rows: Row[];
  /** Where a line sets one branch off from the next. */
  rules: number[];
  height: number;
};

/** Runs of one workflow under one parent that are shown before the rest shares a row. */
const FEW = 12;
/** How many more each press adds. */
export const MORE_AT_ONCE = 200;
/** Up to this many rows, a run is shown step by step unless somebody asks otherwise. */
const STEP_BY_STEP = 14;

export type RowOptions = {
  /** A row for each step, instead of all on the row of their run. */
  steps: boolean;
  events: RunEvent[];
  streams: { workflow_id: string }[];
  messages: RunMessage[];
  /** Runs that held the first one up. Never folded away. */
  held: Set<Run>;
  /** Additional runs shown, by the key of the row that stands for them. */
  opened: Record<string, number>;
  /** Labels above the rows rather than beside them. */
  narrow: boolean;
  now: number;
};

/** Steps worth a row of their own. The others are shown some other way: as an event, or as
 * the run they started or waited for. */
export function stepPieces(run: Run): Piece[] {
  return run.pieces.filter((p) => {
    if (p.kind === "queued" || p.kind === "gap") return false;
    if (p.kind === "running") return run.steps.some((s) => !isPublish(s));
    if (p.kind === "child") return p.child === null && p.step !== null;
    return !(p.step && isPublish(p.step));
  });
}

/** Whether step by step is the better way to show it: when that doesn't get long. */
export function fitsStepByStep(runs: Run[]): boolean {
  const rows = runs.length + runs.reduce((sum, r) => sum + stepPieces(r).length, 0);
  return rows <= STEP_BY_STEP || (runs.length === 1 && rows <= 40);
}

export function timelineRows(root: Run, options: RowOptions): Rows {
  const { steps, narrow } = options;
  const rows: Row[] = [];
  const rules: number[] = [];
  let y = 0;
  const add = (row: Unplaced, height: number) => {
    const full = narrow ? height + 14 : height;
    rows.push({ ...row, top: y, height: full });
    y += full;
  };
  const branches = root.children.some((c) => c.children.length > 0);

  function visit(run: Run, depth: number) {
    const named = run === root && !steps;
    add({ kind: "run", key: run.id, run, depth, named }, named ? 50 : depth < 2 ? 34 : 28);
    if (run === root) {
      const published = [...options.events, ...options.streams];
      if (published.some((e) => e.workflow_id === run.id)) {
        add({ kind: "published", key: `${run.id}/published`, run, depth: 1 }, 28);
      }
      if (options.messages.some((m) => m.workflow_id === run.id)) {
        add({ kind: "messages", key: `${run.id}/messages`, run, depth: 1 }, 26);
      }
    }
    const visible = pickChildren(run, options);
    const place = (child: Run) => stepThatStarted(run, child)?.function_id ?? Infinity;
    // Under the first run, what has runs of its own is set off, and so is what follows it.
    let setOff = false;
    const rule = () => {
      rules.push(y + 4);
      y += 9;
    };
    const items: { at: number; order: number; draw: () => void }[] = visible.map((v) => ({
      at: v.kind === "run" ? v.run.created : Infinity,
      order: v.kind === "run" ? place(v.run) : place(v.runs[0]) + 0.5,
      draw: () => {
        if (v.kind === "more") {
          add({ ...v, depth: depth + 1 }, 28);
          return;
        }
        if (run === root && branches) {
          rule();
          setOff = true;
        }
        visit(v.run, depth + 1);
      },
    }));
    if (steps) {
      for (const piece of stepPieces(run)) {
        const order = piece.step?.function_id ?? Infinity;
        const key = `${run.id}/${piece.step?.function_id ?? "now"}`;
        items.push({
          at: piece.start,
          order,
          draw: () => {
            if (setOff) rule();
            setOff = false;
            add({ kind: "step", key, run, piece, depth: depth + 1 }, 28);
          },
        });
      }
    }
    items.sort((a, b) => a.order - b.order || a.at - b.at);
    if (run === root && items.length > 0 && !branches) rule();
    for (const item of items) item.draw();
  }

  visit(root, 0);
  return { rows, rules, height: y + 6 };
}

function stepThatStarted(parent: Run, child: Run): RunStep | undefined {
  return parent.steps.find((s) => isStart(s) && s.child_workflow_id === child.id);
}

type Child = { kind: "run"; run: Run } | { kind: "more"; key: string; name: string; runs: Run[] };

/** Every child, or where there are too many alike: those that failed, still run, held the
 * run up or took longest, and one row for the rest. */
function pickChildren(run: Run, { held, opened, now }: RowOptions): Child[] {
  const out: Child[] = [];
  for (const [name, alike] of groupBy(run.children, (c) => c.name)) {
    const key = `${run.id}/more/${name}`;
    const room = FEW + (opened[key] ?? 0);
    if (alike.length <= room + 1) {
      out.push(...alike.map((r) => ({ kind: "run", run: r }) as const));
      continue;
    }
    const interest = (r: Run) =>
      (held.has(r) ? 8 : 0) + (r.failed ? 4 : 0) + (r.live ? 2 : 0) + (r.children.length > 0 ? 1 : 0);
    const chosen = new Set(
      [...alike]
        .sort((a, b) => interest(b) - interest(a) || (ranFor(b, now) ?? 0) - (ranFor(a, now) ?? 0))
        .slice(0, room),
    );
    out.push(...alike.filter((r) => chosen.has(r)).map((r) => ({ kind: "run", run: r }) as const));
    out.push({ kind: "more", key, name, runs: alike.filter((r) => !chosen.has(r)) });
  }
  return out;
}

// --- bars ------------------------------------------------------------------------

/** What a stretch on a row looks like: held the run up, ran alongside, failed, waiting,
 * waiting for a run, queued, still running. */
export type Look = "held" | "beside" | "failed" | "wait" | "line" | "queued" | "running";

export type Bar = {
  look: Look;
  from: number;
  to: number;
  /** The one behind it, or the longest of several drawn as one. */
  piece: Piece;
};

/**
 * Pieces of a run as bars in percent. Slivers that touch are drawn as one, so that a run
 * of ten thousand steps doesn't need more elements than the plot has pixels.
 */
export function bars(
  pieces: Piece[],
  look: (piece: Piece) => Look | null,
  x: (t: number) => number,
  now: number,
  width: number,
): Bar[] {
  const pixel = 100 / Math.max(1, width);
  const out: Bar[] = [];
  for (const piece of pieces) {
    const kind = look(piece);
    if (kind === null) continue;
    const from = x(piece.start);
    const to = Math.max(from, x(piece.end ?? now));
    const previous = out.at(-1);
    const thin = to - from < 2 * pixel && previous && previous.to - previous.from < 24 * pixel;
    // One line for several runs waited for in turn.
    const joins = kind === "line" || thin;
    if (previous && joins && previous.look === kind && from - previous.to < 1.5 * pixel) {
      previous.to = Math.max(previous.to, to);
      const length = (p: Piece) => (p.end ?? now) - p.start;
      if (length(piece) > length(previous.piece)) previous.piece = piece;
      continue;
    }
    out.push({ look: kind, from, to, piece });
  }
  return out;
}

/** Puts labels where there is room, the first in the list first. Each comes with the places
 * it may go to, best first. None goes over one of the `lines`. All in pixels. */
export function placed<T extends { width: number; lefts: number[] }>(
  labels: T[],
  room: number,
  gap = 10,
  lines: number[] = [],
): (T & { left: number })[] {
  const out: (T & { left: number })[] = [];
  for (const label of labels) {
    const left = label.lefts.find(
      (l) =>
        l >= 0 &&
        l + label.width <= room &&
        lines.every((x) => x < l - 2 || x > l + label.width + 2) &&
        out.every((o) => l + label.width + gap <= o.left || l >= o.left + o.width + gap),
    );
    if (left !== undefined) out.push({ ...label, left });
  }
  return out;
}

/** About how wide a name in the code font gets, at 11.5 pixels. */
export const codeWidth = (text: string) => text.length * 6.9;
