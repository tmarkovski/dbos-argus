/**
 * What deserves a look, worked out from the payloads and ranked. The best one is
 * the overview's headline.
 *
 * Each rule says only what the data shows. DBOS doesn't record why a schedule
 * didn't fire, which workers listen to a queue, or who sent a message, so nothing
 * here claims to know.
 */
import type {
  Activity,
  FailureGroup,
  Live,
  LiveRun,
  Overview,
  OverviewMessage,
  ScheduleActivity,
} from "./api";
import {
  clock,
  count,
  duration,
  elapsed,
  InWords,
  inWords,
  list,
  plural,
  shortVersion,
  when,
} from "./format";
import { queuesHref, runHref, runsHref } from "./links";
import { lanes, type Lane, lastStartOn, sinceWhen } from "./queues";
import { doing, isFailed, known, waitEnds } from "./runs";

export type Attention = {
  id: string;
  kind: "fail" | "warn" | "mail";
  score: number;
  title: string;
  /** One or two short sentences under the title. */
  detail: string;
  /** The same for somebody who sees it as the page's headline. */
  explanation: string;
  action: { label: string; href: string };
  /** The workflow whose runs to point out. Without one, `action` is all there is. */
  workflow: string | null;
  /** Failures over the window. */
  trend?: number[];
};

type Input = { overview: Overview | null; live: Live | null; activity: Activity | null; now: number };

const MINUTE = 60_000;

const an = (name: string) => `${/^[aeiou]/i.test(name) ? "an" : "a"} ${name}`;
const An = (name: string) => `${/^[aeiou]/i.test(name) ? "An" : "A"} ${name}`;
const nameOf = (name: string | null) => name ?? "unnamed";
const timesInWords = (n: number) => (n === 1 ? "once" : n === 2 ? "twice" : `${inWords(n)} times`);
/** `the run`, `the six runs`. */
const theRuns = (n: number) => (n === 1 ? "the run" : `the ${inWords(n)} runs`);

export function attention(input: Input): Attention[] {
  const { overview, live, activity, now } = input;
  return [
    ...(live ? stuckInQueues(live, now) : []),
    ...(live ? troubledRuns(live, now) : []),
    ...(overview ? failures(overview, now) : []),
    ...(overview ? lateMessages(overview) : []),
    ...(activity ? missedSchedules(activity, now) : []),
  ].sort((a, b) => b.score - a.score);
}

// --- queues ---------------------------------------------------------------------

function stuckInQueues(live: Live, now: number): Attention[] {
  const stuck = lanes(live, now).filter((l) => l.stuck);
  const byCause = Map.groupBy(stuck, (l) =>
    JSON.stringify([l.queue, l.reason.kind, l.reason.kind === "version" ? l.version : null]),
  );
  return [...byCause.values()].map((group) => stuckInQueue(group, now));
}

function stuckInQueue(group: Lane[], now: number): Attention {
  const { queue, version, reason, usualWait } = group[0];
  const n = group.reduce((sum, l) => sum + l.count, 0);
  const names = [...new Set(group.flatMap((l) => l.names))];
  const name = names.length === 1 ? nameOf(names[0]) : null;
  const waited = duration(now - Math.min(...group.map((l) => l.oldest)));
  const what =
    n === 1
      ? name === null
        ? `A run on ${queue}`
        : `${An(name)} run`
      : `${InWords(n)} ${name === null ? `runs on ${queue}` : `${name} runs`}`;
  const oldest =
    n === 1 ? `It has been waiting for ${waited}.` : `The oldest has been waiting for ${waited}.`;
  const base = {
    id: `queue:${queue}:${reason.kind}:${version}`,
    kind: "warn" as const,
    workflow: name,
  };
  if (reason.kind === "version") {
    return {
      ...base,
      score: 100 + Math.min(9, Math.log10(n) * 3),
      title: `${what} ${n === 1 ? "is" : "are"} stuck`,
      detail: `Queued for ${shortVersion(reason.version)}, and no worker has run that ${sinceWhen(reason.lastStart, now)}.`,
      explanation:
        `${n === 1 ? "It was" : "They were"} queued for version ${shortVersion(reason.version)}, and DBOS only ` +
        `hands a run to a worker on the same version. ${oldest}`,
      action: {
        label: `Show ${theRuns(n)}`,
        href: runsHref({ name, queue, version, show: "unfinished" }),
      },
    };
  }
  const since = reason.kind === "idle" ? reason.lastStart : null;
  const silent =
    since === null
      ? "no worker has taken a run from it in the last day"
      : `no worker has taken a run from it for ${duration(now - since)}`;
  return {
    ...base,
    score: 90 + Math.min(9, Math.log10(n) * 3),
    title: `${what} ${n === 1 ? "isn’t" : "aren’t"} starting`,
    detail: `The queue ${queue} has room, but ${silent}.`,
    explanation:
      `The queue ${queue} has room, but ${silent}. ${oldest}` +
      (usualWait === null ? "" : ` Usually that takes ${duration(usualWait)}.`),
    action: { label: "Show the queue", href: queuesHref({ queue }) },
  };
}

