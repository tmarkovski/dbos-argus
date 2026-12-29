/**
 * What the page of one workflow says about its runs: the thing about them that stands out
 * most as the headline, four figures, and where the runs come from.
 */
import type { Overview, PageRun, RunStats, WorkflowPage } from "./api";
import type { Attention } from "./attention";
import { count, daysAgo, duration, InWords, inWords, plural, when, wholePercent } from "./format";
import { groupBy } from "./group-by";
import { queuesHref, workflowHref } from "./links";
import { IN_RANGE, trend, type Figure } from "./overview";
import { isFailed, isQueued, isRunning, isUnfinished } from "./runs";
import type { Words } from "./words";

export type Story = {
  title: string;
  text: Words;
  /** Where to look further, when the title is about something that is wrong right now. */
  action: Attention["action"] | null;
  /** What is wrong right now and isn't in the title. */
  also: Attention[];
};

type Point = { score: number; title: string; text: Words };

const SECOND = 1000;

/** A share of the runs that is worth a headline. */
const MANY = 0.1;
/** Runs on either side of a deploy, for a comparison to mean something. */
const ENOUGH_RUNS = 5;
/** A median moves around by itself more than a share does. */
const ENOUGH_TIMES = 10;

const inRange = (page: WorkflowPage) => page.runs.filter((r) => r.created_ms >= page.since_ms);

/** From the moment a worker started it. Null until it is over. */
export function ranFor(run: PageRun): number | null {
  if (run.completed_ms === null || isUnfinished(run.status)) return null;
  return Math.max(0, run.completed_ms - (run.started_ms ?? run.created_ms));
}

/** Between the two values nearest to it, like the server does it. */
export function quantile(values: number[], q: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const at = (sorted.length - 1) * q;
  const below = sorted[Math.floor(at)];
  return below + (sorted[Math.ceil(at)] - below) * (at - Math.floor(at));
}

/** A timeout the way somebody would have written it down: `90 s`, `15 min`. */
export function timeoutInWords(ms: number): string {
  const seconds = ms / SECOND;
  return seconds > 60 && seconds <= 120 ? `${+seconds.toFixed(1)} s` : duration(ms);
}

/** `trouble` is what needs attention about this workflow, worst first. */
export function story(page: WorkflowPage, trouble: Attention[], now: number): Story {
  const stuck = trouble.find((t) => t.score >= 90);
  const points = [waitedInVain(page), failing(page), calm(page)].filter((p) => p !== null);
  const best = points.sort((a, b) => b.score - a.score)[0];
  const deploy = sinceDeploy(page, now);
  return {
    title: stuck ? withoutName(stuck.title, page.name) : best.title,
    text: [...(stuck ? [stuck.explanation] : best.text), ...(deploy ? [" ", ...deploy] : [])],
    action: stuck?.action ?? null,
    also: trouble
      .filter((t) => t !== stuck)
      .map((t) => ({ ...t, title: withoutName(t.title, page.name) })),
  };
}

/** The page is about one workflow, so nothing on it has to say which. */
function withoutName(title: string, name: string): string {
  for (const [start, instead] of [[`A ${name} run `, "One run "], [`An ${name} run `, "One run "], [`${name} `, "One run "]]) {
    if (title.startsWith(start)) return instead + title.slice(start.length);
  }
  return title.replace(` ${name} runs `, " runs ");
}

// --- what stands out --------------------------------------------------------------

/** Runs whose wait for a message ended because its time was up. */
function waitedInVain(page: WorkflowPage): Point | null {
  const runs = inRange(page);
  const late = runs.filter((r) => r.timed_out_ms !== null);
  if (page.wait_limit_ms === null || late.length < 2) return null;
  const waits = page.steps.filter((s) => s.kind === "message");
  const events = waits.length > 0 && waits.every((s) => s.name === "DBOS.getEvent");
  const what = events ? "Nobody set the event they waited for" : "No message came";
  const failed = late.filter((r) => isFailed(r.status)).length;
  const counted = late.every((r) => r.status === "SUCCESS") ? " and still count as succeeded" : "";
  const share = late.length / runs.length;
  const all = page.stats.started > runs.length ? `the last ${count(runs.length)}` : count(runs.length);
  return {
    score: share >= MANY ? 50 + 30 * share : 10,
    title: `${count(late.length)} of ${all} runs waited the full ${timeoutInWords(page.wait_limit_ms)}`,
    text: [
      failed === 0
        ? `${what}, so they carried on without it${counted}.`
        : failed === late.length
          ? `${what}, and then they failed.`
          : `${what}. ${InWords(failed)} of them failed after that, and the others carried on without it.`,
    ],
  };
}

