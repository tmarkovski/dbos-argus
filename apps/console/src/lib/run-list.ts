/** What the list of runs says on each of its lines. */
import type { RunFold, RunRow, RunSection, UnreadMessage, Usual } from "./api";
import {
  clock,
  count,
  daysAgo,
  duration,
  elapsed,
  list,
  plural,
  shortVersion,
  when,
} from "./format";
import { waitInBrief, type QueueWait } from "./queues";
import { doing, isFailed, isQueued, isUnfinished } from "./runs";

/** One run, or several alike on one line. */
export type Entry = { key: string; run: RunRow; fold: null } | { key: string; run: null; fold: RunFold };

const single = (run: RunRow): Entry => ({ key: run.workflow_id, run, fold: null });
const folded = (fold: RunFold): Entry => ({ key: fold.key, run: null, fold });

/** What runs, longest first; then what is queued; then what starts later. */
export function unfinishedEntries(section: RunSection): Entry[] {
  const order = (e: Entry): [number, number] => {
    if (e.fold) {
      return e.fold.kind === "delayed"
        ? [2, e.fold.next_ms ?? e.fold.first_ms]
        : [1, e.fold.first_ms];
    }
    const { status, created_ms, started_ms, delay_until_ms } = e.run;
    if (status === "DELAYED") return [2, delay_until_ms ?? created_ms];
    return status === "ENQUEUED" ? [1, created_ms] : [0, started_ms ?? created_ms];
  };
  return [...section.runs.map(single), ...section.folds.map(folded)].sort((a, b) => {
    const [[p, x], [q, y]] = [order(a), order(b)];
    return p - q || x - y;
  });
}

/** What failed most often first. */
export const failedEntries = (section: RunSection): Entry[] => [
  ...section.folds.map(folded),
  ...section.runs.map(single),
];

/** Latest first. A schedule stands where its latest run would. */
export const finishedEntries = (section: RunSection): Entry[] =>
  [...section.runs.map(single), ...section.folds.map(folded)].sort(
    (a, b) => (b.fold?.last_ms ?? b.run?.created_ms ?? 0) - (a.fold?.last_ms ?? a.run?.created_ms ?? 0),
  );

export type Line = {
  took: string;
  started: string;
  version: string;
  /** What it is doing, what it returned, or how it failed. */
  note: string;
  /** Whether that needs somebody. */
  strong: boolean;
};

export function runLine(
  run: RunRow,
  { usual, wait, now }: { usual?: Usual; wait?: QueueWait | null; now: number },
): Line {
  const start = run.started_ms ?? run.created_ms;
  const base = {
    started: when(isQueued(run.status) ? run.created_ms : start, now),
    version: run.version === null ? "—" : shortVersion(run.version),
    strong: false,
  };
  const partition = run.partition === null ? "" : ` for ${run.partition}`;
  if (run.status === "DELAYED") {
    const at = run.delay_until_ms === null ? "later" : `at ${when(run.delay_until_ms, now)}`;
    return { ...base, took: "Not started", note: `Starts ${at}` };
  }
  if (run.status === "ENQUEUED") {
    const stuck = wait?.stuck ?? false;
    return {
      ...base,
      took: elapsed(now - run.created_ms),
      note: stuck && wait ? waitInBrief(wait.lanes[0], now) : `Queued on ${run.queue_name ?? "no queue"}${partition}`,
      strong: stuck,
    };
  }
  if (isUnfinished(run.status)) {
    // A pill beside the name counts unread messages already.
    return { ...base, took: elapsed(now - start), note: doing({ ...run, unread: 0 }, usual, now) };
  }
  return {
    ...base,
    took: run.completed_ms === null ? "—" : duration(run.completed_ms - start),
    note: isFailed(run.status)
      ? howItFailed(run)
      : run.status === "CANCELLED"
        ? "Cancelled"
        : (run.outcome ?? ""),
  };
}

export function howItFailed(run: Pick<RunRow, "status" | "outcome" | "error_type" | "attempts">): string {
  if (run.status === "MAX_RECOVERY_ATTEMPTS_EXCEEDED") {
    return `Gave up after ${plural(run.attempts, "start")}, all cut short`;
  }
  return run.outcome || run.error_type || "No error message";
}