// --- runs that are going --------------------------------------------------------

/** Longer than this many times the 95th percentile is no longer just a slow one. */
const FAR_BEYOND = 3;
const DEADLINE_NEAR_MS = 15 * MINUTE;
const MANY_STARTS = 3;

type Cause = "slow" | "deadline" | "restarts";

const SEVERAL: Record<Cause, string> = {
  slow: "are taking far longer than usual",
  deadline: "are about to time out",
  restarts: "keep being started again",
};

function troubledRuns(live: Live, now: number): Attention[] {
  const found = live.runs.flatMap((run) => troubledRun(run, live, now) ?? []);
  // Ten of one kind are one problem.
  return [...Map.groupBy(found, (f) => `${f.cause}:${f.item.workflow}`).values()].map((group) => {
    const [{ item, cause }] = group.sort((a, b) => b.item.score - a.item.score);
    if (group.length === 1) return item;
    const name = nameOf(item.workflow);
    const first = item.title.replace(`${name} `, "One ");
    return {
      ...item,
      id: `runs:${cause}:${name}`,
      title: `${InWords(group.length)} ${name} runs ${SEVERAL[cause]}`,
      detail: `${first}.`,
      explanation: `${first}. ${item.explanation}`,
      action: {
        label: `Show ${theRuns(group.length)}`,
        href: runsHref({ name: item.workflow, show: "unfinished" }),
      },
    };
  });
}

function troubledRun(
  run: LiveRun,
  live: Live,
  now: number,
): { cause: Cause; item: Attention } | null {
  const usual = live.usual[run.name ?? ""];
  const past = known(usual);
  const going = now - run.started_ms;
  const name = nameOf(run.name);
  const left = run.deadline_ms === null ? null : run.deadline_ms - now;
  const base = {
    id: `run:${run.workflow_id}`,
    kind: "warn" as const,
    workflow: run.name,
    action: { label: "Show the run", href: runHref(run.workflow_id) },
  };
  const starts = `Started ${timesInWords(run.attempts)}`;
  const state = `${doing(run, usual, now)}.`;

  const far = past !== null && going > Math.max(FAR_BEYOND * past.p95_ms, past.p95_ms + MINUTE);
  const nearlyOut =
    left !== null && left > 0 && left < DEADLINE_NEAR_MS && going > 3 * left && waitsPast(run);
  if (nearlyOut && (far || run.attempts >= MANY_STARTS)) {
    const waiting = run.wait?.kind === "message" ? "still waiting for a message" : null;
    return {
      cause: "deadline",
      item: {
        ...base,
        score: 72,
        title: `${name} times out in ${elapsed(left)}`,
        detail:
          run.attempts >= MANY_STARTS
            ? `${starts}${waiting ? `, and ${waiting}` : ""}.`
            : `${state} Usually ${duration(past?.p50_ms)}.`,
        explanation:
          `It has been running for ${duration(going)}${run.attempts > 1 ? ` and was ${starts.toLowerCase()}` : ""}. ` +
          `${state} DBOS cancels it at ${clock(run.deadline_ms ?? now)}.`,
      },
    };
  }
  if (far) {
    const old = versionNote(run, live, now);
    return {
      cause: "slow",
      item: {
        ...base,
        score: going > 10 * past.p95_ms ? 80 : 58,
        title: `${name} has been running for ${duration(going)}`,
        detail: `Usually ${duration(past.p50_ms)}. ${old?.short ?? state}`,
        explanation:
          `It usually takes ${duration(past.p50_ms)}. ${state}` +
          (old ? ` ${old.long}` : "") +
          (run.deadline_ms === null ? " It has no timeout." : ""),
      },
    };
  }
  if (run.attempts >= MANY_STARTS) {
    return {
      cause: "restarts",
      item: {
        ...base,
        score: 56,
        title: `${name} has been started ${timesInWords(run.attempts)}`,
        detail: `Its worker stopped before it was done. ${state}`,
        explanation:
          `DBOS starts a run again when its worker stops before it is done. ${state} ` +
          `This start was ${elapsed(going)} ago.`,
      },
    };
  }
  return null;
}

