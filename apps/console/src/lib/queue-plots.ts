/**
 * Geometry of the queues and schedules chart. Across, it is in percent of the time
 * from the start of the range to as far ahead as schedules are known, or in
 * thousandths of that within a drawing that is stretched to the room it gets. Down,
 * it is in pixels.
 */
import type { Activity, Range, ScheduledRun, Stretch } from "./api";
import { tickLabel, timeTicks } from "./field";
import { DAY, HOUR, shortVersion, when } from "./format";
import { isFailed, isRunning } from "./runs";

const MINUTE = 60_000;

export const QUEUE_ROW = 54;
/** Where bars stand. */
export const FLOOR = 45;
const TALLEST = 34;
const SHORTEST = 1.6;
const SHORT_WAIT_MS = 200;

export const SCHEDULE_ROW = 44;
const MARK_TOP = 15;
const MARK_HEIGHT = 14;

/** Roughly how wide a character is, in the text of the chart. */
const PER_CHARACTER = 6.1;
const PER_CODE_CHARACTER = 7.3;

export type Axis = { since: number; end: number; x: (ms: number) => number };

export function buildAxis(a: Pick<Activity, "since_ms" | "until_ms" | "horizon_ms">): Axis {
  const [since, end] = [a.since_ms, a.until_ms + a.horizon_ms];
  return {
    since,
    end,
    x: (ms) => Math.min(100, Math.max(0, (100 * (ms - since)) / (end - since))),
  };
}

const at = (axis: Axis, ms: number) => (axis.x(ms) * 10).toFixed(1);

// --- queues ---------------------------------------------------------------------

/** How tall a wait is, on a log scale that reaches six hours, or twelve, or as many
 * times that as it takes to hold the longest wait. */
export function waitHeight(longest: number): (ms: number) => number {
  const low = Math.log(SHORT_WAIT_MS);
  const doubled = Math.max(0, Math.ceil(Math.log2(longest / (6 * HOUR))));
  const high = Math.log(6 * HOUR * 2 ** doubled);
  return (ms) =>
    Math.min(
      TALLEST,
      Math.max(SHORTEST, (TALLEST * (Math.log(Math.max(ms, SHORT_WAIT_MS)) - low)) / (high - low)),
    );
}

/** A bar for each run, at the time it was queued. */
export function barsPath(runs: [number, number, number][], axis: Axis, height: (ms: number) => number): string {
  return runs.map(([ms, wait]) => `M${at(axis, ms)} ${FLOOR}v${(-height(wait)).toFixed(1)}`).join("");
}

export type Pile = { path: string; left: number };

/** Runs that still wait: as tall at each moment as the oldest had waited by then. */
export function pile(oldest: number, now: number, axis: Axis, height: (ms: number) => number): Pile {
  const from = Math.min(now, Math.max(oldest, axis.since));
  const right = axis.x(now);
  // However new it is, it has to be seen.
  const left = Math.max(0, Math.min(axis.x(from), right - 0.75));
  const steps = 40;
  // Most of the points are at the start, where a log scale is steep.
  const points = Array.from({ length: steps + 1 }, (_, i) => {
    const part = (i / steps) ** 2.4;
    const x = left + part * (right - left);
    return `L${(x * 10).toFixed(2)} ${(FLOOR - height(from + part * (now - from) - oldest)).toFixed(1)}`;
  });
  return { path: `M${(left * 10).toFixed(2)} ${FLOOR}${points.join("")}V${FLOOR}z`, left };
}

export type Place = { left?: string; right?: string };

/**
 * Where a remark goes: `side` of what it is about, on the other side when there is no
 * room, or at the start, over whatever is there.
 */
export function beside(
  text: string,
  [from, to]: [number, number],
  width: number,
  side: "before" | "after",
): Place {
  const needed = text.length * PER_CHARACTER + 20;
  const before = (from / 100) * width >= needed;
  const after = (1 - to / 100) * width >= needed;
  if (before && (side === "before" || !after)) {
    return { right: `calc(${(100 - from).toFixed(2)}% + 6px)` };
  }
  return after ? { left: `calc(${to.toFixed(2)}% + 6px)` } : { left: "4px" };
}

// --- schedules ------------------------------------------------------------------

/** A mark for each due time, and a band for those too close together for that. */
export function duePaths(stretches: Stretch[], axis: Axis): { marks: string; bands: string } {
  let [marks, bands] = ["", ""];
  for (const [first, last, n] of stretches) {
    if (n === 1) marks += `M${at(axis, first)} ${MARK_TOP}v${MARK_HEIGHT}`;
    else bands += `M${at(axis, first)} ${MARK_TOP}H${at(axis, last)}v${MARK_HEIGHT}H${at(axis, first)}z`;
  }
  return { marks, bands };
}

export type RecentBar = { x: number; width: number; height: number; kind: "ran" | "failed" | "running" | "none" };

/** The last times it was due, side by side, each as tall as its run took long. */
export function recentBars(recent: ScheduledRun[], height: number): RecentBar[] {
  const longest = Math.max(1, ...recent.map((r) => r.duration_ms ?? 0));
  const step = 100 / recent.length;
  // Few of them would otherwise become wide blocks.
  const width = Math.min(4, step * 0.7);
  return recent.map((r, i) => ({
    x: i * step + (step - width) / 2,
    width,
    height:
      r.status === null
        ? height - 4
        : Math.max(3, ((r.duration_ms ?? 0) / longest) * (height - 2)),
    kind:
      r.status === null
        ? "none"
        : isFailed(r.status)
          ? "failed"
          : isRunning(r.status)
            ? "running"
            : "ran",
  }));
}

