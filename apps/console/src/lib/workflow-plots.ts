/**
 * Geometry of the plots on the page of one workflow: a column for every run, what a
 * typical run does, and how long the runs of each version took.
 *
 * `x` is in percent of the plot's width and `y` in pixels, unless it says otherwise.
 */
import type { PageRun, Range, TypicalStep, WorkflowPage } from "./api";
import { timeTicks } from "./field";
import { DAY, duration, HOUR, shortVersion, when } from "./format";
import { layOut, offsetLabel, worthFolding, type Axis } from "./folded-axis";
import { groupBy } from "./group-by";
import { workflowHref } from "./links";
import { isFailed, isRunning, isUnfinished } from "./runs";
import { quantile, ranFor, timeoutInWords } from "./workflow-story";

const SECOND = 1000;
const MINUTE = 60 * SECOND;

// --- scales ------------------------------------------------------------------------

/** How far a scale goes: to the longest, unless a few are so far out that everything else
 * would be next to nothing. */
function reach(values: number[]): number {
  const longest = Math.max(0, ...values);
  const usual = 2.2 * quantile(values, 0.95);
  return longest > 4 * usual ? usual : longest;
}

// prettier-ignore
const STEPS = [
  1, 2, 5, 10, 20, 50, 100, 200, 500,
  ...[1, 2, 5, 10, 15, 30].map((s) => s * SECOND),
  ...[1, 2, 5, 10, 15, 30].map((m) => m * MINUTE),
  ...[1, 2, 3, 6, 12].map((h) => h * HOUR),
  ...[1, 2, 5, 10, 30, 100].map((d) => d * DAY),
];

/** One unit for a whole axis: `30 s, 60 s, 90 s` rather than `30 s, 1 min, 1 min 30 s`. */
function label(ms: number, step: number): string {
  if (ms === 0) return "0 s";
  if (step < SECOND) return ms < SECOND && step < 100 ? `${ms} ms` : `${+(ms / SECOND).toFixed(2)} s`;
  if (step < MINUTE) return `${ms / SECOND} s`;
  if (step < HOUR) return `${ms / MINUTE} min`;
  return step < DAY ? `${ms / HOUR} h` : ms === DAY ? "1 day" : `${ms / DAY} days`;
}

/** Round values from the first step up to `most`, at least `apart` pixels from each other. */
function rounds(most: number, perMs: number, apart: number): { ms: number; label: string }[] {
  const step = STEPS.find((s) => s * perMs >= apart);
  if (step === undefined) return [];
  return Array.from({ length: Math.floor(most / step) }, (_, i) => (i + 1) * step).map((ms) => ({
    ms,
    label: label(ms, step),
  }));
}

// --- every run, one column each --------------------------------------------------------

/** Two sides: what a run waited goes up from the line and what it did before goes down.
 * Where runs hardly wait, everything goes up. */
export type Columns = {
  runs: PageRun[];
  height: number;
  /** Where the line is. */
  base: number;
  twoSided: boolean;
  /** SVG paths over the plot, in pixels both ways. */
  paths: Record<"wait" | "work" | "queued" | "failed" | "running" | "cuts", string>;
  grid: { y: number; label: string }[];
  /** The timeout runs waited for, if it is on the scale. */
  limit: { y: number; label: string } | null;
  /** The longest of those that go on beyond the plot. */
  longestCut: number | null;
  /** Where nothing reaches the bottom edge for as long as a few words are, in pixels. */
  free: number | null;
};

const TALL = 340;
const SHORT = 240;
/** Above the longest column, for the caps of those still going. */
const HEAD = 8;
/** Below the line when nothing goes down, for the marks of those that failed. */
const FOOT = 12;
/** Below the line when something does, however little. */
const LEAST_BELOW = 50;
/** The words at the bottom edge, as wide and as high as they get. */
const WORDS = { width: 190, height: 26 };
/** Thinner columns than this, gap included, run together. */
const THINNEST = 2;
const WIDEST = 28;
const GRID_APART = 38;
/** Around the column under the pointer, however far apart they are. */
const WIDEST_BAND = 56;