/** Sitting in a wait that lasts until the timeout, or not in one at all: either
 * way nothing says it will be done in time. */
function waitsPast(run: LiveRun): boolean {
  const ends = waitEnds(run);
  return ends === null || ends === run.deadline_ms;
}

/** For a run on a version that isn't current any more. */
function versionNote(run: LiveRun, live: Live, now: number): { short: string; long: string } | null {
  const app = live.versions.find((v) => v.version === run.version)?.application_name ?? null;
  const latest = live.versions.find((v) => v.is_latest && (app === null || v.application_name === app));
  if (run.version === null || !latest || latest.version === run.version) return null;
  const lastStart = lastStartOn(live.versions, run.version, app);
  const silent = lastStart === null || now - lastStart > 10 * MINUTE;
  return {
    short: `It started on ${shortVersion(run.version)}, and ${shortVersion(latest.version)} is current.`,
    long:
      `It started on version ${shortVersion(run.version)}` +
      (silent
        ? `, and only a worker on that version can resume it. None has started a run ${sinceWhen(lastStart, now)}.`
        : `, and ${shortVersion(latest.version)} is current.`),
  };
}

// --- failures -------------------------------------------------------------------

function failures(overview: Overview, now: number): Attention[] {
  const span = overview.until_ms - overview.since_ms;
  const isOngoing = (g: FailureGroup) => now - g.last_ms < span / 12;
  const incidents = withParents(overview.failures);
  // What failed once, a while ago, isn't worth a line for each workflow.
  const minor = incidents.filter(({ group }) => group.count === 1 && !isOngoing(group));
  const items = incidents
    .filter((i) => minor.length < 2 || !minor.includes(i))
    .map(({ group, alongside }) => failure(overview, group, alongside, isOngoing(group), now));
  if (minor.length > 1) {
    const names = [...new Set(minor.map((i) => nameOf(i.group.workflow_name)))];
    items.push({
      id: "failures",
      kind: "fail",
      score: 30,
      title: `${InWords(minor.length)} other runs failed`,
      detail: `${list(names.slice(0, 3))}${names.length > 3 ? " and others" : ""}, once each.`,
      explanation: "Each of these errors came up once.",
      action: {
        label: "Show the failed runs",
        href: runsHref({ range: overview.range, show: "failed" }),
      },
      workflow: null,
    });
  }
  return items;
}

/**
 * An error a workflow doesn't handle fails its parent with the same message. One
 * incident, then, and it belongs to the child: of the two, the run created last.
 */
function withParents(groups: FailureGroup[]): { group: FailureGroup; alongside: string[] }[] {
  const byError = Map.groupBy(groups, (g) =>
    g.message ? `${g.status}\n${g.error_type}\n${g.message}` : `${g.workflow_name}\n${g.status}`,
  );
  return [...byError.values()].map((same) => {
    const [group, ...parents] = same.sort((a, b) => b.last_ms - a.last_ms);
    return { group, alongside: parents.map((p) => nameOf(p.workflow_name)) };
  });
}