function failing(page: WorkflowPage): Point | null {
  const { started, succeeded, failed } = page.stats;
  const done = succeeded + failed;
  if (failed === 0) return null;
  const runs = `${done === started ? "" : "finished "}${done === 1 ? "run" : "runs"}`;
  const share = failed / done;
  return {
    score: share >= MANY ? 60 + 30 * share : 20,
    title:
      failed === done
        ? `${done === 1 ? "The only" : `All ${count(done)}`} ${runs} failed`
        : `${failed === 1 ? "One" : count(failed)} of ${count(done)} ${runs} failed`,
    text: whereTheyStopped(page),
  };
}

function whereTheyStopped({ failures, stats }: WorkflowPage): Words {
  const lost = failures.filter((f) => f.status === "MAX_RECOVERY_ATTEMPTS_EXCEEDED").length;
  if (lost > 0 && lost === failures.length) {
    return [
      `${lost === 1 ? "Its worker" : "Their workers"} stopped on every start before the run was done, ` +
        `until DBOS gave up on ${lost === 1 ? "it" : "them"}.`,
    ];
  }
  const places = [...groupBy(failures, (f) => f.stopped_at)]
    .map(([place, runs]) => ({ place, n: runs.length }))
    .sort((a, b) => b.n - a.n);
  const at = (place: string | null): Words =>
    place === null ? ["outside of any step"] : ["at ", { code: place }];
  const [first, second, ...others] = places;
  if (!first) return [];
  const n = failures.length;
  if (!second) {
    if (n === 1) return ["It stopped ", ...at(first.place), "."];
    const all = n < stats.failed ? `The last ${count(n)}` : n === 2 ? "Both" : "All of them";
    return [`${all} stopped `, ...at(first.place), "."];
  }
  const rest = others.reduce((sum, p) => sum + p.n, 0);
  return [
    n < stats.failed ? `Of the last ${count(n)}, ${inWords(first.n)}` : InWords(first.n),
    " stopped ",
    ...at(first.place),
    `${rest > 0 ? "," : " and"} ${inWords(second.n)} `,
    ...at(second.place),
    rest > 0 ? ` and ${inWords(rest)} elsewhere.` : ".",
  ];
}

function calm(page: WorkflowPage): Point {
  const { started, succeeded, failed, cancelled, active } = page.stats;
  const point = (title: string, text = ""): Point => ({ score: 0, title, text: [text] });
  if (started === 0) {
    const old = page.runs.length;
    return point(
      `Nothing started in ${IN_RANGE[page.range]}`,
      `${old === 1 ? "One run" : `${InWords(old)} runs`} from before ${old === 1 ? "is" : "are"} still going.`,
    );
  }
  if (succeeded + failed === 0) {
    if (active === 0) return point(`${started === 1 ? "The only run was" : `All ${count(started)} runs were`} cancelled`);
    return point(started === 1 ? "The only run isn’t finished yet" : `None of ${count(started)} runs is finished yet`);
  }
  const { duration_p50_ms: median, duration_p95_ms: p95 } = page.stats;
  const runs = `${succeeded === started ? "" : "finished "}${succeeded === 1 ? "run" : "runs"}`;
  const pace =
    median === null || p95 === null
      ? ""
      : succeeded < ENOUGH_RUNS
        ? `${succeeded === 1 ? "It" : "Half of them"} took ${duration(median)}${succeeded === 1 ? "" : " or less"}.`
        : `Half of them took ${duration(median)} or less, and only one in twenty more than ${duration(p95)}.`;
  return point(
    `${succeeded === 1 ? "The only" : `All ${count(succeeded)}`} ${runs} succeeded`,
    pace + (cancelled > 0 ? ` ${InWords(cancelled)} ${cancelled === 1 ? "was" : "were"} cancelled.` : ""),
  );
}

