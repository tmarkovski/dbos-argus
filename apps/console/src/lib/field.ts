/**
 * Geometry of the overview's plot: every run at the time it started, as high as
 * the time it took, on a log scale. Coordinates run from 0 to SIZE both ways with
 * y pointing down, and are stretched to whatever room the plot has.
 */
import type { Overview, Range } from "./api";
import { clock, clockSeconds, date, day, DAY, HOUR } from "./format";
import { isFailed, isRunning, isUnfinished } from "./runs";

export const SIZE = 1000;

export type DotKind = "done" | "failed" | "running" | "queued";

export type Dot = {
  id: string;
  x: number;
  y: number;
  name: string | null;
  status: string;
  kind: DotKind;
  created: number;
  duration: number;
};

export type Cell = { column: number; row: number; name: string | null; count: number };

export type Field = {
  since: number;
  span: number;
  dots: Dot[];
  /** Successful runs, counted per time bucket and duration, when there are too
   * many for a dot each. */
  cells: Cell[];
  columnWidth: number;
  rowHeight: number;
  /** Durations a row of cells covers. */
  rowRange: (row: number) => [number, number];
  grid: { y: number; label: string }[];
};

const LOWEST_MS = 200;
const LOWEST_WITH_QUICK_RUNS_MS = 10;
const GRID: [number, string][] = [
  [100, "100 ms"],
  [1_000, "1 s"],
  [10_000, "10 s"],
  [60_000, "1 min"],
  [600_000, "10 min"],
  [HOUR, "1 h"],
  [10 * HOUR, "10 h"],
  [2 * DAY, "2 days"],
  [20 * DAY, "20 days"],
];

function kindOf(status: string): DotKind {
  if (isFailed(status)) return "failed";
  if (isRunning(status)) return "running";
  return isUnfinished(status) ? "queued" : "done";
}

export function buildField(overview: Overview): Field {
  const { since_ms: since, until_ms: until, runs } = overview;
  const span = until - since;
  const durations = runs.points.map(([, , , created, took]) => took ?? until - created);
  const longest = Math.max(0, ...durations);
  const dense = runs.cells.length > 0;

  // Cells come in rows the server fixed, so the scale has to follow them. Without
  // any, it follows the runs.
  const rowLog = Math.log(runs.cell_max_ms / runs.cell_min_ms) / runs.cell_rows;
  let low = Math.log(LOWEST_MS);
  let high = Math.log(Math.max(60_000, longest * 1.6));
  if (dense) {
    low = Math.log(runs.cell_min_ms);
    const top = Math.max(...runs.cells.map(([, row]) => row + 1));
    const rows = Math.max(top, Math.ceil((Math.log(Math.max(longest, 1)) - low) / rowLog)) + 1;
    high = low + rowLog * Math.min(runs.cell_rows, Math.max(rows, 12));
  } else if (durations.filter((d) => d < LOWEST_MS).length > durations.length / 50) {
    low = Math.log(LOWEST_WITH_QUICK_RUNS_MS);
  }

  const yOf = (ms: number) => {
    const at = (Math.log(Math.max(1, ms)) - low) / (high - low);
    return SIZE * (1 - Math.min(1, Math.max(0, at)));
  };

  return {
    since,
    span,
    dots: runs.points.map(([id, name, status, created], i) => ({
      id,
      x: (SIZE * (created - since)) / span,
      y: yOf(durations[i]),
      name: runs.names[name],
      status,
      kind: kindOf(status),
      created,
      duration: durations[i],
    })),
    cells: runs.cells.map(([column, row, name, count]) => ({
      column,
      row,
      name: runs.names[name],
      count,
    })),
    columnWidth: (SIZE * overview.bucket_ms) / span,
    rowHeight: (SIZE * rowLog) / (high - low),
    rowRange: (row) => [
      runs.cell_min_ms * Math.exp(row * rowLog),
      runs.cell_min_ms * Math.exp((row + 1) * rowLog),
    ],
    grid: GRID.filter(([ms]) => Math.log(ms) > low && Math.log(ms) < high).map(([ms, label]) => ({
      y: yOf(ms),
      label,
    })),
  };
}

/** A zero-length line per dot: with round caps and a stroke that doesn't scale,
 * that is a circle however far the plot is stretched. */
export function dotPath(dots: Pick<Dot, "x" | "y">[]): string {
  return dots.map((d) => `M${d.x.toFixed(1)} ${d.y.toFixed(1)}h.01`).join("");
}

function cellBox(field: Field, column: number, row: number): string {
  const x = column * field.columnWidth;
  const width = Math.max(1, Math.min(field.columnWidth - 1.4, SIZE - x));
  const y = SIZE - (row + 1) * field.rowHeight;
  return `M${x.toFixed(1)} ${y.toFixed(1)}h${width.toFixed(1)}v${(field.rowHeight - 4).toFixed(1)}h${(-width).toFixed(1)}z`;
}

export const SHADES = [0.16, 0.34, 0.56, 0.78, 1];

/** Cells as one path per shade, faintest first. Counts are spread too widely for
 * a linear scale. */
export function shade(field: Field, test: (name: string | null) => boolean): { paths: string[]; most: number } {
  const counts = new Map<string, number>();
  for (const c of field.cells) {
    if (!test(c.name)) continue;
    const key = `${c.column}:${c.row}`;
    counts.set(key, (counts.get(key) ?? 0) + c.count);
  }
  const most = Math.max(1, ...counts.values());
  const paths = SHADES.map(() => "");
  for (const [key, n] of counts) {
    const [column, row] = key.split(":").map(Number);
    const level = Math.ceil((SHADES.length * Math.log(n + 1)) / Math.log(most + 1));
    paths[Math.max(1, level) - 1] += cellBox(field, column, row);
  }
  return { paths, most };
}