function failure(
  overview: Overview,
  group: FailureGroup,
  alongside: string[],
  ongoing: boolean,
  now: number,
): Attention {
  const name = nameOf(group.workflow_name);
  const n = group.count;
  const last = `${elapsed(now - group.last_ms)} ago`;
  const base = {
    id: `failure:${group.workflow_name}:${group.status}:${group.message}`,
    kind: "fail" as const,
    workflow: group.workflow_name,
    trend: group.trend,
    action:
      n === 1
        ? { label: "Show the run", href: runHref(group.last_workflow_id) }
        : {
            label: "Show the failed runs",
            href: runsHref({ name: group.workflow_name, range: overview.range, show: "failed" }),
          },
  };
  if (group.status === "MAX_RECOVERY_ATTEMPTS_EXCEEDED") {
    return {
      ...base,
      score: 44 + Math.min(10, 4 * Math.log10(n)) + (ongoing ? 12 : 0),
      title: n === 1 ? `${An(name)} run gave up` : `${InWords(n)} ${name} runs gave up`,
      detail: `${n === 1 ? "Its worker" : "Their workers"} stopped on every start.`,
      explanation:
        `DBOS starts a run again when its worker stops before it is done, and gives up after ` +
        `too many starts. The last one was ${last}.`,
    };
  }
  const all = overview.names.find((x) => x.name === group.workflow_name)?.stats.started ?? 0;
  const message = errorInShort(group);
  const also = alongside.length > 0 ? ` ${list(alongside)} failed with it.` : "";
  const lately = ongoing ? "" : n === 1 ? ` That was ${when(group.last_ms, now)}.` : ` None since ${when(group.last_ms, now)}.`;
  return {
    ...base,
    // A single failure is worth less than anything that needs somebody now.
    score: (n === 1 ? 30 : 42) + Math.min(16, 8 * Math.log10(n)) + (ongoing ? 18 : 0),
    title: `${name} failed ${n <= 2 ? timesInWords(n) : `${count(n)} times`}`,
    detail: `${message}${also || lately}`,
    explanation:
      n === 1
        ? `The run started ${last} and ended with: ${message}${also}`
        : `The last one started ${last} and ended with: ${message}${also}` +
          (all > n ? ` ${count(n)} of its ${count(all)} runs failed this way.` : ""),
  };
}

/** The message with a full stop, or the type when there is no message. */
export function errorInShort(group: Pick<FailureGroup, "error_type" | "message">): string {
  const text = (group.message || group.error_type || "No error message").split("\n")[0].trim();
  const clipped = text.length > 140 ? `${text.slice(0, 139).trimEnd()}…` : text;
  return /[.!?…]$/.test(clipped) ? clipped : `${clipped}.`;
}

// --- messages -------------------------------------------------------------------

/** Sent to a run that was already done, so nothing will ever read them. */
function lateMessages(overview: Overview): Attention[] {
  const late = overview.unread.filter((m) => m.completed_ms !== null && m.created_ms > m.completed_ms);
  const byRun = [...Map.groupBy(late, (m) => m.workflow_id).values()];
  if (byRun.length > 3) return [manyLateMessages(late, byRun.length)];
  return byRun.map((messages) => {
    const [run] = messages;
    const n = messages.length;
    const name = nameOf(run.name);
    const them = n === 1 ? "it" : "them";
    const how = isFailed(run.status) ? "failed" : run.status === "CANCELLED" ? "been cancelled" : "finished";
    const topics = [...new Set(messages.map((m) => m.topic).filter((t) => t !== null))];
    const about = topics.length > 0 ? ` ${n === 1 ? "It was" : "They were"} about ${list(topics)}.` : "";
    return {
      id: `messages:${run.workflow_id}`,
      kind: "mail" as const,
      score: 50 + Math.min(4, n - 1),
      title: `${InWords(n)} ${n === 1 ? "message" : "messages"} went to ${an(name)} run that had ${how}`,
      detail: run.rerun_id ? `Its rerun never got ${them}.${about}` : `Nothing will read ${them}.${about}`,
      explanation:
        `${n === 1 ? "It" : "The last one"} arrived ${elapsed(run.created_ms - (run.completed_ms ?? 0))} after ` +
        `the run had ${how}.${run.rerun_id ? ` The run was forked since, and the fork never got ${them}.` : ""}`,
      action: { label: "Show the messages", href: runsHref({ show: "unread", range: overview.range }) },
      workflow: null,
    };
  });
}