/** What belongs to each of `n` columns under the pointer: its share of the width, up to a
 * limit, so that a few columns don't light up half the plot. */
export function bandOf(i: number, n: number, width: number): { left: number; width: number } {
  const cell = width / n;
  const band = Math.min(cell, WIDEST_BAND);
  return { left: i * cell + (cell - band) / 2, width: band };
}

/** The column whose band `x` is in. */
export function columnAt(x: number, n: number, width: number): number | null {
  const i = Math.max(0, Math.min(n - 1, Math.floor((x / width) * n)));
  const band = bandOf(i, n, width);
  // Bands that touch leave no gap between them, whatever the rounding.
  const off = Math.abs(x - band.left - band.width / 2);
  return n > 0 && off <= band.width / 2 + 0.01 ? i : null;
}

const busy = (r: PageRun) => r.work_ms + r.queued_ms;

export function columns(page: WorkflowPage, width: number): Columns {
  const runs = page.runs.slice(-Math.max(1, Math.floor(width / THINNEST)));
  // The time of one that isn't over says how long ago it started more than anything else.
  const over = runs.filter((r) => !isUnfinished(r.status));
  const usual = over.length >= 5 ? over : runs;
  const longestWait = Math.max(0, ...runs.map((r) => r.wait_ms));
  const down = Math.max(1, reach(usual.map(busy)));
  const twoSided = longestWait >= down / 50;
  const up = twoSided ? Math.max(reach(usual.map((r) => r.wait_ms)), Math.min(longestWait, down / 2)) : 0;

  const height = twoSided ? TALL : SHORT;
  const room = height - HEAD - (twoSided ? 0 : FOOT);
  const perMs = Math.min(room / (up + down), twoSided ? (room - LEAST_BELOW) / up : Infinity);
  const base = twoSided ? HEAD + up * perMs : height - FOOT;

  const cell = width / runs.length;
  const wide = Math.min(WIDEST, cell * 0.78);
  const paths = { wait: "", work: "", queued: "", failed: "", running: "", cuts: "" };
  let longestCut: number | null = null;
  // Where the words could begin, going by the columns so far.
  let free = 0;
  let isFree = false;
  runs.forEach((run, i) => {
    const left = (i * cell + (cell - wide) / 2).toFixed(1);
    const bar = (from: number, to: number) =>
      `M${left} ${from.toFixed(1)}h${wide.toFixed(1)}V${to.toFixed(1)}h${(-wide).toFixed(1)}z`;
    /** From `from` to `to` pixels off the line. */
    const upward = (from: number, to: number) => bar(base - from, base - Math.min(to, base));
    const downward = (from: number, to: number) => bar(base + from, base + Math.min(to, height - base));
    const cut = (length: number, room: number, y: (off: number) => number) => {
      if (length <= room) return;
      longestCut = Math.max(longestCut ?? 0, run.wait_ms + busy(run));
      for (const off of [10, 15]) paths.cuts += bar(y(room - off), y(room - off) + 2);
    };

    const put = twoSided ? downward : upward;
    const space = twoSided ? height - base : base;
    // Every run shows, however short.
    const worked = run.work_ms > 0 || run.queued_ms === 0 ? Math.max(1, run.work_ms * perMs) : 0;
    const all = worked + run.queued_ms * perMs;
    if (worked > 0) paths.work += put(0, worked);
    if (all - worked >= 0.5 && worked < space) paths.queued += put(worked + (worked > 0 ? 1 : 0), Math.max(worked + 1.5, all));
    cut(all, space, twoSided ? (off) => base + off : (off) => base - off);
    isFree ||= i * cell - free >= WORDS.width;
    if (!isFree && twoSided && all > space - WORDS.height) free = (i + 1) * cell + 4;

    const waited = twoSided ? run.wait_ms * perMs : 0;
    if (waited >= 0.5) paths.wait += upward(0, waited);
    cut(waited, base, (off) => base - off);

    if (isFailed(run.status)) paths.failed += twoSided ? upward(1, 7) : downward(3, 9);
    if (isRunning(run.status)) {
      const top = Math.min(base - 5, twoSided ? waited : all);
      paths.running += upward(top, top + 5);
    }
  });

  const limitY = page.wait_limit_ms === null || !twoSided ? -1 : base - page.wait_limit_ms * perMs;
  const limit =
    page.wait_limit_ms !== null && limitY >= 0
      ? { y: limitY, label: timeoutInWords(page.wait_limit_ms) }
      : null;
  const upTo = rounds((base - 6) / perMs, perMs, GRID_APART).map((r) => ({ y: base - r.ms * perMs, label: r.label }));
  const downTo = twoSided
    ? rounds((height - base - 4) / perMs, perMs, GRID_APART).map((r) => ({ y: base + r.ms * perMs, label: r.label }))
    : [];
  return {
    runs,
    height,
    base,
    twoSided,
    paths,
    grid: [...upTo, ...downTo].filter((g) => limit === null || Math.abs(g.y - limit.y) >= 14),
    limit,
    longestCut,
    free: free + WORDS.width <= width ? free : null,
  };
}