// --- axis -----------------------------------------------------------------------

export type AxisTick = {
  at: number;
  x: number;
  label: string | null;
  /** Whether its label is centred on the line. At the edge it starts there. */
  centred: boolean;
};

/**
 * Lines at round times, as many as have room for their labels. One whose label would
 * touch "Now", the line of a deploy or the label before it goes without.
 */
export function axisTicks(
  range: Range,
  axis: Axis,
  now: number,
  deploys: number[],
  width: number,
): AxisTick[] {
  const px = (ms: number) => (axis.x(ms) / 100) * width;
  const times = timeTicks(range, axis.since, axis.end).map((t) => t.at);
  const wide = (label: string) => label.length * 6.4;
  const room = Math.max(0, ...times.map((ms) => wide(tickLabel(range, ms, false)))) + 14;
  let every = 1;
  while (every < times.length && px(times[every]) - px(times[0]) < room) every++;

  const from = (offset: number): AxisTick[] => {
    // The end of the last label that is shown.
    let taken = -Infinity;
    return times
      .filter((_, i) => i % every === offset)
      .map((ms, i) => {
        const label = tickLabel(range, ms, i === 0);
        const centred = px(ms) >= wide(label) / 2;
        const start = px(ms) - (centred ? wide(label) / 2 : 0);
        const end = start + wide(label);
        const touches = (at: number, gap: number) => px(at) > start - gap && px(at) < end + gap;
        const hidden = start - taken < 14 || touches(now, 24) || deploys.some((d) => touches(d, 6));
        if (!hidden) taken = end;
        return { at: ms, x: axis.x(ms), label: hidden ? null : label, centred };
      });
  };
  const labels = (ticks: AxisTick[]) => ticks.filter((t) => t.label !== null).length;
  // Where the lines start is free, so it can be where the most labels have room.
  return Array.from({ length: every }, (_, offset) => from(offset)).reduce((best, ticks) =>
    labels(ticks) > labels(best) ? ticks : best,
  );
}

export type DeployMark = {
  version: string;
  x: number;
  /** Where its label starts, in pixels. null when there is no room for one. */
  left: number | null;
  note: string;
};

/** Newest first, named as far as the names don't touch. */
export function deployMarks(deploys: Activity["deploys"], axis: Axis, now: number, width: number): DeployMark[] {
  let free = Infinity;
  return deploys
    .toSorted((a, b) => b.deployed_ms - a.deployed_ms)
    .map((d, i) => {
      const version = shortVersion(d.version);
      const note = i === 0 ? ` deployed ${when(d.deployed_ms, now)}` : "";
      const wide = version.length * PER_CODE_CHARACTER + note.length * PER_CHARACTER;
      const x = axis.x(d.deployed_ms);
      const left = Math.max(0, Math.min(width - wide, (x / 100) * width - wide / 2));
      const fits = left + wide + 12 <= free;
      if (fits) free = left;
      return { version, x, left: fits ? left : null, note };
    });
}

// --- under the pointer ----------------------------------------------------------

/** The closest to `ms` within `reach` of it. */
export function nearest<T>(all: T[], place: (item: T) => [number, number], ms: number, reach: number): T | null {
  let best: T | null = null;
  let distance = reach;
  for (const item of all) {
    const [from, to] = place(item);
    const d = Math.max(0, from - ms, ms - to);
    if (d <= distance) [distance, best] = [d, item];
  }
  return best;
}

/** Of the bars that close to `ms`, the tallest, since that is the one to be seen. */
export function tallest(
  runs: [number, number, number][],
  ms: number,
  reach: number,
): [number, number, number] | null {
  let best: [number, number, number] | null = null;
  for (const r of runs) {
    if (Math.abs(r[0] - ms) <= reach && (best === null || r[1] > best[1])) best = r;
  }
  return best;
}

// --- how long runs waited -------------------------------------------------------

const WAIT_TICKS: [number, string][] = [
  [1_000, "1 s"],
  [10_000, "10 s"],
  [MINUTE, "1 min"],
  [10 * MINUTE, "10 min"],
  [HOUR, "1 h"],
  [6 * HOUR, "6 h"],
  [DAY, "1 day"],
  [7 * DAY, "7 days"],
];

/** A dot for each wait on a log scale, scattered in height so that they don't hide
 * each other. */
export function waitDots(waits: number[]): { path: string; ticks: { x: number; label: string }[] } {
  const low = Math.log(100);
  const high = Math.log(Math.max(10 * MINUTE, 1.1 * Math.max(0, ...waits)));
  const x = (ms: number) => (1000 * (Math.log(Math.max(110, ms)) - low)) / (high - low);
  return {
    path: waits.map((ms, i) => `M${x(ms).toFixed(0)} ${4 + ((i * 7919) % 27)}h.01`).join(""),
    ticks: WAIT_TICKS.filter(([ms]) => Math.log(ms) <= high).map(([ms, label]) => ({ x: x(ms) / 10, label })),
  };
}