export function foldLine(
  fold: RunFold,
  { wait, deploys, now }: { wait: QueueWait | null; deploys: [string, number][]; now: number },
): Line & { sub: string } {
  const version =
    fold.versions.length === 1
      ? shortVersion(fold.versions[0] ?? "—")
      : fold.versions.length === 2
        ? "both"
        : `${fold.versions.length} versions`;
  const queue = fold.queue_name ?? "no queue";
  switch (fold.kind) {
    case "queued":
      return {
        sub: `Queued on ${queue}${shares(fold)}`,
        took: elapsed(now - fold.first_ms),
        started: `since ${when(fold.first_ms, now)}`,
        version,
        note: wait ? waitInBrief(wait.lanes[0], now) : "Waiting for a worker",
        strong: wait?.stuck ?? false,
      };
    case "delayed":
      return {
        sub: `Delayed on ${queue}${shares(fold)}`,
        took: "Not started",
        started: `since ${when(fold.first_ms, now)}`,
        version,
        note: fold.next_ms === null ? "" : `Next starts at ${when(fold.next_ms, now)}`,
        strong: false,
      };
    case "failed":
      return {
        sub: whereAndWhen(fold, deploys, now),
        took: duration(fold.duration_p50_ms),
        started: `last ${when(fold.last_ms, now)}`,
        version,
        note: howItFailed(fold.runs[0] ?? { ...fold, status: "ERROR", attempts: 1 }),
        strong: false,
      };
    case "scheduled":
      return {
        sub: `Schedule ${fold.schedule_name}`,
        took: duration(fold.duration_p50_ms),
        started: `last ${when(fold.last_ms, now)}`,
        version,
        note: fold.failed === 0 ? "None failed" : `${count(fold.failed)} more failed`,
        strong: false,
      };
  }
}

/** `, 9 for acme and 2 for hooli` */
function shares(fold: RunFold): string {
  const keyed = fold.partitions.filter((p) => p.key !== null);
  if (keyed.length === 0) return "";
  if (keyed.length === 1) return ` for ${keyed[0].key}`;
  if (keyed.length > 3) return `, for ${keyed.length} partitions`;
  return `, ${list(keyed.map((p) => `${count(p.count)} for ${p.key}`))}`;
}

/** What the failures of one kind have in common: a partition, or a deploy. */
function whereAndWhen(fold: RunFold, deploys: [string, number][], now: number): string {
  const [only, ...others] = fold.partitions;
  if (only && others.length === 0 && only.key !== null) {
    return `${fold.count === 2 ? "Both" : "All"} for ${only.key}`;
  }
  const deploy = deploys.at(-1);
  if (deploy && fold.times.length === fold.count) {
    const after = fold.times.filter((t) => t >= deploy[1]).length;
    const since = `since the deploy at ${when(deploy[1], now)}`;
    if (after === 0) return `None ${since}`;
    if (after === fold.count) return `${fold.count === 2 ? "Both" : "All"} ${since}`;
    return `${count(after)} of ${count(fold.count)} ${since}`;
  }
  const sameDay = daysAgo(fold.first_ms, fold.last_ms) === 0;
  return `From ${when(fold.first_ms, now)} to ${sameDay ? clock(fold.last_ms) : when(fold.last_ms, now)}`;
}

/** Why nobody read a message, as far as that can be told. */
export function whyUnread({ created_ms, run }: UnreadMessage, now: number): string {
  if (run.completed_ms !== null) {
    if (created_ms <= run.completed_ms) return "The run ended without reading it";
    const how = isFailed(run.status) ? "failed" : run.status === "CANCELLED" ? "been cancelled" : "finished";
    return `The run had already ${how}, at ${when(run.completed_ms, now)}`;
  }
  if (isQueued(run.status)) return "The run hasn’t started yet";
  if (run.wait?.kind === "message") return "The run is waiting, but hasn’t read it";
  return "The run hasn’t got to it yet";
}

/** Whether a word somebody searched for is in a message or the run it went to. */
export function unreadMatches({ topic, text, run }: UnreadMessage, word: string): boolean {
  const needle = word.trim().toLowerCase();
  return [topic, text, run.name, run.label, run.workflow_id, run.user, run.queue_name]
    .some((v) => v?.toLowerCase().includes(needle));
}