/** For 12 px text, and what keeps two labels apart. */
const PER_CHARACTER = 6.6;
const LABELS_APART = 22;

/** When each run was created, to go under its column. null when there isn't room for that. */
export function columnTimes({ runs }: Columns, { until_ms }: WorkflowPage, width: number): string[] | null {
  if (runs.length === 0 || runs.length * LABELS_APART > width) return null;
  const labels = runs.map((r) => when(r.created_ms, until_ms));
  const longest = Math.max(...labels.map((l) => l.length)) * PER_CHARACTER;
  return longest + LABELS_APART <= width / runs.length ? labels : null;
}

/** Round times, each at the first run that started after it. Columns are evenly spaced,
 * so the times aren't. */
export function columnTicks(
  { runs }: Columns,
  { since_ms, until_ms }: WorkflowPage,
  width: number,
): { at: number; label: string; x: number }[] {
  // An unfinished one from before the range doesn't stretch it.
  const since = Math.max(since_ms, runs[0]?.created_ms ?? since_ms);
  const span = until_ms - since;
  const like: Range = span <= 3 * HOUR ? "1h" : span <= 2 * DAY ? "24h" : span <= 12 * DAY ? "7d" : "30d";
  const now = width - 38;
  let free = 0;
  const ticks = timeTicks(like, since, until_ms).flatMap(({ at, label: text }) => {
    const i = runs.findIndex((r) => r.created_ms >= at);
    const from = (i / runs.length) * width;
    const to = from + text.length * PER_CHARACTER;
    if (i < 0 || from < free || to > now) return [];
    free = to + LABELS_APART;
    return [{ at, label: text, x: (100 * i) / runs.length }];
  });
  if (ticks.length > 0 || runs.length === 0) return ticks;
  // The first run's own, under its column.
  const [{ created_ms }] = runs;
  const label = when(created_ms, until_ms);
  const left = Math.max(0, (width / runs.length - label.length * PER_CHARACTER) / 2);
  return [{ at: created_ms, label, x: (100 * left) / width }];
}

export type Deploy = {
  version: string;
  at: number;
  x: number;
  /** Which side of its line the label has room on, if any. */
  side: "left" | "right" | null;
  /** Labelled with the time too. */
  newest: boolean;
};

/** Deploys of the range, newest first, each before the first run that started after it. */
export function deployLines({ runs }: Columns, page: WorkflowPage, width: number): Deploy[] {
  let taken = width;
  return page.versions
    .filter((v) => v.deployed_ms !== null && v.deployed_ms > page.since_ms)
    .sort((a, b) => (b.deployed_ms ?? 0) - (a.deployed_ms ?? 0))
    .flatMap(({ version, deployed_ms }, n) => {
      const at = deployed_ms ?? 0;
      const i = runs.findIndex((r) => r.created_ms >= at);
      const px = (i / runs.length) * width;
      if (i <= 0 || (n > 0 && taken - px < 10)) return [];
      const newest = n === 0;
      const room = shortVersion(version).length * 7.3 + (newest ? 98 : 0) + 16;
      const side = px + room <= taken ? "right" : newest && px - room >= 0 ? "left" : null;
      taken = side === "left" ? px - room : px;
      return [{ version, at, x: (100 * i) / runs.length, side, newest }];
    });
}