function manyLateMessages(late: OverviewMessage[], runs: number): Attention {
  const names = [...new Set(late.map((m) => nameOf(m.name)))];
  return {
    id: "messages",
    kind: "mail",
    score: 54,
    title: `${count(late.length)} messages came too late`,
    detail: `${plural(runs, "run")} of ${list(names.slice(0, 3))} had already finished.`,
    explanation: "They were sent to runs that had already finished, so nothing will read them.",
    action: { label: "Show the messages", href: runsHref({ show: "unread" }) },
    workflow: null,
  };
}

// --- schedules ------------------------------------------------------------------

/** Two schedules this close together would have been missed for the same reason. */
const NEARBY_MS = 30 * MINUTE;

function missedSchedules(activity: Activity, now: number): Attention[] {
  const active = activity.schedules.filter((s) => s.active);
  const ran = active.flatMap((s) => s.runs.map((r) => r.due_ms)).sort((a, b) => a - b);
  const missed = active.filter((s) => s.missed.length > 0);
  const [alone, together]: ScheduleActivity[][] = [[], []];
  for (const s of missed) {
    const others = s.missed.some((at) => ran.some((t) => Math.abs(t - at) <= NEARBY_MS));
    (others ? alone : together).push(s);
  }
  const items = alone.map((s) => missedSchedule(s, true, now));
  if (together.length === 1) items.push(missedSchedule(together[0], false, now));
  if (together.length > 1) {
    const times = together.flatMap((s) => s.missed).sort((a, b) => a - b);
    items.push({
      id: "schedules",
      kind: "warn",
      score: 40,
      title: "No schedule ran for a while",
      detail: `Nothing from ${when(times[0], now)} to ${when(times.at(-1) ?? now, now)}, on ${together.length} schedules.`,
      explanation:
        `${plural(times.length, "due time")} on ${together.length} schedules passed without a run. ` +
        "That is what it looks like when the application was down.",
      action: { label: "Show the schedules", href: queuesHref() },
      workflow: null,
    });
  }
  return items;
}

function missedSchedule(s: ScheduleActivity, othersRan: boolean, now: number): Attention {
  const n = s.missed.length;
  const [first, last] = [s.missed[0], s.missed[n - 1]];
  const times = n === 1 ? `at ${when(first, now)}` : `${n} times from ${when(first, now)} to ${when(last, now)}`;
  const though = othersRan ? ", though other schedules did" : "";
  return {
    id: `schedule:${s.name}`,
    kind: "warn",
    score: othersRan ? 48 : 40,
    title: n === 1 ? `${s.name} didn’t run` : `${s.name} didn’t run ${count(n)} times`,
    detail: `Nothing ran ${times}${though}.`,
    explanation:
      `Nothing ran ${times}${though}. DBOS doesn’t keep a record of missed times, ` +
      `so why isn’t known.`,
    action: { label: "Show the schedule", href: queuesHref({ schedule: s.name }) },
    workflow: null,
  };
}

// --- when nothing is wrong ------------------------------------------------------

export function calm(input: Input, range: string): { title: string; explanation: string } {
  const { overview, live } = input;
  const started = overview?.current.started ?? 0;
  const going = live ? live.running + live.suspended : 0;
  if (started === 0 && going === 0 && !(live && live.enqueued + live.delayed > 0)) {
    return {
      title: `No runs in ${range}`,
      explanation: "Runs show up here as soon as your application starts one.",
    };
  }
  const failed = overview?.current.failed ?? 0;
  return {
    title: "Nothing needs attention",
    explanation:
      `${count(started)} runs started in ${range}` +
      (failed === 0 ? ", and none failed." : `, and ${count(failed)} failed.`) +
      (going > 0 ? ` ${plural(going, "is", "are")} running now.` : ""),
  };
}

