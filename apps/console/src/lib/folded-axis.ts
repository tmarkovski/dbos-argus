/**
 * The time axis of a run. A run can work for half a minute and then wait for two days,
 * so stretches in which nothing works are folded when they would crowd out everything
 * else. All that isn't folded keeps one scale.
 *
 * Positions are in percent of the plot's width.
 */
import { clock, DAY, daysAgo, duration, HOUR, when } from "./format";
import { descend, type Piece, type Run } from "./family";

export type Stretch = {
  start: number;
  end: number;
  from: number;
  to: number;
  /** `ahead`: still to come. */
  kind: "plain" | "folded" | "ahead";
};

export type Axis = {
  created: number;
  now: number;
  /** When the run ended, or now. */
  until: number;
  live: boolean;
  stretches: Stretch[];
  folded: boolean;
  x: (t: number) => number;
  t: (x: number) => number;
  /** The same moment on an axis without folds. */
  real: (t: number) => number;
};

const SECOND = 1000;
const MINUTE = 60 * SECOND;

/** Shorter work doesn't show, folds or not. */
const NOTICEABLE_MS = 50;
/** Between two steps, a workflow that is only this long without one is busy itself. */
const BREATHER_MS = 2 * SECOND;
const FOLD_WIDTH = 8;
/** With a message in it, whose name needs room. */
const WIDE_FOLD_WIDTH = 16;
const AHEAD_WIDTH = 7.5;
/** What folds and the future take up at most. */
const MOST_FOLDED = 45;

export function foldedAxis(root: Run, now: number, messages: number[] = []): Axis {
  const { created } = root;
  const runs = descend(root);
  // What it started can outlive it.
  const live = runs.some((r) => r.live);
  const until = Math.max(created + 1, ...(live ? [now] : runs.map((r) => r.ended ?? created)));
  const folds = foldable(runs, created, until).map(([start, end]): Fold => {
    const wide = messages.some((t) => t > start && t < end);
    return { start, end, width: wide ? WIDE_FOLD_WIDTH : FOLD_WIDTH };
  });
  return layOut({ created, now, until, live, folds, ahead: whatIsAhead(root, now) });
}

/** `width` in percent of the plot. */
export type Fold = { start: number; end: number; width: number };

/** An axis from `created` to `until`. The folds get the widths they ask for, unless that is
 * too much of the plot. */
export function layOut({
  created,
  now,
  until,
  live,
  folds,
  ahead,
}: Pick<Axis, "created" | "now" | "until" | "live"> & { folds: Fold[]; ahead: number[] }): Axis {
  const wanted = folds.reduce((sum, f) => sum + f.width, 0) + ahead.length * AHEAD_WIDTH;
  const squeeze = Math.min(1, MOST_FOLDED / Math.max(1, wanted));
  const plainMs = until - created - folds.reduce((sum, f) => sum + f.end - f.start, 0);
  const plainWidth = 100 - wanted * squeeze;

  const stretches: Stretch[] = [];
  let [t, x] = [created, 0];
  const add = (kind: Stretch["kind"], end: number, width: number) => {
    if (end > t) stretches.push({ kind, start: t, end, from: x, to: x + width });
    [t, x] = [end, x + width];
  };
  const plain = (end: number) => add("plain", end, ((end - t) / plainMs) * plainWidth);
  for (const { start, end, width } of folds) {
    plain(start);
    add("folded", end, width * squeeze);
  }
  plain(until);
  for (const end of ahead) add("ahead", end, AHEAD_WIDTH * squeeze);

  const find = (value: number, end: "end" | "to") =>
    stretches.find((s) => value <= s[end]) ?? stretches[stretches.length - 1];
  const nowAt = stretches.findLast((s) => s.kind !== "ahead")?.to ?? 100;
  return {
    created,
    now,
    until,
    live,
    stretches,
    folded: folds.length > 0,
    x: (time) => {
      const s = find(time, "end");
      const share = (time - s.start) / (s.end - s.start);
      return s.from + Math.min(1, Math.max(0, share)) * (s.to - s.from);
    },
    t: (at) => {
      const s = find(at, "to");
      return s.start + ((at - s.from) / (s.to - s.from)) * (s.end - s.start);
    },
    real: (time) => ((time - created) / (until - created)) * nowAt,
  };
}

