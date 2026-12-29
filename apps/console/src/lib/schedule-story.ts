/** What the queues and schedules screen says about each schedule. */
import type { Activity, ScheduleActivity } from "./api";
import type { GlyphKind } from "./components/Glyph.svelte";
import { atWhen, count, duration, InWords } from "./format";
import { runHref } from "./links";
import { IN_RANGE } from "./overview";
import type { Note } from "./queue-story";
import { isFailed } from "./runs";
import { cadenceAndNext, othersRan, timesMissed, timesRan } from "./schedules";

const MINUTE = 60_000;

export type ScheduleLine = {
  name: string;
  schedule: ScheduleActivity;
  glyph: GlyphKind;
  /** `Every 10 min, next at 14:40`. */
  when: string;
  /** What to write beside the last time that nothing ran. */
  remark: string;
};

/** Without the runs that are still going. */
const lastRun = (s: ScheduleActivity) =>
  s.recent.findLast((r) => r.status !== null && r.status !== "PENDING" && r.status !== "ENQUEUED");
const lastFailed = (s: ScheduleActivity) => isFailed(lastRun(s)?.status ?? null);

/** Those that need a look first, and paused ones last. */
export function scheduleLines(activity: Activity, now: number): ScheduleLine[] {
  const rank = (s: ScheduleActivity) =>
    !s.active ? 3 : s.missed.length > 0 ? 0 : lastFailed(s) ? 1 : 2;
  return activity.schedules
    .toSorted((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
    .map((s) => ({
      name: s.name,
      schedule: s,
      glyph: (["warn", "fail", "ok", "wait"] as const)[rank(s)],
      when: cadenceAndNext(s, now),
      remark: s.missed.length > 0 ? nothingRan(s, now) : "",
    }));
}

function nothingRan(s: ScheduleActivity, now: number): string {
  const n = timesMissed(s);
  return n === 1 ? `Nothing ran ${atWhen(s.missed[0][0], now)}` : `Nothing ran ${count(n)} times`;
}

/** Its state in a few words, for the head of the pane. */
export function scheduleWord(s: ScheduleActivity, activity: Activity, now: number): string {
  if (!s.active) return "Paused";
  if (s.missed.length > 0) return nothingRan(s, now);
  if (lastFailed(s)) return "Its last run failed";
  if (timesRan(s) > 0) return "Ran every time";
  return s.recent.length > 0 ? `Not due in ${IN_RANGE[activity.range]}` : "Hasn’t run yet";
}

export function scheduleNote(s: ScheduleActivity, activity: Activity, now: number): Note | null {
  if (!s.active) {
    return {
      tone: "plain",
      title: s.missed.length > 0 ? nothingRan(s, now) : "It’s paused",
      text: ["It stays paused until somebody resumes it."],
      fix: { text: "To start it again, resume it.", code: `DBOS.resume_schedule("${s.name}")` },
    };
  }
  if (s.missed.length > 0) return missedNote(s, activity, now);
  const last = lastRun(s);
  if (last?.workflow_id && isFailed(last.status)) {
    return {
      tone: "fail",
      title: "Its last run failed",
      text: [
        { code: s.workflow_name, href: runHref(last.workflow_id) },
        ` was due ${atWhen(last.due_ms, now)}` +
          (last.duration_ms === null ? " and failed." : ` and failed after ${duration(last.duration_ms)}.`),
      ],
    };
  }
  return null;
}

function missedNote(s: ScheduleActivity, activity: Activity, now: number): Note {
  const n = timesMissed(s);
  const first = s.missed[0][0];
  const last = s.missed.at(-1)?.[1] ?? first;
  const active = activity.schedules.filter((o) => o.active);
  const why = s.missed.some((m) => othersRan(s, active, m))
    ? "Other schedules ran around then, so the workers were up. It was probably paused or edited, and DBOS keeps " +
      "no record of either."
    : active.some((o) => o !== s && o.missed.length > 0)
      ? "Other schedules didn’t run then either, which is what it looks like when the application was down."
      : "DBOS keeps no record of why. The application may have been down, or the schedule paused.";
  const span = n === 1 ? "" : `The first was due ${atWhen(first, now)} and the last ${atWhen(last, now)}. `;
  const started = s.by_hand.find((t) => t > last);
  const since = started === undefined ? "" : ` It was started by hand ${atWhen(started, now)}.`;
  return {
    tone: "warn",
    title: n === 1 ? `It should have run ${atWhen(first, now)}` : nothingRan(s, now),
    text: [`${span}${why}${since}`],
    fix: {
      text: `To run it after all, backfill ${n === 1 ? "that time" : "those times"}.`,
      code: backfill(s.name, first, last),
    },
  };
}

/** Both ends are exclusive, and times that did run are skipped. */
function backfill(name: string, first: number, last: number): string {
  return [
    "at = datetime.fromisoformat",
    "DBOS.backfill_schedule(",
    `    "${name}",`,
    `    at("${isoLocal(first - MINUTE)}"),`,
    `    at("${isoLocal(last + MINUTE)}"),`,
    ")",
  ].join("\n");
}

/** `2026-12-28T01:59-05:00`: the time on this computer, with its offset from UTC. */
export function isoLocal(ms: number): string {
  const offset = -new Date(ms).getTimezoneOffset();
  const local = new Date(ms + offset * MINUTE).toISOString().slice(0, 16);
  const two = (n: number) => String(n).padStart(2, "0");
  const [hours, minutes] = [Math.floor(Math.abs(offset) / 60), Math.abs(offset) % 60];
  return `${local}${offset < 0 ? "-" : "+"}${two(hours)}:${two(minutes)}`;
}

/** Below its last runs: how long they take, and how many failed. */
export function history(s: ScheduleActivity, now: number): string {
  const took = s.usual_ms === null ? "Height is how long it took." : `Height is how long it took, usually ${duration(s.usual_ms)}.`;
  if (s.history_runs === 0) return took;
  if (s.history_failed === 0) return `${took} None failed in the last 30 days.`;
  const last = s.last_failed_ms === null ? "" : `, the last ${atWhen(s.last_failed_ms, now)}`;
  return `${took} ${InWords(s.history_failed)} of ${count(s.history_runs)} failed in the last 30 days${last}.`;
}