export type Hit =
  | { kind: "dot"; dot: Dot }
  | { kind: "cell"; column: number; row: number; count: number; path: string };

/** What is under the pointer. A failed or running run wins from its neighbors. */
export function hit(
  field: Field,
  at: { x: number; y: number; width: number; height: number },
  test: (name: string | null) => boolean,
): Hit | null {
  const reach = field.cells.length > 0 ? 10 : 26;
  const [scaleX, scaleY] = [at.width / SIZE, at.height / SIZE];
  let best: Dot | null = null;
  let distance = reach * reach;
  for (const dot of field.dots) {
    if (!test(dot.name)) continue;
    const d =
      (dot.x * scaleX - at.x) ** 2 +
      (dot.y * scaleY - at.y) ** 2 -
      (dot.kind === "done" ? 0 : 60);
    if (d < distance) [distance, best] = [d, dot];
  }
  if (best) return { kind: "dot", dot: best };

  const column = Math.floor(at.x / scaleX / field.columnWidth);
  const row = Math.floor((SIZE - at.y / scaleY) / field.rowHeight);
  const count = field.cells
    .filter((c) => c.column === column && c.row === row && test(c.name))
    .reduce((n, c) => n + c.count, 0);
  return count > 0 ? { kind: "cell", column, row, count, path: cellBox(field, column, row) } : null;
}

/** Runs started per time bucket: those that failed, and all the others. */
export function volume(
  overview: Overview,
  field: Field,
  focus: string | null,
): { others: number[]; failed: number[] } {
  if (focus === null) {
    return {
      others: overview.buckets.map((b) => b.succeeded + b.cancelled + b.active),
      failed: overview.buckets.map((b) => b.failed),
    };
  }
  const others = overview.buckets.map(() => 0);
  const failed = overview.buckets.map(() => 0);
  const last = others.length - 1;
  for (const dot of field.dots) {
    if (dot.name !== focus) continue;
    const column = Math.min(last, Math.max(0, Math.floor(dot.x / field.columnWidth)));
    if (dot.kind === "failed") failed[column] += overview.runs.failure_sample;
    else others[column]++;
  }
  for (const c of field.cells) if (c.name === focus && c.column <= last) others[c.column] += c.count;
  return { others, failed };
}

/** Bars standing on `height`, `lift` raising each above what is already there. */
export function barPath(
  values: number[],
  lift: number[] | null,
  most: number,
  step: number,
  width: number,
  height: number,
  room = SIZE,
): string {
  return values
    .map((n, i) => {
      const x = i * step;
      const w = Math.min(width, room - x);
      if (n === 0 || w <= 0) return "";
      const h = (n / most) * height;
      const base = height - ((lift?.[i] ?? 0) / most) * height;
      return `M${x.toFixed(1)} ${base.toFixed(1)}v${(-h).toFixed(1)}h${w.toFixed(1)}v${h.toFixed(1)}z`;
    })
    .join("");
}

// --- time axis ------------------------------------------------------------------

export type Tick = { at: number; label: string };

/** How a tick is labelled. The first one says which day it is, too. */
export function tickLabel(range: Range, ms: number, first: boolean): string {
  if (range === "30d") return date(ms);
  if (range === "7d") return day(ms);
  return range === "24h" && first ? `${day(ms).slice(0, 3)} ${clock(ms)}` : clock(ms);
}

/** Round local times, leaving room for "Now" at the end. */
export function timeTicks(range: Range, since: number, until: number): Tick[] {
  const ticks: Tick[] = [];
  const last = until - (until - since) * 0.05;
  const at = new Date(since);
  if (range === "1h") {
    at.setMinutes(Math.ceil((at.getMinutes() + at.getSeconds() / 60) / 10) * 10, 0, 0);
  } else if (range === "24h") {
    const hours = at.getHours() + at.getMinutes() / 60 + at.getSeconds() / 3600;
    at.setHours(Math.ceil(hours / 3) * 3, 0, 0, 0);
  } else if (at.getHours() + at.getMinutes() + at.getSeconds() > 0) {
    at.setHours(24, 0, 0, 0);
  }
  while (at.getTime() < last) {
    ticks.push({ at: at.getTime(), label: tickLabel(range, at.getTime(), ticks.length === 0) });
    // By the calendar, so that ticks stay on midnight when clocks change.
    if (range === "1h") at.setMinutes(at.getMinutes() + 10);
    else if (range === "24h") at.setHours(at.getHours() + 3);
    else at.setDate(at.getDate() + (range === "7d" ? 1 : 5));
  }
  return ticks;
}

/**
 * Every tick, or every other one, or every third, …: as many as fit side by side in
 * `width` pixels, and none that would run into "Now" at the right end. `x` is in percent.
 */
export function fitting<T extends { x: number; label: string }>(ticks: T[], width: number): T[] {
  const half = (t: T) => t.label.length * 3.2;
  const start = (t: T) => (t.x < 2 ? (t.x / 100) * width : (t.x / 100) * width - half(t));
  const end = (t: T) => start(t) + 2 * half(t);
  for (let n = 1; n < ticks.length; n++) {
    const some = ticks.filter((t, i) => i % n === 0 && end(t) < width - 38);
    if (some.every((t, i) => i === 0 || start(t) - end(some[i - 1]) >= 14)) return some;
  }
  return ticks.slice(0, 1);
}

/** When a dot's run started: with seconds in the short ranges, where they show. */
export function startedAt(ms: number, range: Range): string {
  if (range === "1h") return clockSeconds(ms);
  return range === "24h" ? clock(ms) : `${day(ms)}, ${clock(ms)}`;
}