/** What the runs were waiting for, going by what a typical one waits for. */
export function waitWord(steps: TypicalStep[]): string {
  const waits = new Set(steps.filter(isWait).map((s) => (s.kind === "sleep" ? "sleep" : s.name)));
  if (waits.size !== 1) return "Waiting";
  if (waits.has("sleep")) return "Asleep";
  return waits.has("DBOS.getEvent") ? "Waiting for an event" : "Waiting for a message";
}

/** What there is below the line. */
export function belowTheLine(steps: TypicalStep[]): string {
  const first = steps.findIndex(isWait);
  const last = first >= 0 && steps.slice(first).every(isWait);
  if (last) return "Everything before the wait";
  return waitWord(steps) === "Asleep" ? "Everything but sleep" : "Everything but the waiting";
}

/** `12 s queued, 4.0 s working, 90 s waiting`, without what hardly took any time. */
export function spentOn(run: PageRun): string | null {
  const total = run.wait_ms + busy(run);
  const parts = [
    { ms: run.queued_ms, on: "queued" },
    { ms: run.work_ms, on: "working" },
    { ms: run.wait_ms, on: "waiting" },
  ].filter((p) => p.ms >= Math.min(400, total / 20) && p.ms > 0);
  if (parts.length === 1 && parts[0].on === "working") return null;
  return parts.map((p) => `${duration(p.ms)} ${p.on}`).join(", ");
}

// --- a typical run ----------------------------------------------------------------------

export type TypicalRow = {
  step: TypicalStep;
  name: string;
  /** Whether the name is out of the user's code. */
  code: boolean;
  href: string | null;
  /** Which one of the steps with this name, if there are several. */
  nth: number | null;
  wait: boolean;
  from: number;
  to: number;
  /** Where the p95 ends. */
  tail: number;
};

const FOLD_WIDTH = 16;
/** A p95 this many times further out than everything else runs off the axis. */
const FARTHEST_TAIL = 2.5;

const isWait = (s: TypicalStep) => s.kind === "message" || s.kind === "sleep";

export function typicalRun(steps: TypicalStep[], range: Range): { axis: Axis; rows: TypicalRow[] } | null {
  if (steps.length === 0) return null;
  const longest = Math.max(1, ...steps.map((s) => s.start_p50_ms + s.p50_ms));
  const working = steps.filter((s) => !isWait(s));
  const tails = Math.max(0, ...working.map((s) => s.start_p50_ms + s.p95_ms));
  const until = Math.max(longest, Math.min(tails, FARTHEST_TAIL * longest));

  const quiet: [number, number][] = [];
  let reached = 0;
  for (const s of working.toSorted((a, b) => a.start_p50_ms - b.start_p50_ms)) {
    if (s.start_p50_ms > reached) quiet.push([reached, s.start_p50_ms]);
    reached = Math.max(reached, s.start_p50_ms + s.p95_ms);
  }
  if (working.length > 0 && until > reached) quiet.push([reached, until]);
  const folds = worthFolding(quiet, until).map(([start, end]) => ({ start, end, width: FOLD_WIDTH }));
  const axis = layOut({ created: 0, now: until, until, live: false, folds, ahead: [] });

  const seen = new Map<string, number>();
  const rows = steps.map((step): TypicalRow => {
    const nth = (seen.get(step.name) ?? 0) + 1;
    seen.set(step.name, nth);
    const from = axis.x(step.start_p50_ms);
    const to = axis.x(step.start_p50_ms + step.p50_ms);
    const tail = axis.x(step.start_p50_ms + step.p95_ms);
    return { step, ...nameOf(step, range), nth, wait: isWait(step), from, to, tail };
  });
  return { axis, rows: rows.map((r) => ({ ...r, nth: seen.get(r.step.name) === 1 ? null : r.nth })) };
}

