/** What to say about a run: its state in a word, and what it is up to. */
import type { Usual, Wait } from "./api";
import type { GlyphKind } from "./components/Glyph.svelte";
import { clock, duration, inWords, plural } from "./format";

export const FAILED = ["ERROR", "MAX_RECOVERY_ATTEMPTS_EXCEEDED"];
export const isFailed = (status: string | null) => status !== null && FAILED.includes(status);
/** Some worker has started it and it isn't done. */
export const isRunning = (status: string | null) => status === "PENDING" || status === "SUSPENDED";
export const isQueued = (status: string | null) => status === "ENQUEUED" || status === "DELAYED";
export const isUnfinished = (status: string | null) => isRunning(status) || isQueued(status);

const STATUS_WORDS: Record<string, string> = {
  PENDING: "Running",
  SUSPENDED: "Suspended",
  ENQUEUED: "Queued",
  DELAYED: "Starts later",
  SUCCESS: "Succeeded",
  ERROR: "Failed",
  CANCELLED: "Cancelled",
  MAX_RECOVERY_ATTEMPTS_EXCEEDED: "Gave up",
};

/** Statuses are DBOS's. One this build doesn't know is shown as it is. */
export function statusWord(status: string | null): string {
  if (status === null) return "Unknown";
  return STATUS_WORDS[status] ?? status;
}

export function statusGlyph(status: string | null): GlyphKind {
  if (isFailed(status)) return "fail";
  if (isRunning(status)) return "run";
  if (isQueued(status) || status === "CANCELLED") return "wait";
  return "ok";
}

/** Too few past runs say little about what is usual. */
const ENOUGH_RUNS = 5;

export function known(usual: Usual | undefined): Usual | null {
  return usual && usual.runs >= ENOUGH_RUNS ? usual : null;
}

/** Whether it has been going for longer than 95% of past runs took. */
export function isOverdue(startedMs: number, usual: Usual | undefined, now: number): boolean {
  const past = known(usual);
  return past !== null && now - startedMs > past.p95_ms;
}

/** Going for longer than it should, or started again and again. */
export function isTroubled(
  run: { status: string; started_ms: number | null; attempts: number },
  usual: Usual | undefined,
  now: number,
): boolean {
  if (!isRunning(run.status) || run.started_ms === null) return false;
  return run.attempts > 2 || isOverdue(run.started_ms, usual, now);
}

type Going = {
  started_ms: number | null;
  deadline_ms: number | null;
  attempts: number;
  active_children?: number;
  last_step: string | null;
  wait: Wait | null;
  unread: number;
};

/** When the wait it is in ends, one way or the other. */
export function waitEnds(run: Pick<Going, "wait" | "deadline_ms">): number | null {
  if (run.wait === null) return null;
  return Math.min(run.wait.until_ms, run.deadline_ms ?? Infinity);
}

const ORDINALS = ["", "First", "Second", "Third", "Fourth", "Fifth", "Sixth", "Seventh", "Eighth"];

export function whichStart(attempts: number): string {
  return attempts < ORDINALS.length ? `${ORDINALS[attempts]} start` : `Start number ${attempts}`;
}

/** `Waiting for a message until 15:13`. Without a full stop. */
export function doing(run: Going, usual: Usual | undefined, now: number): string {
  const until = waitEnds(run);
  if (run.wait && until !== null) {
    if (run.wait.kind === "sleep") return `Sleeping until ${clock(until)}`;
    if (run.unread > 0) {
      const what = run.unread === 1 ? "the message" : `${inWords(run.unread)} messages`;
      return `Waiting until ${clock(until)}, but hasn’t read ${what} it got`;
    }
    return `Waiting for a message until ${clock(until)}`;
  }
  if (run.active_children) return `Waiting for ${plural(run.active_children, "run")} it started`;
  const late = run.started_ms !== null && isOverdue(run.started_ms, usual, now);
  if (run.last_step) {
    return late ? `Nothing has finished since ${run.last_step}` : `Last finished ${run.last_step}`;
  }
  return "No step has finished yet";
}

/** The same with what is notable around it, as full sentences. */
export function doingInFull(run: Going, usual: Usual | undefined, now: number): string {
  const sentences = [`${doing(run, usual, now)}.`];
  if (run.attempts > 1) sentences.unshift(`${whichStart(run.attempts)}.`);
  const past = known(usual);
  if (past && !run.wait) sentences.push(`Usually ${duration(past.p50_ms)}.`);
  return sentences.join(" ");
}