/** Stretches in which no run works, longest first folded while they make up most of the
 * axis. */
function foldable(runs: Run[], created: number, until: number): [number, number][] {
  const isBusy = ({ kind, start, end }: Piece) =>
    kind === "work" ||
    kind === "failed" ||
    (kind === "gap" && end !== null && end - start <= BREATHER_MS);
  const working = runs
    .flatMap((run) => run.pieces.filter(isBusy))
    .map((p): [number, number] => [p.start, Math.min(p.end ?? until, until)])
    .filter(([start, end]) => end - start >= NOTICEABLE_MS)
    .sort((a, b) => a[0] - b[0]);
  if (working.length === 0) return [];

  const quiet: [number, number][] = [];
  let reached = created;
  for (const [start, end] of working) {
    if (start > reached) quiet.push([reached, start]);
    reached = Math.max(reached, end);
  }
  if (until > reached) quiet.push([reached, until]);

  // Nothing recorded can also mean a long step, which is work and not to be hidden before
  // it dwarfs everything else.
  const open = runs.some((r) => r.pieces.at(-1)?.kind === "running");
  return worthFolding(quiet, until - created, (s) => (open && s[1] === until ? 0.85 : 0.06));
}

/** Of the quiet stretches of a time span, the ones to fold: the longest, until quiet is
 * no longer most of what is left, and each only if it is at least `enough` of that. */
export function worthFolding(
  quiet: [number, number][],
  span: number,
  enough: (s: [number, number]) => number = () => 0.06,
): [number, number][] {
  const length = ([a, b]: [number, number]) => b - a;
  let rest = span;
  let quietMs = quiet.reduce((sum, s) => sum + length(s), 0);
  const folded: [number, number][] = [];
  for (const s of [...quiet].sort((a, b) => length(b) - length(a))) {
    if (quietMs <= rest / 2 || length(s) < SECOND || length(s) < rest * enough(s)) continue;
    folded.push(s);
    rest -= length(s);
    quietMs -= length(s);
  }
  return folded.sort((a, b) => a[0] - b[0]);
}

/** Moments to come at which something happens to the run, soonest first. */
function whatIsAhead(root: Run, now: number): number[] {
  if (!root.live) return [];
  const { wait, deadline_at, delay_until } = root.record;
  const times = [wait?.until_ms, ...[deadline_at, delay_until].map((t) => (t ? Date.parse(t) : 0))];
  return [...new Set(times)].filter((t): t is number => !!t && t > now).sort((a, b) => a - b);
}

// --- ticks -----------------------------------------------------------------------

export type AxisTick = {
  x: number;
  label: string;
  kind: "offset" | "now" | "clock";
  align: "start" | "middle" | "end";
  /** A line through the lanes. */
  line: boolean;
};

// prettier-ignore
const STEPS = [
  1, 2, 5, 10, 20, 50, 100, 200, 500,
  ...[1, 2, 5, 10, 15, 30].map((s) => s * SECOND),
  ...[1, 2, 5, 10, 15, 30].map((m) => m * MINUTE),
  ...[1, 2, 3, 6, 12].map((h) => h * HOUR),
  ...[1, 2, 7, 14, 30, 90, 365].map((d) => d * DAY),
];
const APART_PX = 64;
const CHARACTER_PX = 6.7;

/** `0 s`, `2.5 s`, `1 min 30 s`. */
export function offsetLabel(ms: number): string {
  if (ms === 0) return "0 s";
  if (ms < SECOND) return `${Math.round(ms)} ms`;
  if (ms < MINUTE) return `${+(ms / SECOND).toFixed(1)} s`;
  if (ms < 90 * SECOND) {
    const seconds = Math.round((ms - MINUTE) / SECOND);
    return seconds === 0 ? "1 min" : `1 min ${seconds} s`;
  }
  return duration(ms);
}