// --- since the last deploy ----------------------------------------------------------

/** What is different since the newest version that there are enough runs of. */
function sinceDeploy(page: WorkflowPage, now: number): Words | null {
  const runs = inRange(page);
  for (const { deployed_ms: at } of page.versions) {
    if (at === null || at <= page.since_ms) continue;
    const before = runs.filter((r) => r.created_ms < at);
    const after = runs.filter((r) => r.created_ms >= at);
    if (before.length < ENOUGH_RUNS || after.length < ENOUGH_RUNS) continue;
    const [first, second] = changes(before, after);
    if (!first) return null;
    const deploy = daysAgo(at, now) === 0 ? `the ${when(at, now)} deploy` : `the deploy of ${when(at, now)}`;
    return [`After ${deploy}, `, ...first, ...(second ? [", and ", ...second] : []), "."];
  }
  return null;
}

function changes(before: PageRun[], after: PageRun[]): Words[] {
  const found: Words[] = [];
  const failures = (runs: PageRun[]) => runs.filter((r) => isFailed(r.status)).length;
  const done = (runs: PageRun[]) => runs.filter((r) => !isUnfinished(r.status)).length;
  const rate = (runs: PageRun[]) => failures(runs) / Math.max(1, done(runs));
  if (failures(after) >= 3 && rate(after) >= MANY && rate(after) >= 2 * rate(before)) {
    const was = failures(before) === 0 ? "none before" : `up from ${wholePercent(failures(before), done(before))}`;
    found.push([`${wholePercent(failures(after), done(after))} of runs failed, ${was}`]);
  }

  // What is still queued is either about to start or stuck, and that is said elsewhere.
  const taken = after.filter((r) => !isQueued(r.status));
  const queued = (runs: PageRun[]) => quantile(runs.map((r) => r.queued_ms), 0.9);
  if (queued(taken) >= 5 * SECOND && queued(taken) >= 3 * queued(before)) {
    const longest = Math.max(...taken.map((r) => r.queued_ms));
    const behind = mostlyQueuedFor(taken);
    found.push([
      `some queued for up to ${duration(longest)}`,
      ...(behind === null ? [] : [", mostly for ", { code: behind, href: workflowHref(behind) }]),
    ]);
  }

  const took = (runs: PageRun[]) =>
    runs.filter((r) => r.status === "SUCCESS").map((r) => ranFor(r) ?? 0);
  const [since, until] = [took(after), took(before)];
  if (Math.min(since.length, until.length) >= ENOUGH_TIMES) {
    const [now, then] = [quantile(since, 0.5), quantile(until, 0.5)];
    const [low, high] = [Math.min(now, then), Math.max(now, then)];
    if (high >= 1.5 * low && high - low >= SECOND) {
      found.push([`the median duration went from ${duration(then)} to ${duration(now)}`]);
    }
  }
  return found;
}

/** The workflow whose runs most of the queueing was for. */
export function mostlyQueuedFor(runs: PageRun[]): string | null {
  const total = runs.reduce((sum, r) => sum + r.queued_ms, 0);
  const byName = new Map<string, number>();
  for (const { queued_for: name, queued_ms } of runs) {
    if (name !== null) byName.set(name, (byName.get(name) ?? 0) + queued_ms);
  }
  const most = [...byName].sort((a, b) => b[1] - a[1])[0];
  return most && most[1] * 2 > total ? most[0] : null;
}

// --- all workflows ---------------------------------------------------------------------

/** The server names this many at most, those with the most runs. */
const MOST_NAMES = 200;