function nameOf(step: TypicalStep, range: Range): Pick<TypicalRow, "name" | "code" | "href"> {
  const plain = (name: string) => ({ name, code: false, href: null });
  if (step.kind === "sleep") return plain("Asleep");
  if (step.kind === "message") return plain(step.name === "DBOS.getEvent" ? "Waiting for an event" : "Waiting for a message");
  if (step.kind === "step") return { name: step.name, code: true, href: null };
  if (step.name.startsWith("DBOS.")) return plain("Another run");
  return { name: step.name, code: true, href: workflowHref(step.name, range) };
}

// --- how long the runs of each version took -----------------------------------------------

export const STRIP_HEIGHT = 48;

export type StripDot = { run: PageRun; took: number; failed: boolean; x: number; y: number };
export type Strip = {
  version: string | null;
  deployed: number | null;
  /** Of those that succeeded. */
  median: number | null;
  medianX: number;
  failed: number;
  dots: StripDot[];
};
export type Strips = {
  strips: Strip[];
  ticks: { x: number; label: string }[];
  /** How many took longer than the axis is long. They sit at its end. */
  beyond: number;
};

const ROUND_TIMES = [
  ...[10, 100, SECOND, 10 * SECOND, MINUTE, 10 * MINUTE],
  ...[HOUR, 10 * HOUR, 4 * DAY, 40 * DAY],
];

/** One axis for all versions: a plain one, or a log one where that would leave most runs
 * in its first few pixels. */
export function strips(page: WorkflowPage, width: number, most: number): Strips {
  const done = page.runs.flatMap((run) => {
    const took = ranFor(run);
    return took === null || (run.status !== "SUCCESS" && !isFailed(run.status)) ? [] : [{ run, took }];
  });
  const times = done.map((d) => d.took);
  const far = reach(times);
  const log = far > 20 * Math.max(1, quantile(times, 0.5));
  const end = Math.max(1, log ? Math.max(...times) * 1.2 : far * 1.04);
  const start = log ? Math.max(1, Math.min(...times) * 0.8) : 0;
  const x = (ms: number) => {
    const share = log ? Math.log(Math.max(ms, start) / start) / Math.log(end / start) : ms / end;
    return 100 * Math.min(1, share);
  };

  const byVersion = groupBy(done, (d) => d.run.version);
  const known = page.versions.filter((v) => byVersion.has(v.version)).slice(0, most);
  const shown = known.length > 0 ? known : byVersion.size > 0 ? [null] : [];
  const drawn = shown.map((v): Strip => {
    const own = v === null ? done : (byVersion.get(v.version) ?? []);
    const good = own.filter((d) => !isFailed(d.run.status)).map((d) => d.took);
    const median = good.length > 0 ? quantile(good, 0.5) : null;
    return {
      version: v?.version ?? null,
      deployed: v?.deployed_ms ?? null,
      median,
      medianX: x(median ?? 0),
      failed: own.length - good.length,
      dots: own.map(({ run, took }) => ({
        run,
        took,
        failed: isFailed(run.status),
        x: x(took),
        y: 8 + scatter(run.workflow_id) * (STRIP_HEIGHT - 16),
      })),
    };
  });
  const ticks = log
    ? ROUND_TIMES.filter((ms) => ms > start && ms < end).map((ms) => ({ x: x(ms), label: offsetLabel(ms) }))
    : [{ ms: 0, label: "0 s" }, ...rounds(end, width / end, 64)].map((r) => ({ x: x(r.ms), label: r.label }));
  return { strips: drawn, ticks, beyond: done.filter((d) => d.took > end).length };
}

/** From 0 to 1, and always the same for one ID. */
function scatter(id: string): number {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  // The low bits of this hash hardly differ between IDs that differ in one place.
  hash = Math.imul(hash ^ (hash >>> 15), 2246822507);
  return ((hash ^ (hash >>> 13)) >>> 0) / 4294967296;
}

/** The dot under the pointer, if any. All of it in pixels. */
export function dotAt(dots: StripDot[], width: number, at: { x: number; y: number }): StripDot | null {
  let [best, distance] = [null as StripDot | null, 14 * 14];
  for (const dot of dots) {
    const d = ((dot.x / 100) * width - at.x) ** 2 + (dot.y - at.y) ** 2 - (dot.failed ? 20 : 0);
    if (d < distance) [best, distance] = [dot, d];
  }
  return best;
}