/** Labels that fit side by side in `width` pixels, the ones that matter first. */
export function axisTicks(axis: Axis, width: number): AxisTick[] {
  const { created, now, until, stretches } = axis;
  const offset = (t: number, align: AxisTick["align"], line: boolean): AxisTick => ({
    x: axis.x(t),
    label: offsetLabel(t - created),
    kind: "offset",
    align,
    line,
  });
  const wanted: AxisTick[] = [offset(created, "start", true)];
  if (axis.live) {
    const x = axis.x(now);
    wanted.push({ x, label: "Now", kind: "now", align: x > 98 ? "end" : "middle", line: false });
  } else {
    wanted.push(offset(until, "end", true));
  }
  const ahead = stretches.filter((s) => s.kind === "ahead");
  for (const s of ahead) {
    const label = daysAgo(s.end, now) === 0 ? clock(s.end) : when(s.end, now);
    wanted.push({
      x: s.to,
      label,
      kind: "clock",
      align: s === ahead.at(-1) ? "end" : "middle",
      line: true,
    });
  }
  const plain = stretches.filter((s) => s.kind === "plain");
  for (const s of plain) if (s.start > created) wanted.push(offset(s.start, "start", false));
  for (const s of plain) {
    const perMs = ((s.to - s.from) / 100) * (width / (s.end - s.start));
    const step = STEPS.find((n) => n * perMs >= APART_PX) ?? Infinity;
    for (let t = Math.ceil((s.start - created) / step) * step; created + t < s.end; t += step) {
      if (t > 0 && created + t > s.start) wanted.push(offset(created + t, "middle", true));
    }
  }

  const placed: { tick: AxisTick; from: number; to: number }[] = [];
  for (const tick of wanted) {
    const size = tick.label.length * CHARACTER_PX;
    const at = (tick.x / 100) * width;
    const from = tick.align === "start" ? at : tick.align === "end" ? at - size : at - size / 2;
    if (placed.some((p) => from < p.to + 8 && from + size > p.from - 8)) continue;
    placed.push({ tick, from, to: from + size });
  }
  return placed.map((p) => p.tick);
}

// --- where the time went ---------------------------------------------------------

export type Part = { start: number; end: number; kind: "queued" | "busy" | "quiet"; label: string };

/** The run as a few parts of real time, each folded stretch with what it was spent on. */
export function parts(axis: Axis, path: Piece[], root: Run): Part[] {
  const out: Part[] = [];
  for (const s of axis.stretches) {
    if (s.kind === "ahead") continue;
    const took = duration(s.end - s.start);
    if (s.kind === "folded") {
      const label = `${spentOn(path, s, root)} for ${took}`;
      out.push({ start: s.start, end: s.end, kind: "quiet", label });
      continue;
    }
    let { start } = s;
    if (start === root.created && root.began !== null && root.began > start && root.began < s.end) {
      const label = `Queued for ${duration(root.began - start)}`;
      out.push({ start, end: root.began, kind: "queued", label });
      start = root.began;
    }
    out.push({ start, end: s.end, kind: "busy", label: duration(s.end - start) });
  }
  return out;
}

/** `Asleep`, `Waiting for a message`: what the run was doing for most of a stretch. */
function spentOn(path: Piece[], s: Stretch, root: Run): string {
  let [longest, most] = [null as Piece | null, 0];
  for (const p of path) {
    const shared = Math.min(p.end ?? s.end, s.end) - Math.max(p.start, s.start);
    if (shared > most) [longest, most] = [p, shared];
  }
  switch (longest?.kind) {
    case "queued":
      return longest.run === root ? "Queued" : `${longest.run.name} queued`;
    case "sleep":
      return "Asleep";
    case "message":
      return "Waiting for a message";
    case "child":
      return "Waiting for another run";
    case "running":
      return "Nothing has finished";
    default:
      return "Nothing recorded";
  }
}