export function indexStory({ names, current, range }: Overview): { title: string; text: Words } {
  if (names.length === 0) return { title: `Nothing ran in ${IN_RANGE[range]}`, text: [] };
  const all = names.length < MOST_NAMES;
  const failing = names.filter((n) => n.stats.failed > 0).sort((a, b) => b.stats.failed - a.stats.failed);
  const [worst] = failing;
  const total = `${plural(current.started, "run")} in all`;
  const workflows = names.length === 1 ? "One workflow" : `${count(names.length)} workflows`;
  // Of those that aren't named, one may have failed more.
  const where: Words =
    !worst || worst.name === null || names.length === 1 || !all
      ? []
      : [
          failing.length === 1 ? ", all of " : ", most of all ",
          { code: worst.name, href: workflowHref(worst.name, range) },
        ];
  return {
    title: `${workflows}${all ? "" : " or more"} ran in ${IN_RANGE[range]}`,
    text: [
      ...(current.failed === 0
        ? [`${total}, and none of them failed.`]
        : [`${total}, and ${count(current.failed)} of them failed`, ...where, "."]),
      ...(all ? [] : [` These are the ${count(names.length)} with the most runs.`]),
    ],
  };
}

// --- figures ------------------------------------------------------------------------

export function figures(page: WorkflowPage): Figure[] {
  const { stats, slices } = page;
  const { started, succeeded, failed, active } = stats;
  const done = succeeded + failed;
  const known = inRange(page);
  const running = known.filter((r) => isRunning(r.status)).length;
  // Whether a wait ran out is only read for the last few hundred runs.
  const all = known.length === started;
  const of = (value: (s: RunStats) => number | null) => trend(slices, value);
  return [
    {
      label: "Runs",
      value: count(started),
      note:
        active === 0 ? "All finished" : `${count(active)} ${running === active ? "still running" : "not finished yet"}`,
      trend: of((s) => s.started),
    },
    {
      label: "Failed",
      value: count(failed),
      note:
        done === 0
          ? "None has finished yet"
          : failed === 0
            ? `Out of ${count(done)} finished`
            : `${wholePercent(failed, done)} of finished runs`,
      trend: of((s) => s.failed),
    },
    {
      label: "Median duration",
      value: duration(stats.duration_p50_ms),
      note: stats.duration_p95_ms === null ? "None has succeeded" : `p95 is ${duration(stats.duration_p95_ms)}`,
      trend: of((s) => s.duration_p50_ms),
    },
    page.wait_limit_ms !== null && page.timed_out > 0
      ? {
          label: `Hit the ${timeoutInWords(page.wait_limit_ms)} limit`,
          value: count(page.timed_out),
          note: all ? "Waited, then carried on" : `Of the last ${count(known.length)} runs`,
          trend: all ? page.timed_out_trend : [],
        }
      : stats.wait_p95_ms !== null
        ? {
            label: "Queue wait, p95",
            value: duration(stats.wait_p95_ms),
            note: "Before a worker started it",
            trend: of((s) => s.wait_p95_ms),
          }
        : {
            label: "Started again",
            value: count(stats.restarted),
            note: stats.restarted === 0 ? "No worker stopped midway" : "After their worker stopped",
            trend: of((s) => s.restarted),
          },
  ];
}

// --- where runs come from ----------------------------------------------------------

/** `Started by the schedule nightly-report, on the queue reports.` */
export function cameFrom({ schedules, parents, queue_name: queue }: WorkflowPage): Words | null {
  const names = (items: string[], href: (name: string) => string): Words => {
    const shown = items.slice(0, 3);
    const rest = items.length - shown.length;
    return shown.flatMap((name, i): Words => {
      const last = i === shown.length - 1 && rest === 0;
      return [i === 0 ? "" : last ? " and " : ", ", { code: name, href: href(name) }];
    }).concat(rest > 0 ? [` and ${plural(rest, "other")}`] : []);
  };
  const by: Words[] = [];
  if (schedules.length > 0) {
    by.push([`the schedule${schedules.length > 1 ? "s" : ""} `, ...names(schedules, (s) => queuesHref({ schedule: s }))]);
  }
  if (parents.length > 0) by.push(names(parents, (p) => workflowHref(p)));
  const on: Words = queue === null ? [] : ["the queue ", { code: queue, href: queuesHref({ queue }) }];
  if (by.length === 0) return on.length === 0 ? null : ["Goes through ", ...on, "."];
  return [
    "Started by ",
    ...by.flatMap((words, i) => (i === 0 ? words : [" and by ", ...words])),
    ...(on.length === 0 ? [] : [", on ", ...on]),
    ".",
  ];
}

